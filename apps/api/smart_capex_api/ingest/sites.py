"""Site lists and antenna settings: one record per cell, one per site.

Several files can describe the same cell (a site list, then a settings export).
Each file gives partial records; ``build`` puts them together, the latest file first.
"""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Mapping
from typing import Any

from .columns import SITE_FIELDS, Match, find_header, match_all, technology, words
from .tables import HEADER_SCAN, Table, head, rows

# Tunisia, with its islands: the map covers no other country.
LON = (7.0, 12.0)
LAT = (30.0, 38.0)

_BANDS_4G = {
    1: "L2100", 3: "L1800", 7: "L2600", 8: "L900", 20: "L800", 28: "L700",
    38: "L2600T", 40: "L2300T", 41: "L2500T", 42: "L3500T", 43: "L3700T",
}  # fmt: skip
_BANDS_5G = {
    1: "N2100", 3: "N1800", 7: "N2600F", 8: "N900", 20: "N800", 28: "N700",
    38: "N2600", 40: "N2300", 41: "N2600", 77: "N3700", 78: "N3500",
}  # fmt: skip
# Downlink channel numbers: 3GPP TS 36.101 table 5.7.3-1, TS 38.104 table 5.4.2.3-1.
_EARFCN = (
    (0, 599, 1), (1200, 1949, 3), (2750, 3449, 7), (3450, 3799, 8), (6150, 6449, 20),
    (9210, 9659, 28), (37750, 38249, 38), (38650, 39649, 40), (39650, 41589, 41),
    (41590, 43589, 42), (43590, 45589, 43),
)  # fmt: skip
_NR_ARFCN = (
    (151600, 160600, 28), (158200, 164200, 20), (185000, 192000, 8), (361000, 376000, 3),
    (422000, 434000, 1), (460000, 480000, 40), (499200, 537999, 41), (620000, 653333, 78),
    (653334, 680000, 77),
)  # fmt: skip
_MHZ_4G = {700: 28, 800: 20, 900: 8, 1800: 3, 2100: 1, 2300: 40, 2600: 7, 3500: 42}
_MHZ_5G = {700: 28, 800: 20, 900: 8, 1800: 3, 2100: 1, 2600: 41, 3500: 78, 3700: 77}
BANDS = tuple(sorted({*_BANDS_4G.values(), *_BANDS_5G.values()}))
WIDTHS = {1.4, 3.0, 5.0, 10.0, 15.0, 20.0, 25.0, 30.0, 40.0, 50.0, 60.0, 70.0, 80.0, 90.0, 100.0}


def number(text: str | None) -> float | None:
    raw = re.sub(r"[\s\u00a0\u202f°]", "", text or "")
    if re.fullmatch(r"[+-]?\d+,\d+", raw):
        raw = raw.replace(",", ".")
    try:
        value = float(raw)
    except ValueError:
        return None
    return value if abs(value) < 1e15 else None


def band_name(text: str | None, tech: str | None, channel: float | None = None) -> str | None:
    """``"20"``, ``"B20"``, ``"L800"``, ``"LTE 800"`` or channel 6300 -> ``"L800"``."""
    table = _BANDS_5G if tech == "5G" else _BANDS_4G
    if channel is not None:
        for low, high, band in _NR_ARFCN if tech == "5G" else _EARFCN:
            if low <= channel <= high:
                return table.get(band)
    raw = (text or "").strip().upper()
    if raw in BANDS:
        return raw
    found = re.fullmatch(r"(?:BAND|B|N|FDD|TDD)?[\s_-]*(\d{1,2})", raw)
    if found:
        return table.get(int(found.group(1)))
    found = re.search(r"(?<!\d)(\d{3,4})(?!\d)", raw)
    if found:
        mhz = _MHZ_5G if tech == "5G" else _MHZ_4G
        return table.get(mhz.get(int(found.group(1)), -1))
    return None


def position(x: float | None, y: float | None) -> tuple[tuple[float, float] | None, str | None]:
    """(longitude, latitude) inside the country, and what was wrong or repaired."""
    if x is None or y is None:
        return None, "no_position"
    if LON[0] <= x <= LON[1] and LAT[0] <= y <= LAT[1]:
        return (x, y), None
    if LON[0] <= y <= LON[1] and LAT[0] <= x <= LAT[1]:
        return (y, x), "swapped"
    return None, "outside"


def norm(name: str) -> str:
    return re.sub(r"\s", "", name).upper()


def looks_like_sites(headers: list[str]) -> bool:
    found = match_all(SITE_FIELDS, headers, {})
    located = bool(found["longitude"] and found["latitude"])
    return bool(found["cell"] or found["site"]) and (
        located
        or (
            bool(found["cell"])
            and bool(found["azimuth"] or found["tilt"] or found["electrical_tilt"])
        )
    )


def read_table(
    table: Table, file_name: str, remembered: Mapping[str, list[str]]
) -> dict[str, Any] | None:
    """Records of one sheet, or ``None`` when it holds no site and no cell."""
    top = head(table, HEADER_SCAN)
    at = find_header(top, SITE_FIELDS)
    if at is None:
        return None
    headers = [str(h).strip() for h in top[at]]
    if not looks_like_sites(headers):
        return None
    matches: dict[str, list[Match]] = match_all(SITE_FIELDS, headers, remembered)
    column = {name: found[0].column for name, found in matches.items() if found}
    counts: Counter[str] = Counter()
    records: dict[str, dict[str, Any]] = {}
    is_cells = "cell" in column
    # The sheet, then its headers, then the file name tell the technology.
    sheet_tech = technology(table.name.rsplit(" / ", 1)[-1], " ".join(headers[:8]), file_name)

    for i, row in enumerate(rows(table)):
        if i <= at or not any(v.strip() for v in row):
            continue

        def text(name: str, row: list[str] = row) -> str:
            c = column.get(name)
            return row[c].strip() if c is not None and c < len(row) else ""

        counts["read"] += 1
        name = text("cell") if is_cells else text("site")
        if not name:
            counts["no_name"] += 1
            continue
        record: dict[str, Any] = {"name": name}
        if "longitude" in column and "latitude" in column:
            place, issue = position(number(text("longitude")), number(text("latitude")))
            if issue:
                counts[issue] += 1
            if place:
                record["lon"], record["lat"] = place
        for key in ("site_name", "governorate", "delegation"):
            if text(key):
                record[key] = text(key)
        if is_cells:
            _cell(record, text, sheet_tech, counts)
            if record["tech"] == "other":
                counts["other_technology"] += 1
                continue
        key = norm(name)
        known = records.get(key)
        if known is not None:
            counts["duplicates"] += 1
            if {k: v for k, v in known.items() if k != "name"} != {
                k: v for k, v in record.items() if k != "name"
            }:
                counts["conflicts"] += 1
            record = {**known, **record}
        records[key] = record
    return {
        "kind": "cells" if is_cells else "sites",
        "table": table.name,
        "technology": sheet_tech if is_cells else None,
        "columns": {n: headers[c] for n, c in column.items()},
        "counts": dict(counts),
        "records": records,
    }


def _cell(record: dict[str, Any], text: Any, sheet_tech: str | None, counts: Counter[str]) -> None:
    tech = technology(text("technology")) or sheet_tech
    record["tech"] = tech
    if text("site"):
        record["site"] = text("site")
    azimuth = number(text("azimuth"))
    if azimuth is not None and 0 <= azimuth <= 360:
        record["azimuth"] = azimuth % 360
    elif text("azimuth"):
        counts["bad_azimuth"] += 1
    channel = number(text("channel"))
    if channel is not None:
        record["channel"] = channel
    band = band_name(text("band"), tech, channel)
    if band:
        record["band"] = band
    tilt = number(text("tilt"))
    electrical, mechanical = number(text("electrical_tilt")), number(text("mechanical_tilt"))
    if electrical is not None:
        tilt = electrical + (mechanical or 0.0)
    if tilt is not None and -10 <= tilt <= 30:
        record["tilt"] = tilt
    height = number(text("height"))
    if (
        height is not None and 2 <= height <= 200
    ):  # 0 is an empty field, not an antenna on the ground
        record["height"] = height
    for key in ("power", "max_power"):
        value = number(text(key))
        if value is not None and 100 <= value <= 700:
            value /= 10  # vendors write 46 dBm as 460
        if value is not None and 10 <= value <= 70:
            record[key] = value
    width = re.fullmatch(r"([\d.,]+)\s*(m|mhz)?", text("bandwidth").lower())
    if width:
        value = number(width.group(1))
        # A bare "2" is a vendor code, not a width.
        if value in WIDTHS and (width.group(2) or value >= 5):
            record["bandwidth"] = value
    active = words(text("active")).strip()
    if active in ("no", "non", "false", "inactive", "0", "off"):
        record["inactive"] = True
