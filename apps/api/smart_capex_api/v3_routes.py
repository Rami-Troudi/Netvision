"""Read-only API for the NetVision V3 radio core (netvision_v3 schema)."""

from __future__ import annotations

import asyncio
import datetime as dt
import json
import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import asdict
from typing import Any

import asyncpg
from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import BaseModel, Field

from .antenna_model import MAX_SITES, Bands
from .capex_model import LEARNED_ACTIONS, CapexPrediction, PredictionUnavailable, capex_model
from .errors import ServiceFailure
from .infrastructure import shared_pool
from .opex_model import Step, dataset_inputs, opex_model
from .recommender import action_blocker
from .v3_engine import (
    ACTION_PRIORS,
    CHRONIC_MIN_DAYS,
    P0_MIN_PRB,
    P0_MIN_SHARE,
    PRB_CONGESTED,
    THROUGHPUT_LOW_KBPS,
    USERS_HIGH,
    CellConfig,
    CellDay,
    evidence,
)

DATABASE_LOST = (
    asyncpg.PostgresConnectionError,
    asyncpg.OperatorInterventionError,  # shutting down, starting up
    asyncpg.TooManyConnectionsError,
    asyncpg.InterfaceError,
    OSError,  # includes refused connections and timeouts
)


def is_database_lost(exc: Exception) -> bool:
    """Tell a lost database from a wrong query argument or a missing file."""
    if isinstance(exc, asyncpg.DataError) or getattr(exc, "filename", None) is not None:
        return False
    return isinstance(exc, DATABASE_LOST)


class V3Route(APIRoute):
    """Answers 422 or 503 where bad input or a lost database would give a 500."""

    def get_route_handler(self) -> Callable:
        handler = super().get_route_handler()

        async def safe(request: Request) -> Response:
            try:
                return await handler(request)
            except RequestValidationError as exc:
                # The input can be NaN or half a character, which JSON cannot write back.
                errors = [{k: v for k, v in e.items() if k != "input"} for e in exc.errors()]
                raise RequestValidationError(errors) from exc
            except asyncpg.CharacterNotInRepertoireError as exc:
                raise HTTPException(status_code=422, detail="Caractère non valide.") from exc
            except Exception as exc:
                if is_database_lost(exc):
                    raise ServiceFailure("postgres", "database connection lost") from exc
                raise

        return safe


router = APIRouter(prefix="/api/v1/v3", tags=["netvision-v3"], route_class=V3Route)

UNAVAILABLE = "Aucun jeu de données NetVision V3 n'est chargé."
AREA_SNAP_DEG = 0.02


async def _pool(request: Request) -> asyncpg.Pool:
    return await shared_pool(request.app.state)


async def _active(pool: asyncpg.Pool) -> asyncpg.Record:
    try:
        row = await pool.fetchrow(
            "SELECT d.* FROM netvision_v3.active_dataset a "
            "JOIN netvision_v3.dataset d USING (dataset_revision)"
        )
    except asyncpg.UndefinedTableError:
        row = None
    if row is None:
        raise HTTPException(status_code=503, detail=UNAVAILABLE)
    return row


def _json(value: Any) -> Any:
    return json.loads(value) if isinstance(value, str) else value


_ACCENTED = "àâäáãåçéèêëíìîïñóòôöõúùûüýÿ"
_PLAIN = "aaaaaaceeeeiiiinooooouuuuyy"


def _fold(text: str) -> str:
    """Lower case without accents, matching ``_fold_sql``."""
    return text.lower().translate(str.maketrans(_ACCENTED, _PLAIN))


def _fold_sql(column: str) -> str:
    return f"translate(lower(coalesce({column}, '')), '{_ACCENTED}', '{_PLAIN}')"


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"


def _area_payload(
    rows: Sequence[Mapping[str, Any]], units: Sequence[Mapping[str, Any]]
) -> dict[str, Any]:
    """Codes per site (governorate, delegation, imada) and the units they name."""
    return {
        "available": bool(rows),
        "sites": {r["site_id"]: [r["governorate"], r["delegation"], r["imada"]] for r in rows},
        "units": [[u["code"], u["name_fr"], u["admin_level"], u["parent_code"]] for u in units],
    }


def _rules() -> dict[str, Any]:
    return {
        "prb_congested": PRB_CONGESTED,
        "users_high": USERS_HIGH,
        "throughput_low_kbps": THROUGHPUT_LOW_KBPS,
        "chronic_min_days": CHRONIC_MIN_DAYS,
        "p0_min_share": P0_MIN_SHARE,
        "p0_min_prb": P0_MIN_PRB,
        "actions": [
            {"action_id": k, "family": v[0], "label": v[1]} for k, v in ACTION_PRIORS.items()
        ],
    }


@router.get("/summary")
async def v3_summary(request: Request, response: Response) -> dict[str, Any]:
    pool = await _pool(request)
    ds = await _active(pool)
    rev = ds["dataset_revision"]
    totals = await pool.fetchrow(
        """
        SELECT count(*) FILTER (WHERE c.chronic) AS chronic,
               count(*) FILTER (WHERE c.priority = 'P0') AS p0,
               count(*) FILTER (WHERE c.priority = 'P1') AS p1,
               count(*) AS cells,
               coalesce(sum(c.lost_users_month) FILTER (WHERE c.chronic), 0) AS lost_users,
               coalesce(sum(c.lost_gb_month) FILTER (WHERE c.chronic), 0) AS lost_gb
        FROM netvision_v3.cell_congestion c WHERE c.dataset_revision = $1
        """,
        rev,
    )
    by_tech = await pool.fetch(
        """
        SELECT g.technology, count(*) AS cells, count(*) FILTER (WHERE c.chronic) AS chronic
        FROM netvision_v3.cell_config g
        LEFT JOIN netvision_v3.cell_congestion c USING (dataset_revision, cell_key)
        WHERE g.dataset_revision = $1 GROUP BY g.technology ORDER BY g.technology
        """,
        rev,
    )
    actions = await pool.fetch(
        """
        SELECT action_id, family, label, count(*) AS cells,
               coalesce(sum(recovered_users_month), 0) AS users,
               coalesce(sum(recovered_gb_month), 0) AS gb
        FROM netvision_v3.recommendation
        WHERE dataset_revision = $1 AND action_id IS NOT NULL
        GROUP BY action_id, family, label ORDER BY count(*) DESC
        """,
        rev,
    )
    excluded = await pool.fetch(
        "SELECT exclusion, count(*) AS cells FROM netvision_v3.recommendation "
        "WHERE dataset_revision=$1 AND exclusion IS NOT NULL GROUP BY exclusion",
        rev,
    )
    _no_store(response)
    return {
        "dataset_revision": rev,
        "is_synthetic": ds["is_synthetic"],
        "period_start": ds["period_start"].isoformat(),
        "period_end": ds["period_end"].isoformat(),
        "cells": totals["cells"],
        "chronic_cells": totals["chronic"],
        "p0": totals["p0"],
        "p1": totals["p1"],
        "lost_users_month": float(totals["lost_users"]),
        "lost_gb_month": float(totals["lost_gb"]),
        "by_technology": [dict(r) for r in by_tech],
        "actions": [{**dict(r), "users": float(r["users"]), "gb": float(r["gb"])} for r in actions],
        "excluded": {r["exclusion"]: r["cells"] for r in excluded},
        "rules": _rules(),
        "engine": _json(ds["engine_summary"]),
    }


@router.get("/console/cells")
async def v3_console_cells(request: Request, response: Response) -> dict[str, Any]:
    """Every cell as columns, in ``cell_key`` order (the order of the day endpoint)."""
    pool = await _pool(request)
    ds = await _active(pool)
    rows = await pool.fetch(
        """
        SELECT g.cell_key, g.site_id, g.sector, g.technology, g.band, g.azimuth_deg,
               ST_X(g.geom) AS longitude, ST_Y(g.geom) AS latitude,
               c.days_congested, c.days_observed, c.lost_users_month, c.lost_gb_month
        FROM netvision_v3.cell_config g
        LEFT JOIN netvision_v3.cell_congestion c USING (dataset_revision, cell_key)
        WHERE g.dataset_revision = $1 ORDER BY g.cell_key
        """,
        ds["dataset_revision"],
    )
    sites = await pool.fetch(
        "SELECT site_id, site_name, delegation_name, governorate_name "
        "FROM netvision_v3.site WHERE dataset_revision = $1",
        ds["dataset_revision"],
    )
    _no_store(response)
    columns = list(rows[0].keys()) if rows else []
    return {
        "dataset_revision": ds["dataset_revision"],
        "is_synthetic": ds["is_synthetic"],
        "cells": {name: [r[name] for r in rows] for name in columns},
        "sites": {r["site_id"]: [r[1], r[2], r[3]] for r in sites},
    }


@router.get("/console/areas")
async def v3_console_areas(request: Request, response: Response) -> dict[str, Any]:
    """Imada, delegation and governorate of every site, from the boundary layer.

    A site just outside every polygon (coast, simplified borders) takes the
    nearest imada within about 2 km. ``available`` is false without boundaries.
    """
    pool = await _pool(request)
    ds = await _active(pool)
    try:
        rows = await pool.fetch(
            """
            SELECT s.site_id, i.code AS imada, d.code AS delegation, d.parent_code AS governorate
            FROM netvision_v3.site s
            CROSS JOIN LATERAL (
                SELECT code, parent_code, geom FROM stage2.admin_unit
                WHERE admin_level = 'imada' AND geom IS NOT NULL
                ORDER BY geom <-> s.geom LIMIT 1
            ) i
            JOIN stage2.admin_unit d ON d.code = i.parent_code
            WHERE s.dataset_revision = $1 AND ST_DWithin(i.geom, s.geom, $2)
            """,
            ds["dataset_revision"],
            AREA_SNAP_DEG,
        )
        units = await pool.fetch(
            "SELECT code, name_fr, admin_level, parent_code FROM stage2.admin_unit "
            "WHERE geom IS NOT NULL ORDER BY name_fr, code"
        )
    except (asyncpg.UndefinedTableError, asyncpg.InvalidSchemaNameError):
        rows, units = [], []
    _no_store(response)
    return {"dataset_revision": ds["dataset_revision"], **_area_payload(rows, units)}


@router.get("/console/days")
async def v3_console_days(request: Request, response: Response) -> dict[str, Any]:
    """Network totals per observed day, for the console timeline."""
    pool = await _pool(request)
    ds = await _active(pool)
    rows = await pool.fetch(
        """
        SELECT day, count(prb) AS cells_observed,
               count(*) FILTER (WHERE congested) AS congested,
               avg(prb) AS avg_load, avg(throughput_kbps) AS avg_throughput, avg(cqi) AS avg_cqi
        FROM netvision_v3.cell_day_kpi WHERE dataset_revision = $1 GROUP BY day ORDER BY day
        """,
        ds["dataset_revision"],
    )
    _no_store(response)
    return {
        "dataset_revision": ds["dataset_revision"],
        "days": [{**dict(r), "day": r["day"].isoformat()} for r in rows],
    }


@router.get("/console/days/{day}")
async def v3_console_day(request: Request, response: Response, day: dt.date) -> dict[str, Any]:
    """One day of busy-hour KPIs as columns aligned with ``/console/cells``."""
    pool = await _pool(request)
    ds = await _active(pool)
    names = ("prb", "throughput_kbps", "users", "traffic_gb", "cqi", "ta_p90_m", "congested")
    aggregates = ", ".join(f"array_agg(k.{n} ORDER BY g.cell_key) AS {n}" for n in names)
    row = await pool.fetchrow(
        f"""
        SELECT count(k.cell_key) AS observed, {aggregates}
        FROM netvision_v3.cell_config g
        LEFT JOIN netvision_v3.cell_day_kpi k
          ON k.dataset_revision = g.dataset_revision AND k.cell_key = g.cell_key AND k.day = $2
        WHERE g.dataset_revision = $1
        """,
        ds["dataset_revision"],
        day,
    )
    if not row["observed"]:
        raise HTTPException(status_code=404, detail="Aucune mesure pour ce jour.")
    _no_store(response)
    return {
        "dataset_revision": ds["dataset_revision"],
        "day": day.isoformat(),
        **{n: row[n] for n in names},
    }


@router.get("/recommendations")
async def v3_recommendations(
    request: Request,
    response: Response,
    technology: str | None = Query(default=None, pattern="^(4G|5G)$"),
    priority: str | None = Query(default=None, pattern="^(P0|P1)$"),
    family: str | None = Query(default=None, pattern="^(OPEX|CAPEX)$"),
    action: str | None = Query(default=None),
    governorate: str | None = Query(default=None),
    q: str | None = Query(default=None, max_length=80),
    include_excluded: bool = Query(default=False),
    excluded_only: bool = Query(default=False),
    limit: int = Query(default=200, ge=1, le=5000),
    offset: int = Query(default=0, ge=0, le=10_000_000),
) -> dict[str, Any]:
    pool = await _pool(request)
    ds = await _active(pool)
    if action is not None and action not in ACTION_PRIORS:
        raise HTTPException(status_code=422, detail="Action inconnue.")
    where = ["r.dataset_revision = $1"]
    args: list[Any] = [ds["dataset_revision"]]

    def add(clause: str, value: Any) -> None:
        args.append(value)
        where.append(clause.replace("?", f"${len(args)}"))

    if technology:
        add("g.technology = ?", technology)
    if priority:
        add("c.priority = ?", priority)
    if family:
        add("r.family = ?", family)
    if action:
        add("r.action_id = ?", action)
    if governorate:
        add("s.governorate_code = ?", governorate)
    if q and q.strip():
        # Accent- and case-insensitive: "medina" finds "Médina".
        args.append("%" + re.sub(r"([\\%_])", r"\\\1", _fold(q.strip())) + "%")
        n = f"${len(args)}"
        where.append(
            "("
            + " OR ".join(
                f"{_fold_sql(col)} LIKE {n}"
                for col in ("r.cell_key", "s.site_name", "s.delegation_name", "s.governorate_name")
            )
            + ")"
        )
    if excluded_only:
        where.append("r.exclusion IS NOT NULL")
    elif not include_excluded:
        where.append("r.exclusion IS NULL")
    sql_where = " AND ".join(where)
    base = f"""
        FROM netvision_v3.recommendation r
        JOIN netvision_v3.cell_config g USING (dataset_revision, cell_key)
        JOIN netvision_v3.cell_congestion c USING (dataset_revision, cell_key)
        LEFT JOIN netvision_v3.site s USING (dataset_revision, site_id)
        WHERE {sql_where}
    """
    total = await pool.fetchval(f"SELECT count(*) {base}", *args)
    rows = await pool.fetch(
        f"""
        SELECT r.cell_key, g.site_id, s.site_name, s.governorate_name, s.delegation_name,
               g.sector, g.technology, g.band, g.azimuth_deg,
               ST_X(g.geom) AS longitude, ST_Y(g.geom) AS latitude,
               c.priority, c.days_congested, c.days_observed, c.mean_prb_congested,
               c.lost_users_month, c.lost_gb_month, r.rank, r.action_id, r.family, r.label,
               r.recovery_rate, r.recovered_users_month, r.recovered_gb_month,
               r.helper_cells, r.reason, r.exclusion, r.sim_target_days_before,
               r.sim_target_days_after, r.sim_net_users_month, r.sim_net_gb_month,
               r.sim_newly_congested, r.sim_params
        {base}
        ORDER BY r.rank NULLS LAST, c.lost_users_month DESC, r.cell_key
        LIMIT {int(limit)} OFFSET {int(offset)}
        """,
        *args,
    )
    _no_store(response)
    return {
        "dataset_revision": ds["dataset_revision"],
        "is_synthetic": ds["is_synthetic"],
        "total": total,
        "items": [_supported(dict(r), r["technology"]) for r in rows],
    }


def _supported(rec: dict[str, Any], technology: str) -> dict[str, Any]:
    """Say how far real data backs the action, and read its setting."""
    if "sim_params" in rec:
        rec["setting"] = _json(rec.pop("sim_params")) or {}
    if rec.get("action_id"):
        away = (rec.get("setting") or {}).get("distance_m", 0.0)
        backed = evidence(rec["action_id"], technology, away)
        # The engine uses the formulas, not the tested trees, and no real case had two actions.
        if "also" in (rec.get("setting") or {}):
            backed = "physics"
        rec["evidence"] = "estimate" if backed == "validated" else backed
    return rec


@router.get("/cells/{cell_key}")
async def v3_cell(request: Request, response: Response, cell_key: str) -> dict[str, Any]:
    pool = await _pool(request)
    ds = await _active(pool)
    rev = ds["dataset_revision"]
    cfg = await pool.fetchrow(
        "SELECT g.cell_key, g.site_id, g.sector, g.technology, g.band, g.azimuth_deg, "
        "g.tilt_deg, g.height_m, g.power_dbm, g.max_power_dbm, g.bandwidth_mhz, "
        "ST_X(g.geom) AS longitude, ST_Y(g.geom) AS latitude, s.site_name, "
        "s.delegation_name, s.governorate_name FROM netvision_v3.cell_config g "
        "LEFT JOIN netvision_v3.site s USING (dataset_revision, site_id) "
        "WHERE g.dataset_revision=$1 AND g.cell_key=$2",
        rev,
        cell_key,
    )
    if cfg is None:
        raise HTTPException(status_code=404, detail="Cellule inconnue.")
    cong = await pool.fetchrow(
        "SELECT * FROM netvision_v3.cell_congestion WHERE dataset_revision=$1 AND cell_key=$2",
        rev,
        cell_key,
    )
    rec = await pool.fetchrow(
        "SELECT * FROM netvision_v3.recommendation WHERE dataset_revision=$1 AND cell_key=$2",
        rev,
        cell_key,
    )
    series = await pool.fetch(
        "SELECT day, prb, throughput_kbps, users, traffic_gb, cqi, congested "
        "FROM netvision_v3.cell_day_kpi WHERE dataset_revision=$1 AND cell_key=$2 ORDER BY day",
        rev,
        cell_key,
    )
    site_cells = await pool.fetch(
        """
        SELECT g.cell_key, g.sector, g.technology, g.band, g.azimuth_deg, g.tilt_deg,
               c.days_congested, c.priority,
               (SELECT avg(k.prb) FROM netvision_v3.cell_day_kpi k
                 WHERE k.dataset_revision = g.dataset_revision AND k.cell_key = g.cell_key)
                 AS mean_prb
        FROM netvision_v3.cell_config g
        LEFT JOIN netvision_v3.cell_congestion c USING (dataset_revision, cell_key)
        WHERE g.dataset_revision = $1 AND g.site_id = $2 ORDER BY g.sector, g.band
        """,
        rev,
        cfg["site_id"],
    )
    helpers: list[dict[str, Any]] = []
    if rec is not None and rec["helper_cells"]:
        helper_rows = await pool.fetch(
            """
            SELECT g.cell_key, g.site_id, g.sector, g.band, g.azimuth_deg, g.tilt_deg,
                   ST_X(g.geom) AS longitude, ST_Y(g.geom) AS latitude,
                   (SELECT avg(k.prb) FROM netvision_v3.cell_day_kpi k
                     WHERE k.dataset_revision = g.dataset_revision
                       AND k.cell_key = g.cell_key) AS mean_prb
            FROM netvision_v3.cell_config g
            WHERE g.dataset_revision = $1 AND g.cell_key = ANY($2::text[])
            """,
            rev,
            list(rec["helper_cells"]),
        )
        helpers = [dict(r) for r in helper_rows]
    recommendation = None
    if rec is not None:
        recommendation = _supported(dict(rec), cfg["technology"])
        recommendation.pop("dataset_revision", None)
        alts = recommendation.get("alternatives")
        alts = json.loads(alts) if isinstance(alts, str) else alts
        recommendation["alternatives"] = [_supported(a, cfg["technology"]) for a in alts or []]
    congestion = None
    if cong is not None:
        congestion = dict(cong)
        congestion.pop("dataset_revision", None)
    _no_store(response)
    return {
        "dataset_revision": rev,
        "is_synthetic": ds["is_synthetic"],
        "config": dict(cfg),
        "congestion": congestion,
        "recommendation": recommendation,
        "helpers": helpers,
        "site_cells": [dict(r) for r in site_cells],
        "series": [{**dict(r), "day": r["day"].isoformat()} for r in series],
    }


SIM_RADIUS_M = 9_000.0


class SimulationStep(BaseModel):
    action_id: str
    tilt_delta_deg: float | None = Field(default=None, ge=-10, le=10)
    power_delta_db: float | None = Field(default=None, ge=-6, le=6)
    share: float | None = Field(default=None, ge=0, le=0.9)


class SimulationRequest(SimulationStep):
    also: SimulationStep | None = None
    """A second action, applied together with the first one."""


async def _local_network(pool: asyncpg.Pool, rev: str, cell_key: str):
    """Cells and days around one cell: every site within 9 km, and what the simulators need.

    In remote areas the closest sites are further than that, so the closest site and the
    closest sites of the same band, which the radio model needs, are always read.

    Only the days of the target's site and of the sites that the radio model can send users
    to are read: in a city the days of every site took most of the time.
    """
    rows = await pool.fetch(
        """
        WITH sites AS MATERIALIZED (
            SELECT DISTINCT ON (site_id) site_id, geom FROM netvision_v3.cell_config
            WHERE dataset_revision = $1 ORDER BY site_id
        ), own AS (
            SELECT site_id, geom FROM netvision_v3.cell_config
            WHERE dataset_revision = $1 AND cell_key = $2
        ), others AS MATERIALIZED (
            SELECT s.site_id, s.geom, ST_DistanceSphere(s.geom, own.geom) AS m
            FROM sites s, own WHERE s.site_id <> own.site_id
        ), near AS (
            SELECT site_id FROM others ORDER BY m, site_id LIMIT 1
        ), same_band AS (
            SELECT o.site_id FROM others o WHERE EXISTS (
                SELECT 1 FROM netvision_v3.cell_config g
                JOIN netvision_v3.cell_config t USING (dataset_revision, technology, band)
                WHERE t.dataset_revision = $1 AND t.cell_key = $2 AND g.site_id = o.site_id
            ) ORDER BY o.m, o.site_id LIMIT $4
        ), kept AS (
            SELECT site_id FROM own
            UNION SELECT site_id FROM others WHERE m <= $3
            UNION SELECT site_id FROM near
            UNION SELECT site_id FROM same_band
        )
        SELECT g.cell_key, g.site_id, g.sector, g.technology, g.band, g.azimuth_deg,
               g.tilt_deg, g.height_m, g.power_dbm, g.max_power_dbm, g.bandwidth_mhz,
               ST_X(g.geom) AS lon, ST_Y(g.geom) AS lat
        FROM netvision_v3.cell_config g JOIN kept USING (site_id)
        WHERE g.dataset_revision = $1 ORDER BY g.cell_key
        """,
        rev,
        cell_key,
        SIM_RADIUS_M,
        MAX_SITES + 2,  # a margin: the two distances are not computed in the same way
    )
    configs = [
        CellConfig(
            r["cell_key"],
            r["site_id"],
            r["sector"],
            r["technology"],
            r["band"],
            r["azimuth_deg"],
            r["tilt_deg"],
            r["height_m"] or 30.0,
            r["power_dbm"] or 46.0,
            r["max_power_dbm"] or 46.0,
            r["bandwidth_mhz"],
            r["lon"],
            r["lat"],
        )
        for r in rows
    ]
    target = next((c for c in configs if c.cell_key == cell_key), None)
    if target is None:
        raise HTTPException(status_code=404, detail="Cellule inconnue.")
    # The sites that the radio model can send users to.
    near = {target.site_id, *(s for _, s in Bands(configs).near(target))}
    keys = [c.cell_key for c in configs if c.site_id in near]
    day_rows = await pool.fetch(
        "SELECT cell_key, day, prb, throughput_kbps, users, traffic_gb, cqi, ta_p90_m, "
        "s1_success, rrc_success FROM netvision_v3.cell_day_kpi "
        "WHERE dataset_revision = $1 AND cell_key = ANY($2::text[])",
        rev,
        keys,
    )
    days = [
        CellDay(
            r["cell_key"],
            r["day"].isoformat(),
            r["prb"],
            r["throughput_kbps"],
            r["users"],
            r["traffic_gb"],
            r["cqi"],
            r["ta_p90_m"],
            r["s1_success"],
            r["rrc_success"],
        )
        for r in day_rows
    ]
    return configs, days


def _action_list(
    configs,
    days,
    cell_key: str,
    recommended: list[dict[str, Any]],
    model_dir: str = "",
    is_synthetic: bool = False,
) -> list[dict[str, Any]]:
    """Every action, those of the recommendation engine first and in its order."""
    cell = next(c for c in configs if c.cell_key == cell_key)
    site_cells = [c for c in configs if c.site_id == cell.site_id]
    # Two actions together are listed under the first one, before that action alone.
    found = {r["action_id"]: r for r in reversed(recommended)}
    found = {r["action_id"]: found[r["action_id"]] for r in recommended}
    model = opex_model(model_dir, is_synthetic)
    kpis = dataset_inputs(configs, days, cell_key, is_synthetic)
    out = []
    for action_id in [*found, *(a for a in ACTION_PRIORS if a not in found)]:
        family, label = ACTION_PRIORS[action_id]
        listed = found.get(action_id)
        blocked = action_blocker(cell, site_cells, action_id)
        share = model.share_needed(cell, action_id, kpis) if blocked is None else None
        out.append(
            {
                "action_id": action_id,
                "family": family,
                "label": label,
                "suggested": listed is not None,
                "recommended": bool(recommended) and listed is recommended[0],
                "applicable": blocked is None,
                "reason": blocked or (listed["reason"] if listed else None),
                "helpers": list(listed["helpers"]) if listed else [],
                "setting": listed["setting"] if listed else {},
                "evidence": model.evidence(cell, action_id, kpis),
                "share_needed": asdict(share) if share else None,
                "share_range": model.share_range(cell, action_id, kpis) if not blocked else None,
                "antenna": (
                    {"height_m": cell.height_m, "tilt_deg": cell.tilt_deg}
                    if action_id == "downtilt"
                    else None
                ),
            }
        )
    return out


async def _recommended(pool: asyncpg.Pool, rev: str, cell_key: str) -> list[dict[str, Any]]:
    """The recommendation of a cell, then its alternatives, as the engine stored them."""
    row = await pool.fetchrow(
        "SELECT action_id, reason, helper_cells AS helpers, sim_params, alternatives "
        "FROM netvision_v3.recommendation "
        "WHERE dataset_revision = $1 AND cell_key = $2 AND action_id IS NOT NULL",
        rev,
        cell_key,
    )
    if row is None:
        return []
    first = {**dict(row), "setting": _json(row["sim_params"]) or {}}
    # A network loaded by an older version has no setting.
    return [first, *({"setting": {}, **a} for a in _json(first.pop("alternatives")) or [])]


def _run_simulation(
    configs,
    days,
    cell_key: str,
    body: SimulationRequest,
    model_dir: str = "",
    is_synthetic: bool = False,
    facing: str | None = None,
) -> dict[str, Any]:
    cell = next(c for c in configs if c.cell_key == cell_key)
    site_cells = [c for c in configs if c.site_id == cell.site_id]
    steps = [body, body.also] if body.also else [body]
    for step in steps:
        if blocked := action_blocker(cell, site_cells, step.action_id):
            raise HTTPException(status_code=422, detail=f"Action non applicable : {blocked}")
    if len(steps) == 1 and body.action_id in LEARNED_ACTIONS:
        try:
            predicted = capex_model(model_dir).predict(configs, cell_key, body.action_id)
            return {"method": "learned", "evidence": "validated", **_answer(predicted)}
        except PredictionUnavailable:
            pass  # the formulas below need no trained model
    try:
        model = opex_model(model_dir, is_synthetic)
        kpis = dataset_inputs(configs, days, cell_key, is_synthetic)
        if body.also:
            both = [
                Step(s.action_id, s.share, s.tilt_delta_deg, s.power_delta_db, facing)
                for s in steps
            ]
            predicted = model.predict_pair(configs, cell_key, both, kpis)
        else:
            predicted = model.predict(
                configs,
                cell_key,
                body.action_id,
                body.share,
                body.tilt_delta_deg,
                kpis,
                body.power_delta_db,
                facing,
            )
    except PredictionUnavailable as exc:
        raise HTTPException(status_code=422, detail=f"Pas de prédiction : {exc}") from exc
    backed = predicted.evidence or model.evidence(cell, body.action_id, kpis)
    also = body.also.action_id if body.also else None
    return {"method": "learned", "evidence": backed, "also": also, **_answer(predicted)}


def _facing(listed: list[dict[str, Any]], pair: bool) -> str | None:
    """The cell that the engine chose to uptilt, for the same kind of simulation first."""
    for r in sorted(listed, key=lambda r: ("also" in r["setting"]) != pair):
        for step in (r["setting"], r["setting"].get("also") or {}):
            if step.get("facing"):
                return step["facing"]
        # A network loaded by an older version.
        if r["action_id"] == "uptilt_facing" and r["helpers"]:
            return r["helpers"][0]
    return None


def _answer(predicted: CapexPrediction) -> dict[str, Any]:
    answer = asdict(predicted)
    answer.pop("evidence")
    return answer


@router.get("/cells/{cell_key}/actions")
async def v3_cell_actions(request: Request, response: Response, cell_key: str) -> dict[str, Any]:
    """Every simulator action for the cell: engine order first, then the rest, with why not."""
    pool = await _pool(request)
    ds = await _active(pool)
    configs, days = await _local_network(pool, ds["dataset_revision"], cell_key)
    listed = await _recommended(pool, ds["dataset_revision"], cell_key)
    model_dir = request.app.state.settings.capex_model_dir
    actions = await asyncio.to_thread(
        _action_list, configs, days, cell_key, listed, model_dir, ds["is_synthetic"]
    )
    _no_store(response)
    return {"dataset_revision": ds["dataset_revision"], "cell_key": cell_key, "actions": actions}


@router.post("/cells/{cell_key}/simulate")
async def v3_simulate(
    request: Request, response: Response, cell_key: str, body: SimulationRequest
) -> dict[str, Any]:
    wanted = [body.action_id, *([body.also.action_id] if body.also else [])]
    if len(set(wanted)) < len(wanted) or not set(wanted) <= set(ACTION_PRIORS):
        raise HTTPException(status_code=422, detail="Action inconnue.")
    pool = await _pool(request)
    ds = await _active(pool)
    configs, days = await _local_network(pool, ds["dataset_revision"], cell_key)
    listed = await _recommended(pool, ds["dataset_revision"], cell_key)
    facing = _facing(listed, bool(body.also)) if "uptilt_facing" in wanted else None
    model_dir = request.app.state.settings.capex_model_dir
    payload = await asyncio.to_thread(
        _run_simulation, configs, days, cell_key, body, model_dir, ds["is_synthetic"], facing
    )
    _no_store(response)
    return {
        "dataset_revision": ds["dataset_revision"],
        "is_synthetic": ds["is_synthetic"],
        **payload,
    }
