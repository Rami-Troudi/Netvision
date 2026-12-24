"""What the page reads: the network, its KPIs, the recommendations and the simulator."""

from __future__ import annotations

import asyncio
import datetime as dt
import json
import logging
import re
from collections.abc import Callable
from dataclasses import asdict
from typing import Any

import asyncpg
from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import BaseModel, Field

from .antenna_model import MAX_SITES, Bands
from .database import DatabaseUnavailable, is_database_lost, shared_pool
from .engine import (
    ACTION_PRIORS,
    CHRONIC_MIN_DAYS,
    P0_MIN_PRB,
    P0_MIN_SHARE,
    PRB_CONGESTED,
    THROUGHPUT_LOW_KBPS,
    USERS_HIGH,
    CellConfig,
    CellDay,
    distance_m,
    evidence,
)
from .load import CELL, DAY
from .prediction import PredictionUnavailable
from .recommender import action_blocker
from .simulator import Simulator, Step


class SafeRoute(APIRoute):
    """Answers 422 or 503 where bad input or a lost database would give a 500."""

    def get_route_handler(self) -> Callable:
        handler = super().get_route_handler()

        async def safe(request: Request) -> Response:
            try:
                response = await handler(request)
                response.headers["Cache-Control"] = "private, no-store"
                return response
            except RequestValidationError as exc:
                # The input can be NaN or half a character, which JSON cannot write back.
                errors = [{k: v for k, v in e.items() if k != "input"} for e in exc.errors()]
                raise RequestValidationError(errors) from exc
            except asyncpg.CharacterNotInRepertoireError as exc:
                raise HTTPException(status_code=422, detail="Caractère non valide.") from exc
            except Exception as exc:
                if is_database_lost(exc):
                    logger.warning("database lost during %s: %r", request.url.path, exc)
                    raise DatabaseUnavailable from exc
                raise

        return safe


logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["network"], route_class=SafeRoute)


async def get_pool(request: Request) -> asyncpg.Pool:
    return await shared_pool(request.app.state)


async def _active(request: Request) -> tuple[asyncpg.Pool, asyncpg.Record]:
    """The database, and the network on the map."""
    pool = await get_pool(request)
    row = await pool.fetchrow(
        "SELECT d.* FROM netvision.active_dataset a "
        "JOIN netvision.dataset d USING (dataset_revision)"
    )
    if row is None:
        # On a first start the synthetic network is being made.
        preparing = getattr(request.app.state, "preparing", False)
        raise HTTPException(status_code=404, detail="preparing" if preparing else "no_network")
    return pool, row


def read_jsonb(value: Any) -> Any:
    return json.loads(value) if isinstance(value, str) else value


_ACCENTED = "àâäáãåçéèêëíìîïñóòôöõúùûüýÿ"
_PLAIN = "aaaaaaceeeeiiiinooooouuuuyy"


def _fold(text: str) -> str:
    """Lower case without accents, matching ``_fold_sql``."""
    return text.lower().translate(str.maketrans(_ACCENTED, _PLAIN))


def _fold_sql(column: str) -> str:
    return f"translate(lower(coalesce({column}, '')), '{_ACCENTED}', '{_PLAIN}')"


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
async def summary(request: Request) -> dict[str, Any]:
    pool, ds = await _active(request)
    rev = ds["dataset_revision"]
    totals = await pool.fetchrow(
        """
        SELECT count(*) FILTER (WHERE c.chronic) AS chronic,
               count(*) FILTER (WHERE c.priority = 'P0') AS p0,
               count(*) FILTER (WHERE c.priority = 'P1') AS p1,
               count(*) AS cells,
               coalesce(sum(c.lost_users_month) FILTER (WHERE c.chronic), 0) AS lost_users,
               coalesce(sum(c.lost_gb_month) FILTER (WHERE c.chronic), 0) AS lost_gb
        FROM netvision.cell_congestion c WHERE c.dataset_revision = $1
        """,
        rev,
    )
    by_tech = await pool.fetch(
        """
        SELECT g.technology, count(*) AS cells, count(*) FILTER (WHERE c.chronic) AS chronic
        FROM netvision.cell_config g
        LEFT JOIN netvision.cell_congestion c USING (dataset_revision, cell_key)
        WHERE g.dataset_revision = $1 GROUP BY g.technology ORDER BY g.technology
        """,
        rev,
    )
    actions = await pool.fetch(
        """
        SELECT action_id, family, label, count(*) AS cells,
               coalesce(sum(recovered_users_month), 0) AS users,
               coalesce(sum(recovered_gb_month), 0) AS gb
        FROM netvision.recommendation
        WHERE dataset_revision = $1 AND action_id IS NOT NULL
        GROUP BY action_id, family, label ORDER BY count(*) DESC
        """,
        rev,
    )
    excluded = await pool.fetch(
        "SELECT exclusion, count(*) AS cells FROM netvision.recommendation "
        "WHERE dataset_revision=$1 AND exclusion IS NOT NULL GROUP BY exclusion",
        rev,
    )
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
        "engine": read_jsonb(ds["engine_summary"]),
    }


@router.get("/network/cells")
async def network_cells(request: Request) -> dict[str, Any]:
    """Every cell as columns, in ``cell_key`` order (the order of the day endpoint)."""
    pool, ds = await _active(request)
    rows = await pool.fetch(
        """
        SELECT g.cell_key, g.site_id, g.sector, g.technology, g.band, g.azimuth_deg,
               g.longitude, g.latitude,
               c.days_congested, c.days_observed, c.lost_users_month, c.lost_gb_month
        FROM netvision.cell_config g
        LEFT JOIN netvision.cell_congestion c USING (dataset_revision, cell_key)
        WHERE g.dataset_revision = $1 ORDER BY g.cell_key
        """,
        ds["dataset_revision"],
    )
    sites = await pool.fetch(
        "SELECT site_id, site_name, delegation_name, governorate_name "
        "FROM netvision.site WHERE dataset_revision = $1",
        ds["dataset_revision"],
    )
    columns = list(rows[0].keys()) if rows else []
    return {
        "dataset_revision": ds["dataset_revision"],
        "is_synthetic": ds["is_synthetic"],
        "cells": {name: [r[name] for r in rows] for name in columns},
        "sites": {r["site_id"]: [r[1], r[2], r[3]] for r in sites},
    }


@router.get("/network/days")
async def network_days(request: Request) -> dict[str, Any]:
    """Network totals per observed day, for the console timeline."""
    pool, ds = await _active(request)
    rows = await pool.fetch(
        """
        SELECT day, count(prb) AS cells_observed,
               count(*) FILTER (WHERE congested) AS congested,
               avg(prb) AS avg_load, avg(throughput_kbps) AS avg_throughput, avg(cqi) AS avg_cqi
        FROM netvision.cell_day_kpi WHERE dataset_revision = $1 GROUP BY day ORDER BY day
        """,
        ds["dataset_revision"],
    )
    return {
        "dataset_revision": ds["dataset_revision"],
        "days": [{**dict(r), "day": r["day"].isoformat()} for r in rows],
    }


@router.get("/network/days/{day}")
async def network_day(request: Request, day: dt.date) -> dict[str, Any]:
    """One day of busy-hour KPIs as columns aligned with ``/network/cells``."""
    pool, ds = await _active(request)
    names = ("prb", "throughput_kbps", "users", "traffic_gb", "cqi", "ta_p90_m", "congested")
    aggregates = ", ".join(f"array_agg(k.{n} ORDER BY g.cell_key) AS {n}" for n in names)
    row = await pool.fetchrow(
        f"""
        SELECT count(k.cell_key) AS observed, {aggregates}
        FROM netvision.cell_config g
        LEFT JOIN netvision.cell_day_kpi k
          ON k.dataset_revision = g.dataset_revision AND k.cell_key = g.cell_key AND k.day = $2
        WHERE g.dataset_revision = $1
        """,
        ds["dataset_revision"],
        day,
    )
    if not row["observed"]:
        raise HTTPException(status_code=404, detail="Aucune mesure pour ce jour.")
    return {
        "dataset_revision": ds["dataset_revision"],
        "day": day.isoformat(),
        **{n: row[n] for n in names},
    }


@router.get("/recommendations")
async def recommendations(
    request: Request,
    technology: str | None = Query(default=None, pattern="^(4G|5G)$"),
    priority: str | None = Query(default=None, pattern="^(P0|P1)$"),
    family: str | None = Query(default=None, pattern="^(OPEX|CAPEX)$"),
    action: str | None = Query(default=None),
    q: str | None = Query(default=None, max_length=80),
    include_excluded: bool = Query(default=False),
    excluded_only: bool = Query(default=False),
    limit: int = Query(default=200, ge=1, le=5000),
    offset: int = Query(default=0, ge=0, le=10_000_000),
) -> dict[str, Any]:
    pool, ds = await _active(request)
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
        FROM netvision.recommendation r
        JOIN netvision.cell_config g USING (dataset_revision, cell_key)
        JOIN netvision.cell_congestion c USING (dataset_revision, cell_key)
        LEFT JOIN netvision.site s USING (dataset_revision, site_id)
        WHERE {sql_where}
    """
    total = await pool.fetchval(f"SELECT count(*) {base}", *args)
    rows = await pool.fetch(
        f"""
        SELECT r.cell_key, g.site_id, s.site_name, s.governorate_name, s.delegation_name,
               g.sector, g.technology, g.band, g.azimuth_deg,
               g.longitude, g.latitude,
               c.priority, c.days_congested, c.days_observed, c.mean_prb_congested,
               c.lost_users_month, c.lost_gb_month, r.rank, r.action_id, r.family, r.label,
               r.recovery_rate, r.recovered_users_month, r.recovered_gb_month,
               r.helper_cells, r.reason, r.exclusion, r.days_before, r.days_after,
               r.days_after_range, r.overloads, r.setting
        {base}
        ORDER BY r.rank NULLS LAST, c.lost_users_month DESC, r.cell_key
        LIMIT {int(limit)} OFFSET {int(offset)}
        """,
        *args,
    )
    return {
        "dataset_revision": ds["dataset_revision"],
        "is_synthetic": ds["is_synthetic"],
        "total": total,
        "items": [_supported(dict(r), r["technology"]) for r in rows],
    }


def _supported(rec: dict[str, Any], technology: str) -> dict[str, Any]:
    """Say what the effect of an action rests on, and read its setting."""
    rec["setting"] = setting = read_jsonb(rec.get("setting")) or {}
    if rec.get("action_id"):
        backed = evidence(rec["action_id"], technology, setting.get("distance_m", 0.0))
        rec["evidence"] = "physics" if "also" in setting else backed
    return rec


@router.get("/cells/{cell_key}")
async def cell(request: Request, cell_key: str) -> dict[str, Any]:
    pool, ds = await _active(request)
    rev = ds["dataset_revision"]
    cfg = await pool.fetchrow(
        "SELECT g.cell_key, g.site_id, g.sector, g.technology, g.band, g.azimuth_deg, "
        "g.tilt_deg, g.height_m, g.power_dbm, g.max_power_dbm, g.bandwidth_mhz, "
        "g.longitude, g.latitude, s.site_name, "
        "s.delegation_name, s.governorate_name FROM netvision.cell_config g "
        "LEFT JOIN netvision.site s USING (dataset_revision, site_id) "
        "WHERE g.dataset_revision=$1 AND g.cell_key=$2",
        rev,
        cell_key,
    )
    if cfg is None:
        raise HTTPException(status_code=404, detail="Cellule inconnue.")
    cong = await pool.fetchrow(
        "SELECT * FROM netvision.cell_congestion WHERE dataset_revision=$1 AND cell_key=$2",
        rev,
        cell_key,
    )
    rec = await pool.fetchrow(
        "SELECT * FROM netvision.recommendation WHERE dataset_revision=$1 AND cell_key=$2",
        rev,
        cell_key,
    )
    series = await pool.fetch(
        "SELECT day, prb, throughput_kbps, users, traffic_gb, cqi, congested "
        "FROM netvision.cell_day_kpi WHERE dataset_revision=$1 AND cell_key=$2 ORDER BY day",
        rev,
        cell_key,
    )
    site_cells = await pool.fetch(
        """
        SELECT g.cell_key, g.sector, g.technology, g.band, g.azimuth_deg, g.tilt_deg,
               c.days_congested, c.priority,
               (SELECT avg(k.prb) FROM netvision.cell_day_kpi k
                 WHERE k.dataset_revision = g.dataset_revision AND k.cell_key = g.cell_key)
                 AS mean_prb
        FROM netvision.cell_config g
        LEFT JOIN netvision.cell_congestion c USING (dataset_revision, cell_key)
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
                   g.longitude, g.latitude,
                   (SELECT avg(k.prb) FROM netvision.cell_day_kpi k
                     WHERE k.dataset_revision = g.dataset_revision
                       AND k.cell_key = g.cell_key) AS mean_prb
            FROM netvision.cell_config g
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


async def _around(
    pool: asyncpg.Pool, rev: str, cell_key: str
) -> tuple[list[CellConfig], list[CellDay]]:
    """Cells and days around one cell: every site within 9 km, and what the simulator needs.

    In remote areas the closest sites are further than that, so the closest site and the
    closest sites of the same band, which the radio model needs, are always read.

    Only the days of the target's site and of the sites that the radio model can send users
    to are read: in a city the days of every site took most of the time.
    """
    places = await pool.fetch(
        """
        SELECT g.site_id, min(g.longitude) AS lon, min(g.latitude) AS lat,
               bool_or(g.technology = t.technology AND g.band = t.band) AS same_band,
               bool_or(g.cell_key = t.cell_key) AS own
        FROM netvision.cell_config g
        JOIN netvision.cell_config t ON t.dataset_revision = $1 AND t.cell_key = $2
        WHERE g.dataset_revision = $1 GROUP BY g.site_id
        """,
        rev,
        cell_key,
    )
    own = next((p for p in places if p["own"]), None)
    if own is None:
        raise HTTPException(status_code=404, detail="Cellule inconnue.")
    others = sorted(
        (distance_m(own["lon"], own["lat"], p["lon"], p["lat"]), p["site_id"], p["same_band"])
        for p in places
        if p is not own
    )
    kept = {own["site_id"], *(s for m, s, _ in others if m <= SIM_RADIUS_M)}
    kept |= {s for _, s, _ in others[:1]}
    kept |= {s for _, s, _ in [o for o in others if o[2]][:MAX_SITES]}
    columns = ", ".join(CELL)
    rows = await pool.fetch(
        f"SELECT {columns} FROM netvision.cell_config "
        "WHERE dataset_revision = $1 AND site_id = ANY($2::text[]) ORDER BY cell_key",
        rev,
        list(kept),
    )
    configs = [CellConfig(*r) for r in rows]
    target = next(c for c in configs if c.cell_key == cell_key)
    # The sites that the radio model can send users to.
    near = {target.site_id, *(s for _, s in Bands(configs).near(target))}
    keys = [c.cell_key for c in configs if c.site_id in near]
    rows = await pool.fetch(
        f"SELECT {', '.join(DAY)} FROM netvision.cell_day_kpi "
        "WHERE dataset_revision = $1 AND cell_key = ANY($2::text[])",
        rev,
        keys,
    )
    return configs, [CellDay(r[0], r[1].isoformat(), *r[2:]) for r in rows]


def _action_list(simulator: Simulator, recommended: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Every action, those of the recommendation engine first and in its order."""
    cell = simulator.cell
    site_cells = [c for c in simulator.configs.values() if c.site_id == cell.site_id]
    # Two actions together are listed under the first one, before that action alone.
    found = {r["action_id"]: r for r in reversed(recommended)}
    found = {r["action_id"]: found[r["action_id"]] for r in recommended}
    out = []
    for action_id in [*found, *(a for a in ACTION_PRIORS if a not in found)]:
        family, label = ACTION_PRIORS[action_id]
        listed = found.get(action_id)
        blocked = action_blocker(cell, site_cells, action_id)
        share = simulator.share_needed(action_id) if blocked is None else None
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
                "evidence": evidence(action_id, cell.technology),
                "share_needed": asdict(share) if share else None,
                "share_range": simulator.share_range(action_id) if blocked is None else None,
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
        "SELECT action_id, reason, helper_cells AS helpers, setting, alternatives "
        "FROM netvision.recommendation "
        "WHERE dataset_revision = $1 AND cell_key = $2 AND action_id IS NOT NULL",
        rev,
        cell_key,
    )
    if row is None:
        return []
    first = {**dict(row), "setting": read_jsonb(row["setting"])}
    return [first, *read_jsonb(first.pop("alternatives"))]


def _simulate(
    simulator: Simulator, body: SimulationRequest, facing: str | None = None
) -> dict[str, Any]:
    cell = simulator.cell
    site_cells = [c for c in simulator.configs.values() if c.site_id == cell.site_id]
    asked = [body, body.also] if body.also else [body]
    for step in asked:
        if blocked := action_blocker(cell, site_cells, step.action_id):
            raise HTTPException(status_code=422, detail=f"Action non applicable : {blocked}")
    steps = [Step(s.action_id, s.share, s.tilt_delta_deg, s.power_delta_db, facing) for s in asked]
    try:
        predicted = simulator.predict(steps)
    except PredictionUnavailable as exc:
        raise HTTPException(status_code=422, detail=f"Pas de prédiction : {exc}") from exc
    return {"also": body.also.action_id if body.also else None, **asdict(predicted)}


def _facing(listed: list[dict[str, Any]], pair: bool) -> str | None:
    """The cell that the engine chose to uptilt, for the same kind of simulation first."""
    for r in sorted(listed, key=lambda r: ("also" in r["setting"]) != pair):
        for step in (r["setting"], r["setting"].get("also") or {}):
            if step.get("facing"):
                return step["facing"]
    return None


async def _simulator(
    request: Request, cell_key: str
) -> tuple[asyncpg.Record, Simulator, list[dict[str, Any]]]:
    pool, ds = await _active(request)
    configs, days = await _around(pool, ds["dataset_revision"], cell_key)
    listed = await _recommended(pool, ds["dataset_revision"], cell_key)
    return ds, Simulator(configs, days, cell_key, ds["is_synthetic"]), listed


@router.get("/cells/{cell_key}/actions")
async def cell_actions(request: Request, cell_key: str) -> dict[str, Any]:
    """Every simulator action for the cell: engine order first, then the rest, with why not."""
    ds, simulator, listed = await _simulator(request, cell_key)
    actions = await asyncio.to_thread(_action_list, simulator, listed)
    return {"dataset_revision": ds["dataset_revision"], "cell_key": cell_key, "actions": actions}


@router.post("/cells/{cell_key}/simulate")
async def simulate(request: Request, cell_key: str, body: SimulationRequest) -> dict[str, Any]:
    wanted = [body.action_id, *([body.also.action_id] if body.also else [])]
    if len(set(wanted)) < len(wanted) or not set(wanted) <= set(ACTION_PRIORS):
        raise HTTPException(status_code=422, detail="Action inconnue.")
    ds, simulator, listed = await _simulator(request, cell_key)
    facing = _facing(listed, bool(body.also)) if "uptilt_facing" in wanted else None
    payload = await asyncio.to_thread(_simulate, simulator, body, facing)
    return {
        "dataset_revision": ds["dataset_revision"],
        "is_synthetic": ds["is_synthetic"],
        **payload,
    }
