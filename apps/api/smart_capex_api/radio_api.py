"""V3 Radio endpoints: ranked recommendations and the per-cell assessment.

Both read the tables written by ``radio_build`` for the active revision and are
never cached by shared proxies, like the other network performance endpoints.
"""

from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from typing import Any, Literal

import asyncpg
from fastapi import FastAPI, HTTPException, Query, Request, Response

Action = Literal[
    "downtilt",
    "power_reduction",
    "facing_uptilt",
    "inter_band_lb",
    "neighbour_offload",
    "add_band",
    "add_sector",
    "new_site",
]

_SCOPE = """
      FROM orange.radio_recommendation r
      JOIN orange.radio_cell_assessment a USING (revision, cell_key)
      JOIN orange.cell c USING (revision, cell_key)
      LEFT JOIN orange.cell_config cc USING (revision, cell_key)
      LEFT JOIN LATERAL (
          SELECT governorate, delegation FROM orange.site_snapshot ss
           WHERE ss.revision = r.revision AND ss.site_code = c.site_code
           ORDER BY snapshot_month DESC LIMIT 1) s ON true
     WHERE r.revision = $1 AND r.is_primary
       AND ($2::text IS NULL OR a.technology = $2)
       AND ($3::text IS NULL OR a.priority = $3)
       AND ($4::text IS NULL OR s.governorate = $4)
"""


def _plain(row: asyncpg.Record) -> dict[str, Any]:
    item = dict(row)
    if isinstance(item.get("rationale"), str):
        item["rationale"] = json.loads(item["rationale"])
    return item


def register_radio_routes(
    app: FastAPI,
    ensure_pool: Callable[[Request], Awaitable[asyncpg.Pool]],
    is_generated: Callable[[asyncpg.Pool, str], Awaitable[bool]],
) -> None:
    async def active_revision(pool: asyncpg.Pool) -> str:
        revision = await pool.fetchval("SELECT revision FROM orange_meta.active_publication")
        built = revision and await pool.fetchval(
            "SELECT EXISTS (SELECT 1 FROM orange.radio_cell_assessment WHERE revision=$1)", revision
        )
        if not built:
            raise HTTPException(status_code=404, detail="Aucune recommandation radio publiée.")
        return revision

    @app.get("/api/v1/radio/recommendations")
    async def recommendations(
        request: Request,
        response: Response,
        technology: Literal["4G", "5G"] | None = Query(default=None),
        priority: Literal["P0", "P1", "P2"] | None = Query(default=None),
        governorate: str | None = Query(default=None, max_length=80),
        action: Action | None = Query(default=None),  # noqa: B008
        limit: int = Query(default=50, ge=1, le=500),
        offset: int = Query(default=0, ge=0),
    ) -> dict[str, Any]:
        response.headers["Cache-Control"] = "private, no-store"
        pool = await ensure_pool(request)
        revision = await active_revision(pool)
        scope = (revision, technology, priority, governorate)
        by_action = await pool.fetch(
            "SELECT r.action, r.kind, count(*)::int AS cells, sum(r.ue_recovered) AS ue_recovered,"
            " sum(r.gb_recovered_month) AS gb_recovered_month"
            + _SCOPE
            + " GROUP BY r.action, r.kind ORDER BY cells DESC",
            *scope,
        )
        rows = await pool.fetch(
            "SELECT r.cell_key, c.cell_name, c.site_code, a.technology, cc.band, cc.sector,"
            " s.governorate, s.delegation,"
            " a.priority, a.congested_days, a.days_observed, r.action, r.kind, r.horizon,"
            " r.recovery_rate, r.ue_recovered,"
            " r.gb_recovered_month, r.after_prb, r.clears_congestion, r.national_rank, r.rationale"
            + _SCOPE
            + " AND ($5::text IS NULL OR r.action = $5)"
            + " ORDER BY r.national_rank LIMIT $6 OFFSET $7",
            *scope,
            action,
            limit,
            offset,
        )
        state = await pool.fetchrow(
            """SELECT count(*) FILTER (WHERE chronic)::int AS chronic,
                      count(*) FILTER (WHERE chronic AND core_limited)::int AS core_limited,
                      count(*) FILTER (WHERE chronic AND coverage_limited AND NOT core_limited)::int
                        AS coverage_limited,
                      min(window_start) AS window_start, max(window_end) AS window_end
                 FROM orange.radio_cell_assessment
                WHERE revision=$1 AND ($2::text IS NULL OR technology=$2)""",
            revision,
            technology,
        )
        selected = [r for r in by_action if action is None or r["action"] == action]
        return {
            "dataset_revision": revision,
            "is_synthetic": await is_generated(pool, revision),
            "assessment": dict(state),
            "by_action": [dict(r) for r in by_action],
            "total": sum(r["cells"] for r in selected),
            "items": [_plain(r) for r in rows],
        }

    @app.get("/api/v1/radio/cells/{cell_key}")
    async def cell_detail(cell_key: str, request: Request, response: Response) -> dict[str, Any]:
        response.headers["Cache-Control"] = "private, no-store"
        pool = await ensure_pool(request)
        revision = await active_revision(pool)
        row = await pool.fetchrow(
            "SELECT * FROM orange.radio_cell_assessment WHERE revision=$1 AND cell_key=$2",
            revision,
            cell_key,
        )
        if row is None:
            raise HTTPException(status_code=404, detail="Cellule inconnue.")
        config = await pool.fetchrow(
            "SELECT * FROM orange.cell_config WHERE revision=$1 AND cell_key=$2", revision, cell_key
        )
        actions = await pool.fetch(
            """SELECT action, kind, horizon, is_primary, recovery_rate, ue_recovered,
                      gb_recovered_month, after_prb,
                      clears_congestion, national_rank, rationale
                 FROM orange.radio_recommendation WHERE revision=$1 AND cell_key=$2
                ORDER BY is_primary DESC, array_position(ARRAY['short','medium','long'], horizon),
                         recovery_rate DESC""",
            revision,
            cell_key,
        )
        neighbours = await pool.fetch(
            """SELECT n.neighbour_cell_key, c.cell_name, c.site_code, n.relation, n.distance_m,
                      n.neighbour_prb_p95, n.has_headroom
                 FROM orange.radio_neighbour n
                 JOIN orange.cell c ON c.revision=n.revision AND c.cell_key=n.neighbour_cell_key
                WHERE n.revision=$1 AND n.cell_key=$2 ORDER BY n.distance_m, n.neighbour_prb_p95""",
            revision,
            cell_key,
        )
        layers = await pool.fetch(
            "SELECT DISTINCT band, layer FROM orange.cell_config"
            " WHERE revision=$1 AND band IS NOT NULL AND layer IS NOT NULL",
            revision,
        )
        hidden = {"revision", "cell_key"}
        return {
            "dataset_revision": revision,
            "is_synthetic": await is_generated(pool, revision),
            "cell_key": cell_key,
            "assessment": {k: v for k, v in dict(row).items() if k not in hidden},
            "config": {k: v for k, v in dict(config).items() if k not in hidden}
            if config
            else None,
            "band_layers": {r["band"]: r["layer"] for r in layers},
            "recommendations": [_plain(r) for r in actions],
            "neighbours": [dict(r) for r in neighbours],
        }
