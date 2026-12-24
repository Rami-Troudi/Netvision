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

from .antenna_model import MAX_SITES
from .capex_model import LEARNED_ACTIONS, PredictionUnavailable, capex_model
from .errors import ServiceFailure
from .infrastructure import shared_pool
from .opex_model import OPEX_ACTIONS, dataset_inputs, opex_model
from .v3_engine import (
    ACTION_PRIORS,
    CHRONIC_MIN_DAYS,
    NEIGHBOUR_MAX_SITES,
    P0_MIN_PRB,
    P0_MIN_SHARE,
    PRB_CONGESTED,
    PRB_HELPER_MAX,
    THROUGHPUT_LOW_KBPS,
    USERS_HIGH,
    CellConfig,
    CellDay,
    SiteIndex,
    candidate_actions,
    choose_action,
    classify_cell,
    evidence,
)
from .v3_sim import (
    COEFFICIENT_RANGES,
    SIM_ACTIONS,
    ActionOutcome,
    Simulator,
    action_blocker,
    advise_qualifies,
    advised_action,
    compare_action,
    run_ensemble,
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
        "prb_helper_max": PRB_HELPER_MAX,
        "chronic_min_days": CHRONIC_MIN_DAYS,
        "p0_min_share": P0_MIN_SHARE,
        "p0_min_prb": P0_MIN_PRB,
        "actions": [
            {"action_id": k, "family": v[0], "recovery_rate": v[1], "label": v[2]}
            for k, v in ACTION_PRIORS.items()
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
               r.recovery_rate, r.feasibility, r.recovered_users_month, r.recovered_gb_month,
               r.helper_cells, r.reason, r.exclusion, r.sim_target_days_before,
               r.sim_target_days_after, r.sim_net_users_month, r.sim_net_gb_month,
               r.sim_newly_congested, r.advised_action_id, r.advised_label,
               r.advised_family, r.advised_days_after, r.advised_net_users_month,
               r.advised_p_solved, r.advised_newly_congested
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


def _supported(rec: dict[str, Any], technology: str | None = None) -> dict[str, Any]:
    """Drop the simulated results of OPEX actions, which real data did not confirm, and say
    how far it backs the action itself."""
    if technology and rec.get("family") == "OPEX":
        rec["evidence"] = evidence(rec["action_id"], technology)
    if rec.get("family") == "OPEX":
        rec.update({k: None for k in rec if k.startswith("sim_")})
    if rec.get("advised_family") == "OPEX":
        rec.update({k: None for k in rec if k.startswith("advised_")})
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
        recommendation["sim_params"] = _json(recommendation.get("sim_params"))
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


class SimulationRequest(BaseModel):
    action_id: str
    tilt_delta_deg: float | None = Field(default=None, ge=-10, le=10)
    power_delta_db: float | None = Field(default=None, ge=-6, le=6)
    share: float | None = Field(default=None, ge=0, le=0.9)
    ensemble: int = Field(default=16, ge=0, le=64)


async def _local_network(pool: asyncpg.Pool, rev: str, cell_key: str):
    """Cells and days around one cell: every site within 9 km, and what the engine needs.

    In remote areas the closest sites are further than that. Without them the engine
    would find no neighbour here, and not the action it recommended on the whole network.
    So the sites that can be neighbours are always read, with the one closest to each, and
    the closest sites of the same band, which the radio model needs.

    Only the days of the target's site and of its neighbour sites are read: no other cell
    can help or be affected, and in a city their days took most of the time.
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
            SELECT site_id, geom FROM others ORDER BY m, site_id LIMIT $4
        ), same_band AS (
            SELECT o.site_id FROM others o WHERE EXISTS (
                SELECT 1 FROM netvision_v3.cell_config g
                JOIN netvision_v3.cell_config t USING (dataset_revision, technology, band)
                WHERE t.dataset_revision = $1 AND t.cell_key = $2 AND g.site_id = o.site_id
            ) ORDER BY o.m, o.site_id LIMIT $5
        ), kept AS (
            SELECT site_id FROM own
            UNION SELECT site_id FROM others WHERE m <= $3
            UNION SELECT site_id FROM near
            UNION SELECT site_id FROM same_band
            UNION SELECT c.site_id FROM near n CROSS JOIN LATERAL (
                SELECT s.site_id FROM sites s WHERE s.site_id <> n.site_id
                ORDER BY ST_DistanceSphere(s.geom, n.geom) LIMIT 1
            ) c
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
        NEIGHBOUR_MAX_SITES,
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
    site_id = next((c.site_id for c in configs if c.cell_key == cell_key), None)
    if site_id is None:
        raise HTTPException(status_code=404, detail="Cellule inconnue.")
    sites = await asyncio.to_thread(SiteIndex.build, configs)
    near = {site_id, *(s for s, _ in sites.neighbours[site_id])}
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
    return configs, days, sites


def _candidates(configs, days, cell_key: str, sites: SiteIndex | None = None):
    """The target's config, a simulator for its cluster, the engine's candidate actions,
    their order, and whether the engine recommends an action for this cell at all."""
    by_key = {c.cell_key: c for c in configs}
    cfg = by_key[cell_key]
    sites = sites or SiteIndex.build(configs)
    sim = Simulator(configs, days, sites)
    series = sorted((d for d in days if d.cell_key == cell_key), key=lambda d: d.day)
    cong = classify_cell(cfg.technology, series)
    by_site: dict[str, list[str]] = {}
    for c in configs:
        by_site.setdefault(c.site_id, []).append(c.cell_key)
    days_by_cell: dict[str, dict[str, CellDay]] = {}
    for d in days:
        days_by_cell.setdefault(d.cell_key, {})[d.day] = d
    if not cong.congested_days:
        # Not congested: evaluate the action over every observed busy hour.
        cong.congested_days = tuple(d.day for d in series)
        cong.mean_prb_congested = max((d.prb or 0 for d in series), default=0)
    found = candidate_actions(cfg, cong, by_key, by_site, days_by_cell, sites)
    ranked = cong.chronic and cong.exclusion is None
    return cfg, sim, {c.action_id: c for c in found}, choose_action(found, cfg.technology), ranked


def _action_list(
    configs,
    days,
    cell_key: str,
    compare: bool = False,
    sites: SiteIndex | None = None,
    model_dir: str = "",
    is_synthetic: bool = False,
) -> list[dict[str, Any]]:
    cfg, sim, candidates, (best, rest), ranked = _candidates(configs, days, cell_key, sites)
    site_cells = [c for c in configs if c.site_id == cfg.site_id and c.cell_key != cell_key]
    ordered = [c.action_id for c in ([best] if best else []) + list(rest)]
    ordered += [a for a in SIM_ACTIONS if a not in ordered]
    model = opex_model(model_dir, is_synthetic)
    kpis = dataset_inputs(configs, days, cell_key, is_synthetic)
    outcomes: dict[str, ActionOutcome] = {}
    out = []
    for action_id in ordered:
        cand = candidates.get(action_id)
        helpers = list(cand.helpers) if cand else []
        blocked = action_blocker(cfg, site_cells, action_id, helpers if cand else None)
        # The learned CAPEX actions predict PRB only, and the simulator's OPEX effects are not
        # validated: neither has days or a chance to compare.
        if compare and blocked is None and action_id not in (*LEARNED_ACTIONS, *OPEX_ACTIONS):
            outcomes[action_id] = compare_action(sim, cell_key, action_id, helpers)
        share = model.share_needed(cfg, action_id, kpis) if blocked is None else None
        out.append(
            {
                "action_id": action_id,
                "family": ACTION_PRIORS[action_id][0],
                "label": ACTION_PRIORS[action_id][2],
                "suggested": cand is not None,
                "recommended": ranked and best is not None and action_id == best.action_id,
                "applicable": blocked is None,
                "reason": blocked or (cand.reason if cand else None),
                "helpers": helpers,
                "evidence": (
                    model.evidence(cfg, action_id, kpis) if action_id in OPEX_ACTIONS else None
                ),
                "share_needed": asdict(share) if share else None,
                "share_range": model.share_range(cfg, action_id, kpis) if not blocked else None,
                "antenna": (
                    {"height_m": cfg.height_m, "tilt_deg": cfg.tilt_deg}
                    if action_id == "downtilt"
                    else None
                ),
                "outcome": asdict(outcomes[action_id]) if action_id in outcomes else None,
            }
        )
    winner = advised_action(outcomes) if ranked else None
    # Only flag a winner that solves the cell cleanly; when every action falls
    # short or saturates a neighbour, no action is put forward.
    if winner is not None and not advise_qualifies(outcomes[winner]):
        winner = None
    # Never put a later CAPEX rung forward while an earlier, uncompared one applies.
    usable = {i["action_id"] for i in out if i["applicable"]}
    if winner == "add_sector" and usable & {"add_band", *OPEX_ACTIONS}:
        winner = None
    for item in out:
        item["best_simulated"] = item["action_id"] == winner
    return out


def _run_simulation(
    configs,
    days,
    cell_key: str,
    body: SimulationRequest,
    model_dir: str = "",
    is_synthetic: bool = False,
    sites: SiteIndex | None = None,
) -> dict[str, Any]:
    cfg, sim, candidates, _, ranked = _candidates(configs, days, cell_key, sites)
    cand = candidates.get(body.action_id)
    site_cells = [c for c in configs if c.site_id == cfg.site_id and c.cell_key != cell_key]
    blocked = action_blocker(cfg, site_cells, body.action_id, cand.helpers if cand else None)
    if blocked:
        raise HTTPException(status_code=422, detail=f"Action non applicable : {blocked}")
    if body.action_id in LEARNED_ACTIONS:
        try:
            predicted = capex_model(model_dir).predict(configs, cell_key, body.action_id)
        except PredictionUnavailable as exc:
            raise HTTPException(status_code=422, detail=f"Pas de prédiction : {exc}") from exc
        return {"method": "learned", **asdict(predicted)}
    if body.action_id in OPEX_ACTIONS:
        try:
            model = opex_model(model_dir, is_synthetic)
            kpis = dataset_inputs(configs, days, cell_key, is_synthetic)
            predicted = model.predict(
                configs,
                cell_key,
                body.action_id,
                body.share,
                body.tilt_delta_deg,
                kpis,
                body.power_delta_db,
                cand.helpers[0] if cand and cand.helpers else None,
            )
        except PredictionUnavailable as exc:
            raise HTTPException(status_code=422, detail=f"Pas de prédiction : {exc}") from exc
        backed = model.evidence(cfg, body.action_id, kpis)
        return {"method": "learned", "evidence": backed, **asdict(predicted)}
    spec = sim.default_spec(cell_key, body.action_id)
    if body.share is not None:
        spec.share = body.share
    result = sim.simulate(cell_key, spec)
    if not result.days:
        raise HTTPException(status_code=422, detail="Aucune mesure pour cette cellule.")
    # A chance of solving only means something for a cell that has the problem.
    chronic = result.target_congested_before >= CHRONIC_MIN_DAYS
    ensemble = (
        run_ensemble(sim, cell_key, spec, runs=body.ensemble) if body.ensemble and chronic else None
    )
    payload = asdict(result)
    payload["ensemble"] = asdict(ensemble) if ensemble else None
    payload["coefficient_ranges"] = COEFFICIENT_RANGES
    payload["cluster_cells"] = len(configs)
    return payload


@router.get("/cells/{cell_key}/actions")
async def v3_cell_actions(
    request: Request,
    response: Response,
    cell_key: str,
    compare: bool = Query(default=False),
) -> dict[str, Any]:
    """Every simulator action for the cell: engine order first, then the rest, with why not.

    With ``compare=true`` each applicable action is also simulated with automatic
    settings (small ensemble) and the best simulated one is flagged.
    """
    pool = await _pool(request)
    ds = await _active(pool)
    configs, days, sites = await _local_network(pool, ds["dataset_revision"], cell_key)
    model_dir = request.app.state.settings.capex_model_dir
    actions = await asyncio.to_thread(
        _action_list, configs, days, cell_key, compare, sites, model_dir, ds["is_synthetic"]
    )
    _no_store(response)
    return {"dataset_revision": ds["dataset_revision"], "cell_key": cell_key, "actions": actions}


@router.post("/cells/{cell_key}/simulate")
async def v3_simulate(
    request: Request, response: Response, cell_key: str, body: SimulationRequest
) -> dict[str, Any]:
    if body.action_id not in ACTION_PRIORS:
        raise HTTPException(status_code=422, detail="Action inconnue.")
    pool = await _pool(request)
    ds = await _active(pool)
    configs, days, sites = await _local_network(pool, ds["dataset_revision"], cell_key)
    model_dir = request.app.state.settings.capex_model_dir
    payload = await asyncio.to_thread(
        _run_simulation, configs, days, cell_key, body, model_dir, ds["is_synthetic"], sites
    )
    _no_store(response)
    return {
        "dataset_revision": ds["dataset_revision"],
        "is_synthetic": ds["is_synthetic"],
        **payload,
    }
