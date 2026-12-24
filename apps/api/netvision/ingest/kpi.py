"""One KPI export: recognise its columns, clean every row, keep what the map needs.

Every value arrives as text. The rules:

* blank, ``NIL``, ``/0``, ``N/A``… are missing values, never zero;
* a value that is not a number, or is outside what the KPI can be, becomes
  missing and is counted;
* a row without a readable time or a cell name is refused and counted;
* rows read = rows kept + rows refused, always.

The result is one typed Parquet file per export (``COLUMNS``), much smaller than
the export itself.
"""

from __future__ import annotations

import datetime as dt
from collections import Counter
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import duckdb

from .columns import (
    KPI_FIELDS,
    UNITS,
    Match,
    find_header,
    match_all,
    technology,
    throughput_unit,
    traffic_unit,
)
from .tables import HEADER_SCAN, Table, UnreadableFile, head, write_columns

MISSING = ("", "NIL", "/0", "NA", "N/A", "NAN", "NULL", "NONE", "-", "--", "#N/A", "#DIV/0!")
MEASURES = (
    "prb",
    "throughput",
    "users",
    "traffic",
    "cqi",
    "distance",
    "s1_success",
    "rrc_success",
    "integrity",
)
PERCENTS = ("prb", "s1_success", "rrc_success", "integrity")
LIMITS = {
    "prb": (0, 100),
    "throughput": (0, 20_000_000),  # kbps: 20 Gbps, the 5G peak rate of ITU-R M.2410
    "users": (0, 5_000),
    "traffic": (0, 10_000),  # GB in an hour
    "cqi": (0, 15),  # 3GPP TS 36.213
    "distance": (0, 100_000),  # m, the largest LTE cell
    "s1_success": (0, 100),
    "rrc_success": (0, 100),
    "integrity": (0, 100),
}
REQUIRED = ("time", "cell", "prb", "throughput", "users")
SAMPLE = 3_000
MARGIN = 1.0
"""Two columns closer than this in score are told apart by their values, or by the user."""
SAME_VALUES = 0.999


def connect(work: Path, memory: str = "2GB", threads: int = 4) -> duckdb.DuckDBPyConnection:
    con = duckdb.connect()
    con.execute(f"SET memory_limit='{memory}'; SET threads={threads}")
    con.execute(f"SET temp_directory='{(work / 'spill').as_posix()}'")
    con.execute("SET preserve_insertion_order=true")
    return con


def _sql(text: str) -> str:
    return "'" + text.replace("'", "''") + "'"


def cell_id(column: str) -> str:
    """Cell names are compared without spaces or case: exports differ on both."""
    return f"upper(regexp_replace({column}, '\\s', '', 'g'))"


def _number(column: str, comma: bool) -> str:
    """SQL for a number written as text; NULL when it is not one."""
    text = f"regexp_replace(trim({column}), '[%\\s\\x{{00A0}}\\x{{202F}}]', '', 'g')"
    if comma:
        text = f"replace(replace({text}, '.', ''), ',', '.')"
    else:
        # 12,345.6 is twelve thousand; 12,3 stays unreadable rather than wrong.
        text = (
            f"CASE WHEN regexp_full_match({text}, '[+-]?\\d{{1,3}}(,\\d{{3}})+(\\.\\d+)?') "
            f"THEN replace({text}, ',', '') ELSE {text} END"
        )
    value = f"try_cast({text} AS DOUBLE)"
    return f"CASE WHEN isfinite({value}) THEN {value} END"


# --- Choosing the columns ----------------------------------------------------


def propose(
    table: Table, sample: list[list[str]], start: int, matches: Mapping[str, list[Match]]
) -> tuple[dict[str, dict[str, Any]], list[dict[str, Any]]]:
    """Columns to use, and the questions left for the user."""
    chosen: dict[str, dict[str, Any]] = {}
    questions: list[dict[str, Any]] = []
    body = sample[start : start + SAMPLE]

    def values(column: int) -> list[str]:
        return [row[column].strip() if column < len(row) else "" for row in body]

    for name, found in matches.items():
        if not found:
            continue
        rivals = [m for m in found if found[0].score - m.score < MARGIN]
        pick = rivals[0]
        reference = values(pick.column)
        same = [m for m in found[1:] if _same_kpi(reference, values(m.column))]
        read_unit = {"throughput": throughput_unit, "traffic": traffic_unit}.get(name)
        if read_unit and not read_unit(pick.header) and pick.score < 100:
            # The same figures elsewhere in the file, with their unit: nothing to ask.
            pick = next((m for m in same if read_unit(m.header)), pick)
        if name in REQUIRED:
            different = [m for m in rivals[1:] if m not in same]
            if different:
                questions.append(
                    {
                        "kind": "column",
                        "field": name,
                        "options": [
                            {
                                "column": m.column,
                                "header": m.header,
                                "sample": _example(values(m.column)),
                            }
                            for m in [pick, *different]
                        ],
                    }
                )
        chosen[name] = {"column": pick.column, "header": pick.header}
    return chosen, questions


def _same_kpi(a: list[str], b: list[str]) -> bool:
    """The same figures, possibly in another unit (kbps and Mbps)."""
    ratios: Counter[float] = Counter()
    for x, y in zip(a, b, strict=True):
        blank = x.upper() in MISSING, y.upper() in MISSING
        if all(blank) or x == y:
            ratios[0.0] += 1  # says nothing about the unit
            continue
        try:
            ratios[_step(float(x), float(y))] += 1
        except ValueError:
            ratios[-1.0] += 1
    neutral = ratios.pop(0.0, 0)
    if not ratios:
        return True
    factor, count = ratios.most_common(1)[0]
    return factor > 0 and (count + neutral) >= SAME_VALUES * (sum(ratios.values()) + neutral)


def _step(x: float, y: float) -> float:
    """Unit factor between two values: 1, 1000, 1024… or -1 when they are different figures."""
    if x == y:
        return 0.0
    for factor in (1.0, 1e3, 1e-3, 1024.0, 1 / 1024, 1e6, 1e-6, 100.0, 0.01):
        if abs(x * factor - y) <= 1e-4 * max(abs(y), 1e-2):
            return factor
    return -1.0


def _example(values: list[str]) -> str | None:
    return next((v for v in values if v.upper() not in MISSING), None)


# --- Reading a file ----------------------------------------------------------


def looks_like_kpi(headers: list[str]) -> bool:
    found = match_all(KPI_FIELDS, headers, {})
    return bool(found["time"] and found["cell"]) and any(
        found[n] for n in ("prb", "throughput", "users", "traffic")
    )


def clean(
    table: Table,
    out: Path,
    work: Path,
    answers: Mapping[str, Any],
    remembered: Mapping[str, list[str]],
    file_name: str,
    units: Mapping[str, Mapping[str, str]] | None = None,
) -> dict[str, Any]:
    """Clean one table into ``out``. Returns its report, with ``questions`` if it needs answers.

    ``answers``: ``{"columns": {field: index}, "units": {field: unit}, "date_order": "dmy"}``.
    """
    work.mkdir(parents=True, exist_ok=True)
    sample = head(table, HEADER_SCAN + SAMPLE)
    at = find_header(sample[:HEADER_SCAN], KPI_FIELDS)
    if at is None:
        raise UnreadableFile("no_header")
    headers = [str(h).strip() for h in sample[at]]
    matches = match_all(KPI_FIELDS, headers, remembered)
    chosen, questions = propose(table, sample, at + 1, matches)
    for name, column in (answers.get("columns") or {}).items():
        if column is None:
            chosen.pop(name, None)
        elif 0 <= int(column) < len(headers):
            chosen[name] = {"column": int(column), "header": headers[int(column)]}
        questions = [q for q in questions if q["field"] != name]
    for name in REQUIRED:
        if name not in chosen:
            questions.append(
                {
                    "kind": "column",
                    "field": name,
                    "options": [
                        {"column": i, "header": h, "sample": None}
                        for i, h in enumerate(headers)
                        if h
                    ],
                }
            )
    report: dict[str, Any] = {
        "kind": "kpi",
        "table": table.name,
        "columns": chosen,
        "headers": headers,
        "questions": questions,
    }
    if any(n not in chosen for n in REQUIRED):
        return report

    names = [n for n in chosen if n in ("time", "cell", *MEASURES)]
    raw = work / "columns.csv"
    total = write_columns(table, at + 1, [chosen[n]["column"] for n in names], raw)
    if not total:
        raise UnreadableFile("no_rows")
    con = connect(work)
    try:
        listing = ", ".join(f"{_sql(n)}: 'VARCHAR'" for n in names)
        con.execute(
            f"CREATE VIEW raw AS SELECT * FROM read_csv({_sql(raw.as_posix())}, header=false, "
            f"columns={{{listing}}}, delim=',', quote='\"', escape='\"', parallel=false, "
            "strict_mode=true, nullstr='')"
        )
        known = {
            f: by_header[chosen[f]["header"]]
            for f, by_header in (units or {}).items()
            if f in chosen and chosen[f]["header"] in by_header
        }
        answers = {**answers, "units": {**known, **(answers.get("units") or {})}}
        _type(con, chosen, names, answers, report, total)
        if not report["questions"]:
            _write(con, out, technology(" ".join(headers[:12]), table.name, file_name), report)
    finally:
        con.close()
        raw.unlink(missing_ok=True)
    return report


_DAY = r"(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})"
_CLOCK = r"(?:[ T]+(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?"


def _time_sql(order: str) -> str:
    """SQL timestamp of the ``time`` text; NULL when it cannot be read."""
    a, b = ("1", "2") if order == "dmy" else ("2", "1")
    local = f"^{_DAY}{_CLOCK}$"
    iso = rf"^(\d{{4}})[-/](\d{{1,2}})[-/](\d{{1,2}}){_CLOCK}(?:Z|[+-]\d{{2}}:?\d{{2}})?$"

    def g(pattern: str, n: str | int) -> str:
        return f"regexp_extract(t, {_sql(pattern)}, {n})"

    def stamp(pattern: str, year: int | str, month: int | str, day: int | str) -> str:
        return (
            f"try_strptime({g(pattern, year)} || '-' || {g(pattern, month)} || '-' || "
            f"{g(pattern, day)} || ' ' || coalesce(nullif({g(pattern, 4)}, ''), '0') || ':' || "
            f"coalesce(nullif({g(pattern, 5)}, ''), '0'), '%Y-%m-%d %H:%M')"
        )

    return f"""CASE
        WHEN regexp_matches(t, {_sql(local)}) THEN {stamp(local, 3, b, a)}
        WHEN regexp_matches(t, {_sql(iso)}) THEN {stamp(iso, 1, 2, 3)}
        WHEN regexp_full_match(t, '\\d{{5}}(\\.\\d+)?') THEN
            TIMESTAMP '1899-12-30' + to_minutes(CAST(round(try_cast(t AS DOUBLE) * 1440) AS BIGINT))
        END"""


def _date_order(con: duckdb.DuckDBPyConnection) -> tuple[str | None, bool]:
    """``dmy`` or ``mdy``, and whether the file proves it. ``None`` if it contradicts itself."""
    con.execute(
        "CREATE OR REPLACE TEMP TABLE dates AS SELECT DISTINCT "
        f"regexp_extract(trim(time), '^{_DAY}', 1)::INT AS a, "
        f"regexp_extract(trim(time), '^{_DAY}', 2)::INT AS b, "
        f"regexp_extract(trim(time), '^{_DAY}', 3)::INT AS y FROM raw "
        f"WHERE regexp_matches(trim(time), '^{_DAY}')"
    )
    count, first, second = con.execute("SELECT count(*), max(a), max(b) FROM dates").fetchone()
    if not count:
        return "dmy", True
    if first > 12 and second > 12:
        return None, True
    if first > 12 or second > 12:
        return ("dmy" if first > 12 else "mdy"), True
    # Both readings are possible. Exports cover days in a row, and never the future.
    dmy, mdy, dmy_last, mdy_last = con.execute(
        "SELECT date_diff('day', min(d), max(d)), date_diff('day', min(m), max(m)), max(d), max(m) "
        "FROM (SELECT make_date(y, b, a) AS d, make_date(y, a, b) AS m FROM dates)"
    ).fetchone()
    limit = dt.date.today() + dt.timedelta(days=1)
    if (dmy_last > limit) != (mdy_last > limit):
        return ("mdy" if dmy_last > limit else "dmy"), True
    if dmy != mdy and (count >= 3 or min(dmy, mdy) == count - 1):
        return ("dmy" if dmy < mdy else "mdy"), True
    return "dmy", False


def _type(
    con: duckdb.DuckDBPyConnection,
    chosen: dict[str, dict[str, Any]],
    names: list[str],
    answers: Mapping[str, Any],
    report: dict[str, Any],
    total: int,
) -> None:
    order, proven = _date_order(con)
    if answers.get("date_order") in ("dmy", "mdy"):
        order, proven = answers["date_order"], True
    if order is None:
        raise UnreadableFile("mixed_dates")
    if not proven:
        example = con.execute("SELECT trim(time) FROM raw LIMIT 1").fetchone()[0]
        report["questions"].append({"kind": "date_order", "field": "time", "sample": example})

    measures = [n for n in names if n in MEASURES]
    missing = ", ".join(_sql(m) for m in MISSING)
    style = con.execute(
        "SELECT "
        + ", ".join(
            f"count(*) FILTER (WHERE regexp_full_match(trim({n}), '[+-]?\\d+,\\d+%?')), "
            f"count(*) FILTER (WHERE contains({n}, '.'))"
            for n in measures
        )
        + " FROM raw"
    ).fetchone()
    parts = []
    for i, n in enumerate(measures):
        comma = style[2 * i] > 0 and style[2 * i + 1] == 0
        chosen[n]["decimal_comma"] = comma
        blank = f"({n} IS NULL OR upper(trim({n})) IN ({missing}))"
        parts.append(f"CASE WHEN {blank} THEN NULL ELSE {_number(n, comma)} END AS {n}")
        parts.append(f"{blank} AS {n}_blank")
        if n in PERCENTS:
            parts.append(f"contains({n}, '%') AS {n}_sign")
    con.execute(
        f"CREATE TEMP TABLE typed AS SELECT row_number() OVER () AS row, {_time_sql(order)} AS ts, "
        f"nullif({cell_id('cell')}, '') AS cell, trim(cell) AS name, t, {', '.join(parts)} "
        "FROM (SELECT *, trim(time) AS t FROM raw)"
    )

    # Units: from the header, then from the answers, else asked.
    stats = con.execute(
        "SELECT " + ", ".join(f"max({n}), median({n})" for n in measures) + " FROM typed"
    ).fetchone()
    top = {n: (stats[2 * i], stats[2 * i + 1]) for i, n in enumerate(measures)}
    factors = dict.fromkeys(measures, "1")
    for name, read in (("throughput", throughput_unit), ("traffic", traffic_unit)):
        if name not in measures:
            continue
        unit = (answers.get("units") or {}).get(name) or read(chosen[name]["header"])
        if unit not in UNITS[name]:
            guess = {"throughput": "kbps" if (top[name][1] or 0) >= 200 else "Mbps"}
            report["questions"].append(
                {
                    "kind": "unit",
                    "field": name,
                    "header": chosen[name]["header"],
                    "options": list(UNITS[name]),
                    "suggested": guess.get(name, "GB"),
                }
            )
            unit = guess.get(name, "GB")
        chosen[name]["unit"] = unit
        factors[name] = repr(UNITS[name][unit])
    for n in PERCENTS:
        if n in measures and top[n][0] is not None and top[n][0] <= 1.0:
            # 0.85 means 85 % when no value of the file is above 1 and none carries a % sign.
            factors[n] = f"(CASE WHEN {n}_sign THEN 1 ELSE 100 END)"
            chosen[n]["fraction"] = True

    scaled = ", ".join(f"{n} * {factors[n]} AS {n}, {n}_blank" for n in measures)
    con.execute(f"CREATE TEMP VIEW scaled AS SELECT row, ts, cell, name, t, {scaled} FROM typed")
    checks = ["count(*)", "count(*) FILTER (WHERE ts IS NULL)"]
    checks += ["count(*) FILTER (WHERE cell IS NULL AND ts IS NOT NULL)"]
    checks += [
        "count(*) FILTER (WHERE regexp_full_match(t, '\\d{1,2}[-/]\\d{4}|\\d{4}[-/]\\d{1,2}'))"
    ]
    for n in measures:
        low, high = LIMITS[n]
        checks += [
            f"count(*) FILTER (WHERE {n}_blank)",
            f"count(*) FILTER (WHERE NOT {n}_blank AND {n} IS NULL)",
            f"count(*) FILTER (WHERE {n} < {low} OR {n} > {high})",
        ]
    found = con.execute(f"SELECT {', '.join(checks)} FROM scaled").fetchone()
    if found[0] != total:
        raise UnreadableFile("rows_lost")
    if found[3] > total / 2:
        raise UnreadableFile("monthly")
    if found[1] > total / 2:
        raise UnreadableFile("unreadable_time")
    report["rows"] = {
        "read": total,
        "bad_time": found[1],
        "no_cell": found[2],
        "kept": total - found[1] - found[2],
    }
    report["values"] = {
        n: {
            "missing": found[4 + 3 * i],
            "unreadable": found[5 + 3 * i],
            "impossible": found[6 + 3 * i],
        }
        for i, n in enumerate(measures)
    }
    report["date_order"] = order


COLUMNS = (
    "cell",
    "name",
    "ts",
    "prb",
    "throughput",
    "users",
    "traffic",
    "cqi",
    "distance",
    "s1_success",
    "rrc_success",
    "row",
)


def _write(
    con: duckdb.DuckDBPyConnection, out: Path, tech: str | None, report: dict[str, Any]
) -> None:
    have = set(report["values"])

    def value(n: str) -> str:
        if n not in have:
            return f"NULL::DOUBLE AS {n}"
        low, high = LIMITS[n]
        return f"CASE WHEN {n} BETWEEN {low} AND {high} THEN {n} END AS {n}"

    listing = ", ".join(value(n) for n in MEASURES if n != "integrity")
    if "integrity" in have:
        report["incomplete_rows"] = con.execute(
            "SELECT count(*) FROM scaled "
            "WHERE ts IS NOT NULL AND cell IS NOT NULL AND integrity < 100"
        ).fetchone()[0]
    con.execute(
        f"COPY (SELECT cell, name, ts, {listing}, row FROM scaled "
        f"WHERE ts IS NOT NULL AND cell IS NOT NULL ORDER BY ts, cell, row) "
        f"TO {_sql(out.as_posix())} (FORMAT PARQUET, COMPRESSION ZSTD)"
    )
    first, last, cells, days, hours, stamps, odd = con.execute(
        "SELECT min(ts), max(ts), count(DISTINCT cell), count(DISTINCT ts::DATE), "
        "count(DISTINCT hour(ts)), count(DISTINCT ts), "
        "count(DISTINCT ts) FILTER (WHERE minute(ts) <> 0) "
        f"FROM read_parquet({_sql(out.as_posix())})"
    ).fetchone()
    report.update(
        technology=tech,
        first=_iso(first),
        last=_iso(last),
        cells=cells,
        days=days,
        hours=stamps,
        # One time per day and always midnight: figures of whole days, not of hours.
        grain="day" if stamps == days and hours == 1 and first.hour == 0 and days > 1 else "hour",
        part_hours=bool(odd),
    )


def _iso(value: dt.datetime) -> str:
    return value.isoformat(timespec="minutes")
