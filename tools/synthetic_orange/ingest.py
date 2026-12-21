"""Ingest a generated synthetic network into the NetVision database.

    DATABASE_URL=postgresql://... python ingest.py --data <generated dir> [--keep-old]

Publishes one orange_meta revision named synthetic-orange-<profile>-s<seed>-<hash>
and makes it active, so the map's sites and Radio tab read it. Earlier synthetic
revisions are removed unless --keep-old is given; a real Orange revision is never
touched.

The map reads one row per cell and day, as Orange's busy-hour practice: the
busy hour is the hour of most DL traffic that day. Load, throughput, users and
quality come from that hour; DL/UL traffic is the day's total. Throughput is
stored in Mbps (kbps / 1000). The full hourly series stays in the Parquet files.
"""

from __future__ import annotations

import argparse
import asyncio
import csv
import hashlib
import json
import os
import sys
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import asyncpg
import numpy as np
import pyarrow.dataset as ds

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "apps" / "api" / "smart_capex_api"))
from network_performance import cell_key_for  # noqa: E402

BUSY_HOUR = {  # metric suffix -> generated column
    "dl_prb": "prb_dl", "ul_prb": "prb_ul", "active_dl_users": "active_dl_users", "dl_queue": "ues_queued_dl",
    "average_rrc_users": "rrc_users", "dl_throughput": "thr_dl_kbps", "reported_cqi": "cqi",
    "ul_interference": "ul_interference_dbm", "drop_rate": "drop_rate", "rrc_success": "rrc_sr",
    "call_setup_success": "s1_sr", "ta": "ta_m",
}
DAILY_SUM = {"dl_traffic": "traffic_dl_gb", "ul_traffic": "traffic_ul_gb"}
STATUS = {"En service": "En service", "En cours": "En construction", "RFI": "RFI"}


def read_csv(path: Path) -> list[dict]:
    with path.open(encoding="utf-8") as handle:
        return list(csv.DictReader(handle))


def busy_hour_rows(data: Path, tech: str):
    table = ds.dataset(data / "parquet_data" / tech, format="parquet", partitioning="hive").to_table()
    cols = {n: table.column(n).to_numpy(zero_copy_only=False) for n in table.column_names if n != "month"}
    order = np.lexsort((cols["time"], cols["cell_name"]))
    cols = {k: v[order] for k, v in cols.items()}
    names, starts = np.unique(cols["cell_name"], return_index=True)
    n = len(names)
    T = len(cols["time"]) // n
    D = T // 24
    times = cols["time"][:T]
    shaped = {k: v.reshape(n, D, 24).astype(np.float64) for k, v in cols.items() if k not in ("time", "node_name", "cell_name")}
    bh = np.nan_to_num(shaped["traffic_dl_gb"], nan=-1).argmax(axis=2)
    nodes = cols["node_name"][starts]
    for c in range(n):
        for d in range(D):
            h = int(bh[c, d])
            values = {}
            for suffix, col in BUSY_HOUR.items():
                if col in shaped:
                    v = shaped[col][c, d, h]
                    if col == "thr_dl_kbps":
                        v = v / 1000.0
                    values[suffix] = v
            for suffix, col in DAILY_SUM.items():
                values[suffix] = float(np.nansum(shaped[col][c, d]))
            values["bh_dl_traffic"] = shaped["traffic_dl_gb"][c, d, h]
            day = np.datetime64(times[d * 24], "D").astype(object)
            yield str(names[c]), str(nodes[c]), day, h, values


async def ingest(args):
    data = args.data
    manifest = json.loads((data / "manifest.json").read_text(encoding="utf-8"))
    validation_path = data / "validation.json"
    validation = json.loads(validation_path.read_text(encoding="utf-8")) if validation_path.exists() else {}
    if not validation.get("passed") and not args.allow_failed:
        raise SystemExit("validation.json is missing or failed; run validate.py first (or pass --allow-failed)")
    digest = hashlib.sha256((data / "inventory" / "cells.csv").read_bytes()).hexdigest()[:10]
    revision = f"synthetic-orange-{manifest['profile']}-s{manifest['seed']}-{digest}"
    sites = read_csv(data / "inventory" / "sites.csv")
    cells = read_csv(data / "inventory" / "cells.csv")
    omc = {r["cell_name"]: r for r in read_csv(data / "config" / "omc_snapshot.csv")}
    month = date.fromisoformat(manifest["start"]).replace(day=1)
    start = datetime.fromisoformat(manifest["start"]).replace(tzinfo=timezone.utc)
    end = start + timedelta(days=manifest["days"])
    conn = await asyncpg.connect(os.environ["DATABASE_URL"])
    try:
        active = await conn.fetchval("SELECT revision FROM orange_meta.active_publication")
        if active and not active.startswith("synthetic-orange-") and not args.replace_real:
            raise SystemExit(f"a real Orange revision ({active}) is active; refusing to replace it without --replace-real")
        async with conn.transaction():
            old = await conn.fetch("SELECT revision FROM orange_meta.import_revision WHERE revision LIKE 'synthetic-orange-%' AND revision <> $1", revision)
            await conn.execute("DELETE FROM orange_meta.active_publication")
            if not args.keep_old:
                for row in old:
                    await conn.execute("DELETE FROM orange.site_performance WHERE revision=$1", row["revision"])
                    await conn.execute("DELETE FROM orange.site_commercial WHERE revision=$1", row["revision"])
                    await conn.execute("DELETE FROM orange.site_snapshot WHERE revision=$1", row["revision"])
                    await conn.execute("DELETE FROM orange.cell_performance WHERE revision=$1", row["revision"])
                    await conn.execute("DELETE FROM orange_meta.import_revision WHERE revision=$1", row["revision"])
            await conn.execute("DELETE FROM orange_meta.import_revision WHERE revision=$1", revision)
            counts = {"sites": len(sites), "cells": len(cells)}
            await conn.execute(
                """INSERT INTO orange_meta.import_revision (revision, source_period_start, source_period_end, source_file_count,
                       source_record_counts, source_checksums_sha256, validation_status, validation_summary)
                   VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, 'VALIDATING', $7::jsonb)""",
                revision, start, end, 0, json.dumps(counts), json.dumps({"inventory/cells.csv": digest}),
                json.dumps({"synthetic": True, "generator": manifest["generator"], "profile": manifest["profile"],
                            "seed": manifest["seed"], "omc_status": manifest["omc_status"],
                            "validation": {k: validation.get(k) for k in ("passed", "fail_count", "warn_count")}}))
            # Sites.
            layers = defaultdict(Counter)
            techs = defaultdict(set)
            for c in cells:
                if c["status"] == "active":
                    layers[c["site_id"]][c["layer"]] += 1
                    techs[c["site_id"]].add(c["tech"])
            await conn.copy_records_to_table("site", schema_name="orange", records=[(revision, s["site_id"], month, month) for s in sites],
                                             columns=["revision", "site_code", "first_seen_month", "last_seen_month"])
            snap = []
            for s in sites:
                t = techs[s["site_id"]]
                snap.append((revision, s["site_id"], month, STATUS.get(s["status"], s["status"]), s["governorate"], s["delegation"], None,
                             float(s["lat"]), float(s["lon"]),
                             json.dumps({"has_4g": bool(t & {"4G_FDD", "4G_TDD"}), "has_4g_tdd": "4G_TDD" in t, "has_5g": "5G" in t}),
                             json.dumps({f"nb_{k}": v for k, v in layers[s["site_id"]].items()}),
                             json.dumps({"sectors_4g": int(s["n_sectors"]), "urban_class": s["urban_class"], "omc_status": "engineering_defaults"}),
                             json.dumps({}), json.dumps({}),
                             json.dumps({"inventory_completeness_pct": 100, "synthetic": True})))
            await conn.copy_records_to_table(
                "site_snapshot", schema_name="orange", records=snap,
                columns=["revision", "site_code", "snapshot_month", "status", "governorate", "delegation", "sector", "latitude", "longitude",
                         "technology", "frequency_layers", "configuration", "transmission", "infrastructure", "quality"])
            nodes = {}
            for c in cells:
                nodes[("5G" if c["tech"] == "5G" else "4G", c["node_name"])] = c["site_id"]
            await conn.copy_records_to_table(
                "node_site_mapping", schema_name="orange",
                records=[(revision, tech, node, site, "VALIDATED", "synthetic_generator", json.dumps({"synthetic": True}))
                         for (tech, node), site in nodes.items()],
                columns=["revision", "technology", "node_name", "site_code", "mapping_status", "mapping_method", "evidence"])
            # Cells.
            cell_rows, keys = [], {}
            per_node = Counter()
            for row_no, c in enumerate(cells):
                if c["status"] != "active":
                    continue
                tech = "5G" if c["tech"] == "5G" else "4G"
                per_node[c["node_name"]] += 1
                cell_id = str(per_node[c["node_name"]])
                key = cell_key_for(revision, tech, c["node_name"], cell_id)
                keys[c["cell_name"]] = (key, tech)
                cell_rows.append((revision, key, tech, c["node_name"], c["cell_name"], cell_id, c["site_id"], "VALIDATED",
                                  "synthetic_generator", f"synthetic_{c['tech'].lower()}", f"synthetic:{c['tech']}", row_no, 1))
            await conn.copy_records_to_table(
                "cell", schema_name="orange", records=cell_rows,
                columns=["revision", "cell_key", "technology", "node_name", "cell_name", "cell_id", "site_code", "mapping_status",
                         "mapping_method", "source_family", "source_id", "first_source_row", "source_record_count"])
            # Sector configuration: band, sector, azimuth and the OMC snapshot (engineering defaults).
            def num(v):
                return float(v) if v not in (None, "") else None
            config_rows = []
            for c in cells:
                if c["cell_name"] not in keys:
                    continue
                o = omc.get(c["cell_name"], {})
                config_rows.append((revision, keys[c["cell_name"]][0], c["band"], c["layer"], c["duplex"] or None,
                                    int(c["sector"]) if c["sector"] else None,
                                    num(c["azimuth_deg"]) % 360.0 if c["azimuth_deg"] else None,
                                    num(o.get("bandwidth_mhz")), num(o.get("tilt_mech_deg")), num(o.get("tilt_elec_deg")),
                                    num(o.get("height_m")), num(o.get("max_power_dbm")), num(o.get("rs_power_dbm")),
                                    "synthetic_engineering_defaults"))
            await conn.copy_records_to_table(
                "cell_config", schema_name="orange", records=config_rows,
                columns=["revision", "cell_key", "band", "layer", "duplex", "sector", "azimuth_deg", "bandwidth_mhz",
                         "tilt_mech_deg", "tilt_elec_deg", "height_m", "max_power_dbm", "rs_power_dbm", "config_source"])
            # Busy-hour performance per cell and day.
            total = 0
            for tech_dir in ("4G_FDD", "4G_TDD", "5G"):
                prefix = "5g" if tech_dir == "5G" else "4g"
                batch = []
                for row_no, (cell_name, node, day, hour, values) in enumerate(busy_hour_rows(data, tech_dir)):
                    if cell_name not in keys:
                        continue
                    key, tech = keys[cell_name]
                    metrics = {f"{prefix}_{suffix}": {"value": round(float(v), 4), "source_header": f"synthetic:{suffix}"}
                               for suffix, v in values.items() if v is not None and np.isfinite(v)}
                    if tech == "5G" and f"{prefix}_average_rrc_users" in metrics:
                        metrics["5g_average_nsa_dc_users"] = metrics[f"{prefix}_average_rrc_users"]
                    observed = datetime(day.year, day.month, day.day, tzinfo=timezone.utc)
                    batch.append((revision, key, tech, observed, f"synthetic:{tech_dir}", row_no, json.dumps(metrics),
                                  json.dumps({"grain": "busy_hour", "busy_hour": hour, "traffic": "daily_total", "synthetic": True})))
                    if len(batch) >= 20000:
                        await copy_perf(conn, batch)
                        total += len(batch)
                        batch = []
                if batch:
                    await copy_perf(conn, batch)
                    total += len(batch)
                print(f"{tech_dir}: performance rows so far {total}", flush=True)
            counts["cell_days"] = total
            await conn.execute(
                "UPDATE orange_meta.import_revision SET validation_status='PASSED', activated_at=now(), source_record_counts=$2::jsonb WHERE revision=$1",
                revision, json.dumps(counts))
            await conn.execute(
                """INSERT INTO orange_meta.active_publication (singleton, revision, activated_at) VALUES (true, $1, now())
                   ON CONFLICT (singleton) DO UPDATE SET revision=EXCLUDED.revision, activated_at=now()""", revision)
        # Refresh planner statistics after the bulk load; stale ones give the API
        # plans sized for an empty table, which time out at countrywide scale.
        for table in ("site", "site_snapshot", "node_site_mapping", "cell", "cell_config", "cell_performance"):
            await conn.execute(f"ANALYZE orange.{table}")
        print(json.dumps({"revision": revision, **counts}))
    finally:
        await conn.close()


async def copy_perf(conn, batch):
    await conn.copy_records_to_table(
        "cell_performance", schema_name="orange", records=batch,
        columns=["revision", "cell_key", "technology", "observed_at", "source_id", "source_row_number", "metrics", "quality"])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", type=Path, required=True)
    ap.add_argument("--keep-old", action="store_true")
    ap.add_argument("--allow-failed", action="store_true")
    ap.add_argument("--replace-real", action="store_true", help="deactivate an active real Orange revision (kept in the database)")
    asyncio.run(ingest(ap.parse_args()))


if __name__ == "__main__":
    main()
