"""Which column of a file holds what, from the words of its header.

The words are the general ones of radio networks (3GPP, vendors, French and
English). An operator's own headers are not listed here: when two columns fit, the
page asks, and the answer is kept on this computer only (``memory.json``).
"""

# ruff: noqa: E501 - one field per line reads better

from __future__ import annotations

import html
import re
import unicodedata
from collections.abc import Mapping, Sequence
from dataclasses import dataclass


def words(header: str) -> str:
    """``"DL PRB Load(%)"`` -> ``" dl prb load "``; accents, case and signs do not count."""
    text = unicodedata.normalize("NFKD", html.unescape(str(header)))
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = re.sub(r"(?i)([eg])nodeb", lambda m: f"{m.group(1).lower()}nodeb", text)
    text = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", text)
    text = re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()
    return f" {text} "


@dataclass(frozen=True)
class Field:
    name: str
    needs: tuple[str, ...]
    """Patterns that must all be found in the words of the header."""
    avoid: str = r"(?!)"
    prefer: str = r"(?!)"
    required: bool = False


_UP = r" (ul|uplink|up|pusch|pucch) "

KPI_FIELDS = (
    Field(
        "time",
        (r" (time|date|datetime|timestamp|heure|jour|day|period|periode) ",),
        r" (end|fin|delay|ms) ",
        r" (time|datetime|timestamp) ",
        True,
    ),
    Field(
        "cell",
        (r" (cell|cellule|cellname|secteur|emetteur|transmitter) ",),
        r" (fdd|tdd|state|local|congested|rate|traffic|load|users?|change|indication|radius) ",
        r" (name|nom) ",
        True,
    ),
    Field(
        "prb",
        (
            r" (prb|physical resource blocks?|resource blocks?|rb) ",
            r" (load|usage|used|utili[sz]ation|charge|rate|ratio|util|occupancy|taux) |^ prb $",
        ),
        _UP + r"| (avail|available|number|nb|nbr|rbler|bler) ",
        r" (dl|downlink) ",
        True,
    ),
    Field(
        "throughput",
        (r" (thrput|throughput|debit|thp|tput) ",),
        _UP + r"| (ca|cell|scell|pcell|qci\d*|max|volume|ho) ",
        r" (user|ue|utilisateur) ",
        True,
    ),
    Field(
        "users",
        (r" (active|actifs?|act) ", r" (users?|ues?|utilisateurs?) |activeuser"),
        _UP + r"| (ca|max|tti|scheduled|proportion|rate|ratio|volume|throughput|thrput) ",
        r" (dl|avg|average|mean|moyen) ",
        True,
    ),
    Field(
        "traffic",
        (r" (traffic|trafic|volume|payload) ",),
        _UP + r"| (active|users?|activeuser|erlang|voice|voix|volte|channel|qci\d*) ",
        r" (dl|downlink|volume|gbytes|gb|go) ",
    ),
    Field(
        "cqi",
        (r" cqi ",),
        r" (rate|ratio|qci\d*|poor|bler|rbler|step|proportion) ",
        r" (average|avg|reported|mean|moyen) ",
    ),
    Field(
        "distance",
        (r" (ta|timing advance|distance) ",),
        r" (rate|ratio|att|succ) ",
        r" (p90|avg|average|m) ",
    ),
    Field(
        "s1_success",
        (r" s1 ", r" (success|succes|sr|succ) "),
        r" (att|attempts?|nb|number|fail) ",
        r" (rate|taux|sr) ",
    ),
    Field(
        "rrc_success",
        (r" rrc ", r" (success|succes|sr|succ) "),
        r" (att|attempts?|nb|number|fail|re) ",
        r" (rate|taux|sr) ",
    ),
    Field("integrity", (r" (integrity|integrite|completeness) ",)),
)

_NOT_CONFIG = r" (nb|number|nombre|state|etat|type|class|classe|group|pattern|vendor|contact|address|adresse|ip|port|mode|policy|barred|reserved|radius|coverage|scene|digital|beam|beamwidth) "

SITE_FIELDS = (
    Field(
        "cell",
        (r" (cell|cellname|cellule|emetteur|transmitter|secteur|sector) ",),
        _NOT_CONFIG
        + r"| (id|local|power|azimuth|azimut|tilt|fdd|tdd|admin|active|band|power|eqm) ",
        r" (name|nom|emetteur|transmitter) ",
    ),
    Field(
        "site",
        (r" (site|codes?|enodeb|gnodeb|node|nodeb) ",),
        _NOT_CONFIG + r"| (cell|ne|tac|lac|area|location|function|postal|country|mobile) ",
        r" (site|codes?) ",
    ),
    Field(
        "site_name",
        (r" (site|station) ", r" (name|nom|label) "),
        _NOT_CONFIG + r"| (cell|code|id|location) ",
    ),
    Field(
        "longitude",
        (r" (longitude|long|lon|lng|x) ",),
        r" (y|tx|rx|xy) ",
        r" (longitude|cell|sector|secteur) ",
    ),
    Field(
        "latitude", (r" (latitude|lat|y) ",), r" (x|tx|rx|xy) ", r" (latitude|cell|sector|secteur) "
    ),
    Field(
        "azimuth",
        (r" (azimuth|azimut|bearing|orientation|az) ",),
        r" (digital|mechanical|vertical|beam) ",
    ),
    Field("technology", (r" (technology|technologies|technologie|rat|techno|tech) ",)),
    Field(
        "band",
        (r" (band|bande|freqband|frequency|frequence|layer|couche) ",),
        r" (width|bandwidth|ul|uplink|indicator|largeur|ssb) ",
        r" (band|bande) ",
    ),
    Field(
        "channel",
        (r" (earfcn|arfcn|nrarfcn|dlearfcn|dlnarfcn|dl narfcn|narfcn) ",),
        r" (ul|uplink|ssb|ulearfcn|ulnarfcn) ",
        r" (dl|downlink|dlearfcn|dlnarfcn) ",
    ),
    Field(
        "bandwidth",
        (r" (bandwidth|bande passante|bw|largeur|band width|dlbandwidth) ",),
        _UP + r"| (part|sub) ",
        r" (dl|downlink) ",
    ),
    Field(
        "electrical_tilt",
        (
            r" (tilt|downtilt|etilt|ret|inclinaison) ",
            r" (electrical|electric|electrique|elec|etilt|ret|e) ",
        ),
        r" (digital|max|min|mechanical) ",
    ),
    Field(
        "mechanical_tilt",
        (r" (tilt|downtilt|mtilt|inclinaison) ", r" (mechanical|mecanique|mech|meca|mtilt|m) "),
        r" (digital|max|min|electrical) ",
    ),
    Field(
        "tilt",
        (r" (tilt|downtilt|inclinaison) ",),
        r" (digital|electrical|electric|electrique|elec|mechanical|mecanique|mech|meca|max|min|e|m) ",
        r" (total|deg) ",
    ),
    Field(
        "height",
        (r" (height|hauteur|hba|agl) ",),
        r" (building|batiment|gc|pylone|tower|pylon) ",
        r" (antenna|antenne) ",
    ),
    Field(
        "max_power",
        (r" (power|puissance|pmax) ", r" (max|maximum|maximale|pmax) "),
        _UP + r"| (rs|reference|ssb) ",
    ),
    Field(
        "power",
        (r" (power|puissance) ",),
        _UP + r"| (max|maximum|maximale|rs|reference|ssb|control|ctrl) ",
        r" (tx|transmit|dbm) ",
    ),
    Field("active", (r"^ (active|actif|on air) $",)),
    Field("governorate", (r" (gouvernorat|governorate) ",)),
    Field("delegation", (r" delegation ",)),
)


@dataclass(frozen=True)
class Match:
    column: int
    header: str
    score: float


def candidates(field: Field, headers: Sequence[str], remembered: Sequence[str] = ()) -> list[Match]:
    """Columns that fit a field, best first. An answer given before always wins."""
    found = []
    known = {words(h) for h in remembered}
    for i, header in enumerate(headers):
        text = words(header)
        if not text.strip():
            continue
        if text in known:
            found.append(Match(i, header, 100.0))
        elif text.strip().replace(" ", "_") == field.name:
            found.append(Match(i, header, 50.0))
        elif all(re.search(p, text) for p in field.needs) and not re.search(field.avoid, text):
            extra = len(text.split())
            preferred = len({m.group(0) for m in re.finditer(field.prefer, text)})
            found.append(Match(i, header, 10 + 2 * min(preferred, 1) - 0.1 * extra))
    return sorted(found, key=lambda m: (-m.score, m.column))


def match_all(
    fields: Sequence[Field], headers: Sequence[str], remembered: Mapping[str, Sequence[str]]
) -> dict[str, list[Match]]:
    return {f.name: candidates(f, headers, remembered.get(f.name, ())) for f in fields}


def find_header(sheet: Sequence[Sequence[str]], fields: Sequence[Field]) -> int | None:
    """Index of the row that names the most fields, or ``None`` below two."""
    best, best_count = None, 1
    for i, row in enumerate(sheet):
        texts = [str(v) for v in row]
        if sum(bool(t.strip()) for t in texts) < 2:
            continue
        count = sum(bool(candidates(f, texts)) for f in fields)
        if count > best_count:
            best, best_count = i, count
    return best


# --- Units -------------------------------------------------------------------


def throughput_unit(header: str) -> str | None:
    text = html.unescape(header).lower()
    if re.search(r"k(bit|b)(/?s|ps)|kbit|kbps", text):
        return "kbps"
    if re.search(r"m(bit|b)(/?s|ps)|mbit|mbps", text):
        return "Mbps"
    if re.search(r"g(bit|b)(/?s|ps)|gbps", text):
        return "Gbps"
    return None


def traffic_unit(header: str) -> str | None:
    text = html.unescape(header).lower()
    for unit, pattern in (
        ("GB", r"gbyte|giga|\bgb\b|\bgo\b|_gb\b"),
        ("MB", r"mbyte|\bmb\b|\bmo\b|_mb\b"),
        ("TB", r"tbyte|tera|\btb\b|\bto\b"),
        ("kB", r"kbyte|\bkb\b|\bko\b"),
    ):
        if re.search(pattern, text):
            return unit
    return None


UNITS = {
    "throughput": {"kbps": 1.0, "Mbps": 1000.0, "Gbps": 1_000_000.0},
    "traffic": {"GB": 1.0, "MB": 1 / 1024, "TB": 1024.0, "kB": 1 / 1024**2},
}


def technology(*texts: str) -> str | None:
    """4G, 5G, or ``"other"`` for 2G and 3G, from headers, sheet or file names."""
    for raw in texts:
        text = words(raw)
        if re.search(r" (5g|nr|gnodeb|gnb|endc|nsa) |gnodeb| (nr|gnb)\w*", text):
            return "5G"
        if re.search(r" (4g|lte|enodeb|enb|fdd|tdd) |enodeb| lte\w*", text):
            return "4G"
        if re.search(r" (2g|3g|gsm|umts|wcdma|gbsc|rnc|ucell) ", text):
            return "other"
    return None
