"""Files of the import page, and the work done on them.

Everything is in one folder on this computer (``IMPORT_DIR``):

    draft/<id>/meta.json     one uploaded file: name, state, report
    draft/<id>/raw           the file as uploaded, removed once the network is loaded
    draft/<id>/kpi-<n>.parquet, lists.json    its cleaned content
    memory.json              answers of the user: columns and band letters
    publish.json             state of the last "Open the map"

The work runs in another process (``python -m smart_capex_api.ingest.store``), one
job at a time: a large export must neither block the map nor keep memory after.
"""

from __future__ import annotations

import asyncio
import datetime as dt
import json
import logging
import os
import re
import shutil
import sys
import traceback
import uuid
from pathlib import Path
from typing import Any

from . import build, kpi, sites
from .columns import KPI_FIELDS, SITE_FIELDS, find_header
from .tables import HEADER_SCAN, UnreadableFile, head, open_tables

logger = logging.getLogger(__name__)
KEEP_FREE = 2 * 1024**3
"""Room that an upload always leaves on the disk."""
WAITING, READING, ASKING, READY, REFUSED = "waiting", "reading", "asking", "ready", "refused"


def read_json(path: Path, default: Any = None) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default


def write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(f"{path.name}.{uuid.uuid4().hex[:8]}.part")
    part.write_text(json.dumps(value), encoding="utf-8")
    os.replace(part, path)


class Store:
    def __init__(self, root: str | Path) -> None:
        self.root = Path(root)
        self.draft = self.root / "draft"

    # --- Files ---------------------------------------------------------------

    def folder(self, file_id: str) -> Path:
        if not re.fullmatch(r"[0-9a-f]{12}", file_id):
            raise FileNotFoundError(file_id)
        path = self.draft / file_id
        if not (path / "meta.json").exists():
            raise FileNotFoundError(file_id)
        return path

    def metas(self) -> list[dict[str, Any]]:
        found = [read_json(p) for p in self.draft.glob("*/meta.json")]
        return sorted((m for m in found if m), key=lambda m: m["order"])

    def room(self, size: int) -> bool:
        self.draft.mkdir(parents=True, exist_ok=True)
        return shutil.disk_usage(self.draft).free - size > KEEP_FREE

    def new_file(self, name: str) -> tuple[str, Path]:
        file_id = uuid.uuid4().hex[:12]
        folder = self.draft / file_id
        folder.mkdir(parents=True)
        return file_id, folder / "raw"

    def add(self, file_id: str, name: str, section: str) -> dict[str, Any]:
        clean = re.sub(r"[\x00-\x1f]", "", Path(name.replace("\\", "/")).name)[:160] or "file"
        meta = {
            "id": file_id,
            "name": clean,
            "section": section,
            "size": (self.draft / file_id / "raw").stat().st_size,
            "order": dt.datetime.now(dt.UTC).timestamp(),
            "state": WAITING,
            "answers": {},
            "reports": [],
        }
        write_json(self.draft / file_id / "meta.json", meta)
        return meta

    def discard(self, file_id: str) -> None:
        shutil.rmtree(self.draft / file_id, ignore_errors=True)

    def clear(self) -> None:
        for path in self.draft.glob("*"):
            shutil.rmtree(path, ignore_errors=True)
        (self.root / "publish.json").unlink(missing_ok=True)

    # --- Answers -------------------------------------------------------------

    def memory(self) -> dict[str, Any]:
        return {"columns": {}, "units": {}, "bands": {}, **read_json(self.root / "memory.json", {})}

    def remember_column(self, field: str, header: str) -> None:
        memory = self.memory()
        known = [h for h in memory["columns"].get(field, []) if h != header]
        memory["columns"][field] = [header, *known][:20]
        write_json(self.root / "memory.json", memory)

    def remember_unit(self, field: str, header: str, unit: str) -> None:
        memory = self.memory()
        memory["units"].setdefault(field, {})[header] = unit
        write_json(self.root / "memory.json", memory)

    def remember_bands(self, bands: dict[str, str]) -> None:
        memory = self.memory()
        memory["bands"].update(bands)
        write_json(self.root / "memory.json", memory)

    def state(self) -> dict[str, Any]:
        files = self.metas()
        lists = [m for m in files if m["state"] == READY and m.get("kind") == "lists"]
        kpis = [m for m in files if m["state"] == READY and m.get("kind") == "kpi"]
        return {
            "files": files,
            "ready": bool(lists and kpis) and all(m["state"] in (READY, REFUSED) for m in files),
            "publish": read_json(self.root / "publish.json"),
        }


# --- Work --------------------------------------------------------------------


def check_file(store: Store, file_id: str) -> None:
    """Read one uploaded file and write its report."""
    folder = store.folder(file_id)
    meta = read_json(folder / "meta.json")
    meta.update(state=READING, error=None, reports=[])
    write_json(folder / "meta.json", meta)
    work = folder / "work"
    try:
        memory = store.memory()
        remembered = memory["columns"]
        reports, lists = [], []
        for i, table in enumerate(open_tables(folder / "raw", meta["name"], work)):
            top = head(table, HEADER_SCAN)
            at = find_header(top, KPI_FIELDS)
            headers = [str(h) for h in top[at]] if at is not None else []
            if headers and kpi.looks_like_kpi(headers):
                out = folder / f"kpi-{i}.parquet"
                answers = meta["answers"].get(str(i), {})
                report = kpi.clean(
                    table, out, work, answers, remembered, meta["name"], memory["units"]
                )
                report.update(index=i, path=out.name)
                reports.append(report)
                continue
            found = sites.read_table(table, meta["name"], remembered)
            if found is None:
                at = find_header(top, SITE_FIELDS)
                reports.append({"kind": "ignored", "index": i, "table": table.name})
                continue
            lists.append(found)
            reports.append({k: v for k, v in found.items() if k != "records"} | {"index": i})
        kinds = {r["kind"] for r in reports}
        if "kpi" in kinds:
            meta["kind"] = "kpi"
        elif kinds & {"cells", "sites"}:
            meta["kind"] = "lists"
        else:
            raise UnreadableFile("not_recognised")
        if lists:
            write_json(folder / "lists.json", lists)
        meta["reports"] = reports
        meta["state"] = ASKING if any(r.get("questions") for r in reports) else READY
    except UnreadableFile as exc:
        meta.update(state=REFUSED, error=str(exc))
    except Exception:
        logger.exception("import: %s could not be read", file_id)
        meta.update(state=REFUSED, error="unexpected")
    finally:
        shutil.rmtree(work, ignore_errors=True)
    if folder.exists():  # it may have been removed meanwhile
        write_json(folder / "meta.json", meta)


def prepare(store: Store, name: str, work: Path, progress: Any = lambda *_: None) -> dict[str, Any]:
    """Build the network from the ready files. Writes the loader's files in ``work/dataset``."""
    metas = [m for m in store.metas() if m["state"] == READY]
    reports = [r for m in metas for r in m["reports"] if r["kind"] != "ignored"]
    tables = [t for m in metas for t in read_json(store.draft / m["id"] / "lists.json", [])]
    files = [
        {**r, "path": str(store.draft / m["id"] / r["path"]), "order": m["order"]}
        for m in metas
        for r in m["reports"]
        if r["kind"] == "kpi"
    ]
    if not tables:
        raise build.NotReady("no_sites")
    if not files:
        raise build.NotReady("no_kpis")
    work.mkdir(parents=True, exist_ok=True)
    busy = work / "busy.parquet"
    summary = build.busy_hours(files, busy, work, lambda x: progress("busy_hours", x))
    progress("network", 0.0)
    net = build.network(tables, summary["cells"], store.memory()["bands"])
    found = build.checks(reports, net, summary)
    result = {
        "checks": found,
        "bands_to_confirm": net["bands_to_confirm"],
        "cells": len(net["cells"]),
        "sites": len(net["sites"]),
        "first": summary["first"],
        "last": summary["last"],
        "days_used": summary["days_used"],
        "days_in_files": summary["days_in_files"],
        "coverage": summary["coverage"],
        "peak_hours": summary["peak_hours"],
        "totals": summary["totals"],
    }
    if any(c["status"] == build.FAIL for c in found):
        return {**result, "blocked": True}
    manifest = build.write_dataset(work / "dataset", busy, net, summary, name, work)
    kept = {k: v for k, v in result.items() if k != "bands_to_confirm"}
    manifest["import"] = kept
    write_json(work / "dataset" / "manifest.json", manifest)
    return {**result, "blocked": False, "dataset_revision": manifest["dataset_revision"]}


def publish(store: Store, name: str, database_url: str) -> None:
    status = {"state": "running", "step": "busy_hours", "progress": 0.0, "name": name}
    target = store.root / "publish.json"
    work = store.root / "work"
    shutil.rmtree(work, ignore_errors=True)

    def progress(step: str, share: float) -> None:
        status.update(step=step, progress=round(share, 3))
        write_json(target, status)

    progress("busy_hours", 0.0)
    try:
        result = prepare(store, name, work, progress)
        if result["blocked"]:
            write_json(target, {**result, "state": "blocked", "name": name})
            return
        progress("loading", 0.0)
        from ..v3_load import EmptyNetwork, load

        try:
            asyncio.run(load(work / "dataset", database_url))
        except EmptyNetwork as exc:
            raise build.NotReady("no_measured_cell") from exc
        for meta in store.metas():
            (store.draft / meta["id"] / "raw").unlink(missing_ok=True)
        write_json(target, {**result, "state": "done", "name": name})
    except build.NotReady as exc:
        write_json(target, {"state": "failed", "error": str(exc), "name": name})
    except Exception:
        logger.exception("import: the network could not be loaded")
        traceback.print_exc()
        write_json(target, {"state": "failed", "error": "unexpected", "name": name})
    finally:
        shutil.rmtree(work, ignore_errors=True)


# --- One job at a time, in another process -----------------------------------


class Worker:
    """Queue of the API process. Jobs left by a stopped server are taken up again."""

    def __init__(self, store: Store, database_url: str) -> None:
        self.store = store
        self.database_url = database_url
        self.queue: asyncio.Queue[tuple[str, ...]] = asyncio.Queue()
        self.task: asyncio.Task | None = None
        self.busy: tuple[str, ...] | None = None

    def start(self) -> None:
        if self.task is not None and not self.task.done():
            return
        for meta in self.store.metas():
            if meta["state"] in (WAITING, READING):
                self.queue.put_nowait(("check", meta["id"]))
        last = read_json(self.store.root / "publish.json")
        if last and last["state"] == "running":
            write_json(
                self.store.root / "publish.json", {**last, "state": "failed", "error": "stopped"}
            )
        self.task = asyncio.create_task(self._run())

    def add(self, *job: str) -> None:
        self.queue.put_nowait(job)

    async def _run(self) -> None:
        while True:
            self.busy = await self.queue.get()
            try:
                process = await asyncio.create_subprocess_exec(
                    sys.executable,
                    "-m",
                    "smart_capex_api.ingest.store",
                    str(self.store.root),
                    *self.busy,
                    env={**os.environ, "DATABASE_URL": self.database_url},
                )
                code = await process.wait()
                if code:
                    self._stopped(self.busy)
            except Exception:
                logger.exception("import: job %s failed", self.busy[0])
                self._stopped(self.busy)
            finally:
                self.busy = None

    def _stopped(self, job: tuple[str, ...]) -> None:
        """The process ended on its own, most often for lack of memory."""
        if job[0] == "publish":
            write_json(self.store.root / "publish.json", {"state": "failed", "error": "stopped"})
            return
        path = self.store.draft / job[1] / "meta.json"
        if meta := read_json(path):
            write_json(path, {**meta, "state": REFUSED, "error": "stopped"})


def main(argv: list[str]) -> None:
    store = Store(argv[0])
    if argv[1] == "check":
        try:
            check_file(store, argv[2])
        except FileNotFoundError:
            pass  # removed while it waited
    elif argv[1] == "publish":
        publish(store, argv[2], os.environ["DATABASE_URL"])


if __name__ == "__main__":
    main(sys.argv[1:])
