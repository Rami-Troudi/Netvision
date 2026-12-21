"""Read-only API for the NetVision V3 radio core (netvision_v3 schema)."""

from __future__ import annotations

import asyncio
import json
from dataclasses import asdict
from typing import Any

import asyncpg
from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field

from .errors import ServiceFailure
from .infrastructure import database_pool
from .v3_engine import (
    ACTION_PRIORS,
    CAPEX_LADDER,
    CHRONIC_MIN_DAYS,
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
)
from .v3_sim import COEFFICIENT_RANGES, Simulator, run_ensemble

router = APIRouter(prefix="/api/v1/v3", tags=["netvision-v3"])

UNAVAILABLE = "Aucun jeu de données NetVision V3 n'est chargé."


async def _pool(request: Request) -> asyncpg.Pool:
    if request.app.state.pool is None:
        try:
            request.app.state.pool = await database_pool(request.app.state.settings)
        except Exception as exc:
            raise ServiceFailure("postgres", "authoritative database unavailable") from exc
    return request.app.state.pool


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


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"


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
    limit: int = Query(default=200, ge=1, le=5000),
    offset: int = Query(default=0, ge=0),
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
        add(
            "(r.cell_key ILIKE ? OR coalesce(s.site_name, '') ILIKE $X"
            " OR coalesce(s.delegation_name, '') ILIKE $X"
            " OR coalesce(s.governorate_name, '') ILIKE $X)",
            "%" + q.strip().replace("%", r"\%").replace("_", r"\_") + "%",
        )
        where[-1] = where[-1].replace("$X", f"${len(args)}")
    if not include_excluded:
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
               r.sim_newly_congested
        {base}
        ORDER BY r.rank NULLS LAST, c.lost_users_month DESC
        LIMIT {int(limit)} OFFSET {int(offset)}
        """,
        *args,
    )
    _no_store(response)
    return {
        "dataset_revision": ds["dataset_revision"],
        "is_synthetic": ds["is_synthetic"],
        "total": total,
        "items": [dict(r) for r in rows],
    }


@router.get("/cells/{cell_key}")
async def v3_cell(request: Request, response: Response, cell_key: str) -> dict[str, Any]:
    pool = await _pool(request)
    ds = await _active(pool)
    rev = ds["dataset_revision"]
    cfg = await pool.fetchrow(
        "SELECT cell_key, site_id, sector, technology, band, azimuth_deg, tilt_deg, height_m, "
        "power_dbm, max_power_dbm, bandwidth_mhz, ST_X(geom) AS longitude, "
        "ST_Y(geom) AS latitude FROM netvision_v3.cell_config "
        "WHERE dataset_revision=$1 AND cell_key=$2",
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
        recommendation = dict(rec)
        recommendation.pop("dataset_revision", None)
        alts = recommendation.get("alternatives")
        recommendation["alternatives"] = json.loads(alts) if isinstance(alts, str) else alts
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
    rows = await pool.fetch(
        """
        WITH t AS (SELECT geom FROM netvision_v3.cell_config
                   WHERE dataset_revision = $1 AND cell_key = $2)
        SELECT g.cell_key, g.site_id, g.sector, g.technology, g.band, g.azimuth_deg,
               g.tilt_deg, g.height_m, g.power_dbm, g.max_power_dbm, g.bandwidth_mhz,
               ST_X(g.geom) AS lon, ST_Y(g.geom) AS lat
        FROM netvision_v3.cell_config g, t
        WHERE g.dataset_revision = $1
          AND ST_DWithin(g.geom::geography, t.geom::geography, $3)
        """,
        rev,
        cell_key,
        SIM_RADIUS_M,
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
    keys = [c.cell_key for c in configs]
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


HELPER_ACTIONS = ("interband_balancing", "neighbour_offload", "uptilt_facing")
SIM_ACTIONS = (
    "interband_balancing",
    "neighbour_offload",
    "uptilt_facing",
    "downtilt",
    "tilt_power",
    "add_band",
    "add_sector",
    "new_site",
)


def _candidates(configs, days, cell_key: str):
    """The target's config, a simulator for its cluster and the engine's candidate actions."""
    by_key = {c.cell_key: c for c in configs}
    cfg = by_key[cell_key]
    sites = SiteIndex.build(configs)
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
    return cfg, sim, {c.action_id: c for c in found}, choose_action(found)


def _not_applicable(cfg: CellConfig, action_id: str, candidates: dict[str, Any]) -> str | None:
    if action_id == "add_band" and cfg.technology != "4G":
        return "Ajout de bande : 4G uniquement."
    if action_id == "tilt_power" and cfg.max_power_dbm - cfg.power_dbm < 0.5:
        return "Déjà à la puissance maximale."
    if action_id in HELPER_ACTIONS:
        cand = candidates.get(action_id)
        if cand is None or not cand.helpers:
            return "Aucune cellule d'appui disponible."
    return None


COMPARE_RUNS = 8


def _outcome(sim: Simulator, cell_key: str, spec: Any) -> dict[str, Any]:
    """Short result of one action with automatic settings, for side-by-side comparison."""
    res = sim.simulate(cell_key, spec)
    ens = run_ensemble(sim, cell_key, spec, runs=COMPARE_RUNS)
    return {
        "days_before": res.target_congested_before,
        "days_after": res.target_congested_after,
        "net_users_month": round(res.net_users_recovered_month, 2),
        "newly_congested": list(res.helpers_newly_congested),
        "p_solved": ens.p_solved,
        "converged": res.converged_days == len(res.days),
    }


def _best(outcomes: dict[str, dict[str, Any]]) -> str | None:
    """The action to advise after simulation.

    Actions that solve the cell in at least half the runs without congesting
    another cell qualify. Among them the cahier order holds: OPEX first (best
    chance, then users), then the CAPEX ladder band, sector, new site. If none
    qualifies: no new congestion first, then chance of solving, then users.
    """
    if not outcomes:
        return None
    good = [a for a, o in outcomes.items() if not o["newly_congested"] and o["p_solved"] >= 0.5]
    opex = [a for a in good if ACTION_PRIORS[a][0] == "OPEX"]
    if opex:
        return max(opex, key=lambda a: (outcomes[a]["p_solved"], outcomes[a]["net_users_month"]))
    for rung in CAPEX_LADDER:
        if rung in good:
            return rung
    return max(
        outcomes,
        key=lambda a: (
            not outcomes[a]["newly_congested"],
            outcomes[a]["p_solved"],
            outcomes[a]["net_users_month"],
        ),
    )


def _action_list(configs, days, cell_key: str, compare: bool = False) -> list[dict[str, Any]]:
    cfg, sim, candidates, (best, rest) = _candidates(configs, days, cell_key)
    ordered = [c.action_id for c in ([best] if best else []) + list(rest)]
    ordered += [a for a in SIM_ACTIONS if a not in ordered]
    outcomes: dict[str, dict[str, Any]] = {}
    out = []
    for action_id in ordered:
        cand = candidates.get(action_id)
        blocked = _not_applicable(cfg, action_id, candidates)
        if compare and blocked is None:
            helpers = cand.helpers if (cand and action_id in HELPER_ACTIONS) else ()
            outcomes[action_id] = _outcome(
                sim, cell_key, sim.default_spec(cell_key, action_id, helpers)
            )
        out.append(
            {
                "action_id": action_id,
                "family": ACTION_PRIORS[action_id][0],
                "label": ACTION_PRIORS[action_id][2],
                "suggested": cand is not None,
                "recommended": best is not None and action_id == best.action_id,
                "applicable": blocked is None,
                "reason": blocked or (cand.reason if cand else None),
                "helpers": list(cand.helpers) if cand else [],
                "outcome": outcomes.get(action_id),
            }
        )
    winner = _best(outcomes)
    for item in out:
        item["best_simulated"] = item["action_id"] == winner
    return out


def _run_simulation(configs, days, cell_key: str, body: SimulationRequest) -> dict[str, Any]:
    cfg, sim, candidates, _ = _candidates(configs, days, cell_key)
    blocked = _not_applicable(cfg, body.action_id, candidates)
    if blocked:
        raise HTTPException(status_code=422, detail=f"Action non applicable : {blocked}")
    cand = candidates.get(body.action_id)
    helpers = cand.helpers if (cand and body.action_id in HELPER_ACTIONS) else ()
    spec = sim.default_spec(cell_key, body.action_id, helpers)
    if body.tilt_delta_deg is not None:
        spec.tilt_delta_deg = body.tilt_delta_deg
    if body.power_delta_db is not None:
        # Power cannot go above the cell's configured maximum.
        spec.power_delta_db = min(body.power_delta_db, cfg.max_power_dbm - cfg.power_dbm)
    if body.share is not None:
        spec.share = body.share
    result = sim.simulate(cell_key, spec)
    ensemble = run_ensemble(sim, cell_key, spec, runs=body.ensemble) if body.ensemble else None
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
    configs, days = await _local_network(pool, ds["dataset_revision"], cell_key)
    if not any(c.cell_key == cell_key for c in configs):
        raise HTTPException(status_code=404, detail="Cellule inconnue.")
    actions = await asyncio.to_thread(_action_list, configs, days, cell_key, compare)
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
    configs, days = await _local_network(pool, ds["dataset_revision"], cell_key)
    if not any(c.cell_key == cell_key for c in configs):
        raise HTTPException(status_code=404, detail="Cellule inconnue.")
    payload = await asyncio.to_thread(_run_simulation, configs, days, cell_key, body)
    _no_store(response)
    return {
        "dataset_revision": ds["dataset_revision"],
        "is_synthetic": ds["is_synthetic"],
        **payload,
    }
