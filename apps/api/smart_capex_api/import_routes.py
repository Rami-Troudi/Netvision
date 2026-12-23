"""API of the import page: upload files, answer questions, open the map, change network.

NetVision runs on one computer for one person and has no accounts. The writes ask
for the ``X-NetVision`` header, which a page of another site cannot send without
the browser asking this API first (CORS), and the answer is no.
"""

from __future__ import annotations

from typing import Any, Literal

import asyncpg
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field

from .ingest.columns import KPI_FIELDS, UNITS
from .ingest.sites import BANDS
from .ingest.store import ASKING, WAITING, Store, Worker, read_json, write_json
from .v3_routes import V3Route, _json, _pool

MAX_UPLOAD = 2 * 1024**3
KPI_NAMES = {f.name for f in KPI_FIELDS}


def _own_page(x_netvision: str | None = Header(default=None)) -> None:
    if x_netvision is None:
        raise HTTPException(status_code=403, detail="X-NetVision header missing")


router = APIRouter(prefix="/api/v1/import", tags=["import"], route_class=V3Route)
WRITE = [Depends(_own_page)]


def _worker(request: Request) -> Worker:
    state = request.app.state
    if getattr(state, "import_worker", None) is None:
        settings = state.settings
        state.import_worker = Worker(Store(settings.import_dir), settings.database_url)
    state.import_worker.start()
    return state.import_worker


def _file(store: Store, file_id: str) -> dict[str, Any]:
    try:
        return read_json(store.folder(file_id) / "meta.json")
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail="unknown_file") from exc


def _idle(worker: Worker) -> None:
    last = read_json(worker.store.root / "publish.json")
    if last and last["state"] == "running":
        raise HTTPException(status_code=409, detail="loading")


@router.get("/state")
async def import_state(request: Request, response: Response) -> dict[str, Any]:
    response.headers["Cache-Control"] = "private, no-store"
    return {**_worker(request).store.state(), "bands": BANDS}


@router.put("/files", status_code=201, dependencies=WRITE)
async def upload(
    request: Request,
    name: str = Query(min_length=1, max_length=300),
    section: Literal["sites", "kpi", "extra"] = "extra",
) -> dict[str, Any]:
    """The body is the file itself."""
    worker = _worker(request)
    _idle(worker)
    try:
        size = int(request.headers.get("content-length") or 0)
    except ValueError:
        size = 0
    if size > MAX_UPLOAD:
        raise HTTPException(status_code=413, detail="too_large")
    if not worker.store.room(size):
        raise HTTPException(status_code=507, detail="disk_full")
    file_id, path = worker.store.new_file(name)
    received = 0
    try:
        with path.open("wb") as fh:
            async for chunk in request.stream():
                received += len(chunk)
                if received > MAX_UPLOAD:
                    raise HTTPException(status_code=413, detail="too_large")
                fh.write(chunk)
        if not received:
            raise HTTPException(status_code=422, detail="empty")
    except BaseException:
        worker.store.discard(file_id)
        raise
    meta = worker.store.add(file_id, name, section)
    worker.add("check", file_id)
    return meta


class Answers(BaseModel):
    table: int = Field(ge=0)
    columns: dict[str, int | None] = {}
    units: dict[str, str] = {}
    date_order: Literal["dmy", "mdy"] | None = None


@router.post("/files/{file_id}/answers", dependencies=WRITE)
async def answer(request: Request, file_id: str, body: Answers) -> dict[str, Any]:
    worker = _worker(request)
    _idle(worker)
    meta = _file(worker.store, file_id)
    folder = worker.store.folder(file_id)
    if not (folder / "raw").exists():
        raise HTTPException(status_code=409, detail="send_again")
    report = next((r for r in meta["reports"] if r["index"] == body.table), None)
    if report is None or report["kind"] != "kpi":
        raise HTTPException(status_code=404, detail="unknown_table")
    headers = report["headers"]
    for field, column in body.columns.items():
        if field not in KPI_NAMES or (column is not None and not 0 <= column < len(headers)):
            raise HTTPException(status_code=422, detail="unknown_column")
        if column is not None:
            worker.store.remember_column(field, headers[column])
    if any(f not in UNITS or u not in UNITS[f] for f, u in body.units.items()):
        raise HTTPException(status_code=422, detail="unknown_unit")
    for field, unit in body.units.items():
        column = body.columns.get(field)
        chosen = report["columns"].get(field)
        header = headers[column] if column is not None else chosen and chosen["header"]
        if header:
            worker.store.remember_unit(field, header, unit)
    before = meta["answers"].get(str(body.table), {})
    meta["answers"][str(body.table)] = {
        "columns": {**before.get("columns", {}), **body.columns},
        "units": {**before.get("units", {}), **body.units},
        "date_order": body.date_order or before.get("date_order"),
    }
    # The other exports with the same question are read again with this answer.
    for other in worker.store.metas():
        if other["id"] == file_id:
            other = meta
        elif other["state"] != ASKING or not (worker.store.draft / other["id"] / "raw").exists():
            continue
        other["state"] = WAITING
        write_json(worker.store.draft / other["id"] / "meta.json", other)
        worker.add("check", other["id"])
    return meta


@router.delete("/files/{file_id}", status_code=204, dependencies=WRITE)
async def remove(request: Request, file_id: str) -> None:
    worker = _worker(request)
    _idle(worker)
    _file(worker.store, file_id)
    worker.store.discard(file_id)


@router.delete("/files", status_code=204, dependencies=WRITE)
async def remove_all(request: Request) -> None:
    """Empty the import page. Loaded networks and past answers stay."""
    worker = _worker(request)
    _idle(worker)
    worker.store.clear()


class Bands(BaseModel):
    bands: dict[str, str]


@router.post("/bands", dependencies=WRITE)
async def bands(request: Request, body: Bands) -> dict[str, Any]:
    """Band of each letter in the cell names, as ``{"4G:a": "L800"}``."""
    if any(b not in BANDS for b in body.bands.values()) or len(body.bands) > 100:
        raise HTTPException(status_code=422, detail="unknown_band")
    store = _worker(request).store
    store.remember_bands(body.bands)
    return store.memory()["bands"]


class Publish(BaseModel):
    name: str = Field(default="", max_length=80)


@router.post("/publish", status_code=202, dependencies=WRITE)
async def publish(request: Request, body: Publish) -> dict[str, Any]:
    worker = _worker(request)
    _idle(worker)
    if not worker.store.state()["ready"]:
        raise HTTPException(status_code=409, detail="not_ready")
    name = body.name.strip() or "My network"
    status = {"state": "running", "step": "busy_hours", "progress": 0.0, "name": name}
    write_json(worker.store.root / "publish.json", status)
    worker.add("publish", name)
    return status


@router.get("/networks")
async def networks(request: Request, response: Response) -> list[dict[str, Any]]:
    """Every network in the database, the one on the map included."""
    pool = await _pool(request)
    try:
        rows = await pool.fetch(
            "SELECT d.dataset_revision, d.is_synthetic, d.period_start, d.period_end, d.loaded_at, "
            "d.manifest ->> 'name' AS name, d.engine_summary ->> 'cells' AS cells, "
            "a.dataset_revision IS NOT NULL AS active FROM netvision_v3.dataset d "
            "LEFT JOIN netvision_v3.active_dataset a USING (dataset_revision) "
            "ORDER BY d.loaded_at DESC"
        )
    except asyncpg.UndefinedTableError:
        rows = []
    response.headers["Cache-Control"] = "private, no-store"
    return [
        {
            **dict(r),
            "cells": int(r["cells"] or 0),
            "period_start": r["period_start"].isoformat(),
            "period_end": r["period_end"].isoformat(),
            "loaded_at": r["loaded_at"].isoformat(),
        }
        for r in rows
    ]


@router.get("/networks/{revision}/report")
async def network_report(request: Request, response: Response, revision: str) -> dict[str, Any]:
    pool = await _pool(request)
    manifest = await pool.fetchval(
        "SELECT manifest FROM netvision_v3.dataset WHERE dataset_revision = $1", revision
    )
    if manifest is None:
        raise HTTPException(status_code=404, detail="unknown_network")
    response.headers["Cache-Control"] = "private, no-store"
    return _json(manifest).get("import") or {}


class Activate(BaseModel):
    dataset_revision: str = Field(max_length=200)


@router.post("/networks/active", dependencies=WRITE)
async def activate(request: Request, body: Activate) -> dict[str, Any]:
    pool = await _pool(request)
    done = await pool.fetchval(
        "INSERT INTO netvision_v3.active_dataset (singleton, dataset_revision) "
        "SELECT true, dataset_revision FROM netvision_v3.dataset WHERE dataset_revision = $1 "
        "ON CONFLICT (singleton) DO UPDATE SET dataset_revision = EXCLUDED.dataset_revision, "
        "activated_at = now() RETURNING dataset_revision",
        body.dataset_revision,
    )
    if done is None:
        raise HTTPException(status_code=404, detail="unknown_network")
    return {"dataset_revision": done}
