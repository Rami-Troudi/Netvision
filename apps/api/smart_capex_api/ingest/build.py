"""Put the cleaned files together: one network, one busy hour per cell and day.

The rules, each with its count in the report:

* A cell is known by its name. The node it hangs on can change over time, so the
  node is not part of the key.
* Exports overlap. For a cell and an hour, the row of the most recent export is
  kept; the others are dropped, never added.
* The busy hour of a day is the hour with the most traffic, among the hours where
  load, throughput and active users were all measured.
* A day counts for a cell only when it was observed at the hours that matter: at
  least ``MIN_HOURS`` hours and ``MIN_PEAK`` of the network's ``PEAK`` busiest ones.
  Otherwise the day is unknown: a busy hour picked among quiet hours would
  hide a congestion.
* The last ``DAYS`` days are used, the period of the congestion rule.
* A KPI cell missing from the lists takes the position of its site.
* What no file gives (tilt, height…) takes a neutral value and is marked as assumed.
"""

from __future__ import annotations

import csv
import datetime as dt
import gzip
import json
import math
import re
from collections import Counter, defaultdict
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from statistics import median
from typing import Any

from .kpi import _sql, connect
from .sites import norm

DAYS = 28
PEAK = 4
MIN_PEAK = 3
MIN_HOURS = 12
FAR_M = 2_000.0

NEUTRAL_TILT = 4.0
"""Between the engine's limits: an unknown tilt never suggests a tilt change."""
NEUTRAL_HEIGHT = 30.0
NEUTRAL_POWER = {"4G": 46.0, "5G": 53.0}
NEUTRAL_WIDTH = {
    "L800": 10.0, "L700": 10.0, "L900": 5.0, "L1800": 20.0, "L2100": 15.0, "L2600": 20.0,
    "N3500": 100.0, "N2600": 60.0, "N1800": 20.0, "N2100": 20.0, "N700": 10.0,
}  # fmt: skip
UNKNOWN_BAND = "unknown"

PASS, WARN, FAIL = "pass", "warn", "fail"


class NotReady(ValueError):
    """The files cannot make a map yet. The message is a code for the page."""


# --- Cells and sites ---------------------------------------------------------


def _tail(name: str) -> tuple[str, int | None]:
    """``DEMO_01_C1_a2`` -> letter ``a``, sector 2 (the last part of a cell name)."""
    found = re.fullmatch(r"([A-Za-z]+)x?(\d{1,2})", re.split(r"[_\-/ ]+", name.strip())[-1])
    return (found.group(1).lower(), int(found.group(2))) if found else ("", None)


def _site_of(name: str, hint: str | None, known: Mapping[str, str]) -> str | None:
    """Site of a cell: the longest known site that starts its name, else the part that the
    cell and its node share."""
    parts = re.split(r"([_\-])", norm(name))
    for end in range(len(parts), 0, -2):
        if (key := "".join(parts[:end])) in known:
            return known[key]
    if hint:
        other = re.split(r"([_\-])", norm(hint))
        for end in range(len(other), 0, -2):
            if (key := "".join(other[:end])) in known:
                return known[key]
        shared = 0
        while shared < min(len(parts), len(other)) and parts[shared] == other[shared]:
            shared += 1
        shared -= shared % 2 == 0 and shared > 0
        return (
            "".join(parts[:shared])
            if shared >= 1 and any(c.isdigit() for c in "".join(parts[:shared]))
            else hint.strip()
        )
    return None


def merge_records(tables: Sequence[Mapping[str, Any]]) -> tuple[dict, dict, Counter]:
    """Sites and cells of every list; a later file completes and corrects the earlier ones."""
    sites: dict[str, dict[str, Any]] = {}
    cells: dict[str, dict[str, Any]] = {}
    counts: Counter[str] = Counter()
    for table in tables:
        target = sites if table["kind"] == "sites" else cells
        for key, record in table["records"].items():
            target[key] = {**target.get(key, {}), **record}
        for name, n in table["counts"].items():
            counts[f"{table['kind']}_{name}"] += n
    return sites, cells, counts


def network(
    tables: Sequence[Mapping[str, Any]],
    kpi_cells: Mapping[str, tuple[str, str | None]],
    band_answers: Mapping[str, str],
) -> dict[str, Any]:
    """Every 4G and 5G cell that can be drawn. ``kpi_cells``: key -> (name, technology)."""
    sites, cells, counts = merge_records(tables)
    known = {k: s["name"].strip() for k, s in sites.items()}
    out: dict[str, dict[str, Any]] = {}

    for key, record in cells.items():
        cell = dict(record)
        if cell.get("tech") not in ("4G", "5G") and key in kpi_cells:
            cell["tech"] = kpi_cells[key][1]
        if cell.get("tech") not in ("4G", "5G"):
            counts["no_technology"] += 1
            continue
        if cell.get("inactive") and key not in kpi_cells:
            counts["inactive"] += 1
            continue
        cell["site_id"] = _site_of(cell["name"], cell.get("site"), known) or "_".join(
            re.split(r"[_\-]", cell["name"].strip())[:2]
        )
        out[key] = cell
    if not known:
        # Without a list of sites, the sites are those of the cells.
        known = {norm(c["site_id"]): c["site_id"] for c in out.values()}
    for key, (name, tech) in kpi_cells.items():
        if key in out:
            continue
        site = _site_of(name, None, known)
        if site is None or tech not in ("4G", "5G"):
            counts["kpi_unplaced"] += 1
            continue
        out[key] = {"name": name, "tech": tech, "site_id": site, "from_site": True}

    # Site positions: the list of sites, else the middle of its cells.
    places: dict[str, tuple[float, float]] = {}
    grouped: dict[str, list[tuple[float, float]]] = defaultdict(list)
    for cell in out.values():
        if "lon" in cell:
            grouped[norm(cell["site_id"])].append((cell["lon"], cell["lat"]))
    for key, spots in grouped.items():
        places[key] = (median(p[0] for p in spots), median(p[1] for p in spots))
    for key, site in sites.items():
        if "lon" in site:
            places[key] = (site["lon"], site["lat"])

    letters: dict[tuple[str, str], Counter[str]] = defaultdict(Counter)
    azimuths: dict[tuple[str, int], list[float]] = defaultdict(list)
    for cell in out.values():
        letter, sector = _tail(cell["name"])
        cell["letter"], cell["sector"] = letter, sector if sector else None
        if letter and cell.get("band"):
            letters[(cell["tech"], letter)][cell["band"]] += 1
        if cell["sector"] and "azimuth" in cell:
            azimuths[(norm(cell["site_id"]), cell["sector"])].append(cell["azimuth"])

    drawn: dict[str, dict[str, Any]] = {}
    ask: Counter[tuple[str, str]] = Counter()
    for key, cell in out.items():
        site_key = norm(cell["site_id"])
        place = places.get(site_key)
        assumed: list[str] = []
        if "lon" not in cell:
            if place is None:
                counts["kpi_unplaced" if cell.get("from_site") else "cells_unplaced"] += 1
                continue
            cell["lon"], cell["lat"] = place
            assumed.append("position")
        elif place and _metres(place, (cell["lon"], cell["lat"])) > FAR_M:
            counts["far_from_site"] += 1
        if cell.get("from_site"):
            counts["placed_from_site"] += 1
        if "azimuth" not in cell:
            siblings = azimuths.get((site_key, cell["sector"] or 0))
            cell["azimuth"] = siblings[0] if siblings else 120.0 * ((cell["sector"] or 1) - 1) % 360
            assumed.append("azimuth")
        if not cell.get("band"):
            pair = (cell["tech"], cell["letter"])
            answer = band_answers.get(f"{pair[0]}:{pair[1]}")
            seen = letters.get(pair)
            best = seen.most_common(1)[0] if seen else None
            if answer:
                cell["band"] = answer
            elif best and best[1] >= 0.95 * sum(seen.values()):
                cell["band"] = best[0]  # the same letter means the same band elsewhere
            else:
                cell["band"] = UNKNOWN_BAND
                if pair[1]:
                    ask[pair] += 1
            assumed.append("band")
        for name, value in (
            ("tilt", NEUTRAL_TILT),
            ("height", NEUTRAL_HEIGHT),
            ("bandwidth", NEUTRAL_WIDTH.get(cell["band"], 20.0)),
        ):
            if name not in cell:
                cell[name] = value
                assumed.append(name)
        if "max_power" not in cell and "power" not in cell:
            cell["max_power"] = NEUTRAL_POWER[cell["tech"]]
            assumed.append("power")
        cell.setdefault("max_power", cell.get("power"))
        # Without the power in use there is no known headroom, so none is assumed.
        cell.setdefault("power", cell["max_power"])
        cell["max_power"] = max(cell["max_power"], cell["power"])
        cell["assumed"] = assumed
        drawn[key] = cell

    _sectors(drawn)
    for cell in drawn.values():
        for name in cell["assumed"]:
            counts[f"assumed_{name}"] += 1
    site_rows = {}
    for cell in drawn.values():
        key = norm(cell["site_id"])
        if key not in site_rows:
            info = sites.get(key, {})
            lon, lat = places.get(key, (cell["lon"], cell["lat"]))
            site_rows[key] = {
                "site_id": cell["site_id"],
                "site_name": info.get("site_name") or cell["site_id"],
                "governorate_name": info.get("governorate"),
                "delegation_name": info.get("delegation"),
                "lon": lon,
                "lat": lat,
            }
    return {
        "cells": drawn,
        "sites": site_rows,
        "counts": counts,
        "bands_to_confirm": [
            {"tech": t, "letter": letter, "cells": n} for (t, letter), n in ask.most_common()
        ],
    }


def _sectors(cells: dict[str, dict[str, Any]]) -> None:
    """Number the sectors that the name does not give, and tell two carriers of a band apart."""
    by_site: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for cell in cells.values():
        by_site[cell["site_id"]].append(cell)
    for group in by_site.values():
        if any(c["sector"] is None for c in group):
            order = sorted({round(c["azimuth"]) for c in group if c["sector"] is None})
            for c in group:
                if c["sector"] is None:
                    c["sector"] = order.index(round(c["azimuth"])) + 1
        carriers: dict[tuple[int, str], set[float]] = defaultdict(set)
        for c in group:
            if "channel" in c:
                carriers[(c["sector"], c["band"])].add(c["channel"])
        for c in group:
            channels = sorted(carriers.get((c["sector"], c["band"]), ()))
            if len(channels) > 1 and c.get("channel") in channels[1:]:
                c["band"] = f"{c['band']}-{channels.index(c['channel']) + 1}"


def _metres(a: tuple[float, float], b: tuple[float, float]) -> float:
    x = math.radians(b[0] - a[0]) * math.cos(math.radians((a[1] + b[1]) / 2))
    return 6_371_000 * math.hypot(x, math.radians(b[1] - a[1]))


# --- KPIs --------------------------------------------------------------------


def busy_hours(
    files: Sequence[Mapping[str, Any]],
    out: Path,
    work: Path,
    progress: Callable[[float], None] = lambda _: None,
    days: int = DAYS,
) -> dict[str, Any]:
    """One row per cell and day in ``out`` (Parquet). ``files``: ``path``, ``last``, ``order``,
    ``technology``, ``grain``."""
    work.mkdir(parents=True, exist_ok=True)
    con = connect(work)
    try:
        ranked = sorted(files, key=lambda f: (f["last"], f["order"]))
        union = " UNION ALL ".join(
            f"SELECT *, {i} AS file, {_sql(f['technology'] or '')} AS tech, "
            f"{str(f['grain'] == 'day').lower()} AS daily "
            f"FROM read_parquet({_sql(Path(f['path']).as_posix())})"
            for i, f in enumerate(ranked)
        )
        con.execute(f"CREATE VIEW hourly AS {union}")
        observed = [
            r[0]
            for r in con.execute("SELECT DISTINCT ts::DATE d FROM hourly ORDER BY d").fetchall()
        ]
        first_wanted = observed[-1] - dt.timedelta(days=days - 1)
        used = [d for d in observed if d >= first_wanted]
        since = f"TIMESTAMP '{first_wanted}'"
        con.execute(
            # Each cell counts by its own daily profile: an hour that only the large cells
            # have in the files must not look busier than it is.
            f"""CREATE TEMP TABLE peak AS
            WITH profile AS (
                SELECT tech, cell, hour(ts) AS hour, avg(coalesce(traffic, prb, 0)) AS level
                FROM hourly WHERE ts >= {since} AND NOT daily GROUP BY ALL),
            share AS (
                SELECT tech, hour,
                    level / nullif(avg(level) OVER (PARTITION BY tech, cell), 0) AS share
                FROM profile)
            SELECT tech, hour FROM share GROUP BY tech, hour
            QUALIFY row_number() OVER (
                PARTITION BY tech ORDER BY avg(share) DESC NULLS LAST, hour) <= {PEAK}"""
        )
        con.execute(
            "CREATE TEMP TABLE result (cell VARCHAR, day DATE, ts TIMESTAMP, tech VARCHAR, "
            "prb DOUBLE, throughput DOUBLE, users DOUBLE, traffic DOUBLE, cqi DOUBLE, "
            "distance DOUBLE, s1_success DOUBLE, rrc_success DOUBLE, state VARCHAR)"
        )
        totals = Counter()
        coverage = []
        for i, day in enumerate(used):
            scope = f"ts >= TIMESTAMP '{day}' AND ts < TIMESTAMP '{day + dt.timedelta(days=1)}'"
            # The most recent export wins; inside a file, the fullest row, then the last one.
            con.execute(
                f"""CREATE OR REPLACE TEMP TABLE one AS
                SELECT * EXCLUDE (n), hash(prb, throughput, users, traffic) AS h FROM (
                    SELECT *, row_number() OVER (
                        PARTITION BY cell, ts ORDER BY file DESC,
                        (prb IS NOT NULL)::INT + (throughput IS NOT NULL)::INT
                        + (users IS NOT NULL)::INT DESC, row DESC) AS n
                    FROM hourly WHERE {scope}) WHERE n = 1"""
            )
            read, kept, clash = con.execute(
                f"""SELECT (SELECT count(*) FROM hourly WHERE {scope}), (SELECT count(*) FROM one),
                (SELECT count(*) FROM (SELECT 1 FROM hourly WHERE {scope} GROUP BY cell, ts
                 HAVING count(DISTINCT hash(prb, throughput, users, traffic)) > 1))"""
            ).fetchone()
            con.execute(
                f"""INSERT INTO result
                WITH cells AS (
                    SELECT o.cell, any_value(o.tech) AS tech, bool_or(o.daily) AS daily,
                           count(DISTINCT hour(o.ts)) AS hours,
                           count(DISTINCT p.hour) AS peaks,
                           (SELECT count(*) FROM peak q WHERE q.tech = any_value(o.tech)) AS wanted
                    FROM one o LEFT JOIN peak p ON p.tech = o.tech AND p.hour = hour(o.ts)
                    GROUP BY o.cell),
                best AS (
                    SELECT * FROM one WHERE prb IS NOT NULL AND throughput IS NOT NULL
                        AND users IS NOT NULL
                    QUALIFY row_number() OVER (PARTITION BY cell
                        ORDER BY traffic DESC NULLS LAST, prb DESC, ts) = 1)
                SELECT c.cell, DATE '{day}', b.ts, c.tech, b.prb, b.throughput, b.users, b.traffic,
                    b.cqi, b.distance, b.s1_success, b.rrc_success,
                    CASE WHEN NOT c.daily AND (c.hours < {MIN_HOURS}
                              OR c.peaks < least({MIN_PEAK}, c.wanted)) THEN 'incomplete'
                         WHEN b.cell IS NULL THEN 'not_measured' ELSE 'ok' END
                FROM cells c LEFT JOIN best b USING (cell)"""
            )
            ok, seen = con.execute(
                "SELECT count(*) FILTER (WHERE state = 'ok'), count(*) FROM result WHERE day = ?",
                [day],
            ).fetchone()
            totals.update(
                hours_read=read,
                hours_kept=kept,
                hours_repeated=read - kept,
                hours_conflicting=clash,
            )
            coverage.append({"day": day.isoformat(), "cells": seen, "complete": ok})
            progress((i + 1) / len(used))
        for state, n in con.execute("SELECT state, count(*) FROM result GROUP BY 1").fetchall():
            totals[f"days_{state}"] = n
        con.execute(
            f"COPY (SELECT * EXCLUDE (state) FROM result WHERE state = 'ok' ORDER BY cell, day) "
            f"TO {_sql(out.as_posix())} (FORMAT PARQUET, COMPRESSION ZSTD)"
        )
        frozen = con.execute(
            "SELECT count(*) FROM (SELECT cell FROM result WHERE state = 'ok' GROUP BY cell "
            "HAVING count(*) >= 5 AND count(DISTINCT (prb, throughput, users)) = 1)"
        ).fetchone()[0]
        double = con.execute(
            "SELECT count(*) - count(DISTINCT (cell, day)) "
            f"FROM read_parquet({_sql(out.as_posix())})"
        ).fetchone()[0]
        cells = {
            c: (n, t or None)
            for c, n, t in con.execute(
                "SELECT cell, arg_max(name, ts), arg_max(tech, ts) FROM hourly "
                f"WHERE ts >= {since} GROUP BY cell"
            ).fetchall()
        }
        peaks: dict[str, list[int]] = defaultdict(list)
        for tech, hour in con.execute("SELECT tech, hour FROM peak ORDER BY ALL").fetchall():
            peaks[tech].append(hour)
    finally:
        con.close()
    present = set(used)
    span = (used[-1] - used[0]).days + 1
    return {
        "cells": cells,
        "totals": dict(totals),
        "coverage": coverage,
        "peak_hours": dict(peaks),
        "days_in_files": len(observed),
        "days_used": len(used),
        "first": used[0].isoformat(),
        "last": used[-1].isoformat(),
        "missing_days": [
            (used[0] + dt.timedelta(days=i)).isoformat()
            for i in range(span)
            if used[0] + dt.timedelta(days=i) not in present
        ],
        "frozen_cells": frozen,
        "double_rows": double,
        "daily_files": sum(f["grain"] == "day" for f in files),
    }


# --- Checks ------------------------------------------------------------------


def checks(
    reports: Sequence[Mapping[str, Any]], net: Mapping[str, Any], kpi: Mapping[str, Any]
) -> list[dict[str, Any]]:
    """What the user should know before trusting the map. ``fail`` stops the import."""
    n = net["counts"]
    total = kpi["totals"]
    out: list[dict[str, Any]] = []

    def add(
        code: str, count: int, of: int, warn: float, fail: float = math.inf, **more: Any
    ) -> None:
        share = count / of if of else 0.0
        status = FAIL if share > fail else WARN if share > warn else PASS
        out.append({"code": code, "status": status, "count": count, "of": of, **more})

    kpi_files = [r for r in reports if r["kind"] == "kpi"]
    read = sum(r["rows"]["read"] for r in kpi_files)
    kept = sum(r["rows"]["kept"] for r in kpi_files)
    refused = sum(r["rows"]["bad_time"] + r["rows"]["no_cell"] for r in kpi_files)
    add("rows_accounted", abs(read - kept - refused), read, 0, 0)
    add("rows_refused", refused, read, 0, 0.05)
    for name in ("prb", "throughput", "users"):
        bad = sum(
            r["values"][name]["unreadable"] + r["values"][name]["impossible"] for r in kpi_files
        )
        add("values_refused", bad, read, 0, 0.05, field=name)
    unplaced = n["kpi_unplaced"]
    add("cells_without_site", unplaced, len(kpi["cells"]), 0, 0.5)
    add("cells_placed_from_site", n["placed_from_site"], len(kpi["cells"]), 0)
    listed = n["cells_read"] + n["sites_read"] - n["cells_other_technology"]
    positions = sum(n[f"{k}_{i}"] for k in ("cells", "sites") for i in ("outside", "no_position"))
    add("positions_refused", positions, listed, 0, 0.5)
    add("positions_swapped", n["cells_swapped"] + n["sites_swapped"], listed, 0)
    add("far_from_site", n["far_from_site"], len(net["cells"]), 0)
    add("list_conflicts", n["cells_conflicts"] + n["sites_conflicts"], listed, 0)
    add("hours_repeated", total.get("hours_repeated", 0), total["hours_read"], 1)
    add("hours_conflicting", total.get("hours_conflicting", 0), total["hours_kept"], 0.01)
    seen = sum(total.get(f"days_{s}", 0) for s in ("ok", "incomplete", "not_measured"))
    add("days_incomplete", total.get("days_incomplete", 0), seen, 0.1)
    add("days_not_measured", total.get("days_not_measured", 0), seen, 0.1)
    add("missing_days", len(kpi["missing_days"]), kpi["days_used"] + len(kpi["missing_days"]), 0)
    add("short_period", max(0, 5 - kpi["days_used"]), 5, 0)
    add("frozen_cells", kpi["frozen_cells"], len(kpi["cells"]), 0)
    add("daily_files", kpi["daily_files"], len(kpi_files), 0)
    add("one_row_per_day", kpi["double_rows"], total.get("days_ok", 0), 0, 0)
    for name in ("band", "azimuth", "tilt", "height", "power", "bandwidth"):
        add("assumed", n[f"assumed_{name}"], len(net["cells"]), 0, field=name)
    return out


# --- Files for the loader ----------------------------------------------------


def write_dataset(
    target: Path, busy: Path, net: Mapping[str, Any], kpi: Mapping[str, Any], name: str, work: Path
) -> dict[str, Any]:
    """``cells.csv``, ``sites.csv``, ``cell_day.csv.gz`` and ``manifest.json``."""
    target.mkdir(parents=True, exist_ok=True)
    cells = net["cells"]
    labels: dict[str, str] = {}
    with (target / "cells.csv").open("w", newline="", encoding="utf-8") as fh:
        out = csv.writer(fh)
        out.writerow(
            "cell_key,site_id,sector,technology,band,azimuth_deg,tilt_deg,height_m,power_dbm,"
            "max_power_dbm,bandwidth_mhz,longitude,latitude,assumed".split(",")
        )
        for key, c in sorted(cells.items()):
            labels[key] = re.sub(r"\s+", "", c["name"])
            out.writerow(
                [labels[key], c["site_id"], c["sector"], c["tech"], c["band"], c["azimuth"],
                 c["tilt"],
                 c["height"], c["power"], c["max_power"], c["bandwidth"], c["lon"], c["lat"],
                 "|".join(c["assumed"])]
            )  # fmt: skip
    with (target / "sites.csv").open("w", newline="", encoding="utf-8") as fh:
        out = csv.writer(fh)
        out.writerow(
            "site_id,site_name,governorate_name,delegation_name,longitude,latitude".split(",")
        )
        for s in net["sites"].values():
            out.writerow(
                [
                    s["site_id"],
                    s["site_name"],
                    s["governorate_name"],
                    s["delegation_name"],
                    s["lon"],
                    s["lat"],
                ]
            )
    written = skipped = 0
    con = connect(work)
    try:
        cursor = con.execute(
            "SELECT cell, day, prb, throughput, users, traffic, cqi, distance, s1_success, "
            f"rrc_success FROM read_parquet({_sql(busy.as_posix())}) ORDER BY cell, day"
        )
        with gzip.open(
            target / "cell_day.csv.gz", "wt", newline="", encoding="utf-8", compresslevel=1
        ) as fh:
            out = csv.writer(fh)
            out.writerow(
                "cell_key,day,prb,throughput_kbps,users,traffic_gb,cqi,ta_p90_m,s1_success,"
                "rrc_success".split(",")
            )
            while batch := cursor.fetchmany(50_000):
                for cell, *rest in batch:
                    if cell in labels:
                        out.writerow([labels[cell], *("" if v is None else v for v in rest)])
                        written += 1
                    else:
                        skipped += 1
    finally:
        con.close()
    if not written:
        raise NotReady("no_measured_cell")
    manifest = {
        "dataset_revision": f"import-{dt.datetime.now(dt.UTC):%Y%m%d-%H%M%S}",
        "name": name,
        "is_synthetic": False,
        "start": kpi["first"],
        "end": kpi["last"],
        "cell_days": written,
        "cell_days_unplaced": skipped,
    }
    (target / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    return manifest
