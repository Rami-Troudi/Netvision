"""Build parsed INS population indicators from data/ins/rgph_delegation_population.csv.

The CSV holds the official INS census population per delegation (RGPH 2014 and
2024). NetVision draws the 264 delegations of the 2014 boundary set, so:

- a delegation that exists in both sets is imported as ``exact_code``;
- a delegation created after 2014 lies entirely inside one 2014 delegation (all
  of its imadas belong to it), so its population is added to that delegation
  and the row is imported as ``manual_verified_crosswalk``;
- a delegation carved out of several 2014 delegations cannot be split without
  imada figures, so the delegations it came from are imported as ``ambiguous``
  (no value) rather than with an undercounted one.

Output files follow the parsed format read by smart_capex_api.import_ins:

    python3 scripts/build_ins_population_indicators.py --out <dir>
    DATABASE_URL=... python -m smart_capex_api.import_ins --dir <dir>
"""

import argparse
import csv
import hashlib
import json
from collections import defaultdict
from pathlib import Path

SOURCE = Path(__file__).resolve().parent.parent / "data" / "ins" / "rgph_delegation_population.csv"
SOURCE_NAME = "INS — Recensement Général de la Population et de l’Habitat (RGPH 2014 et 2024)"


def load(path: Path) -> list[dict[str, str]]:
    with path.open(encoding="utf-8", newline="") as handle:
        return list(csv.DictReader(handle))


def aggregate(rows: list[dict[str, str]]) -> tuple[dict[str, dict], set[str]]:
    """Fold census rows onto 2014 delegation codes; return totals and ambiguous codes."""
    totals: dict[str, dict] = defaultdict(
        lambda: {"population_2014": 0, "population_2024": 0, "names": [], "folded": False}
    )
    ambiguous_sources: list[dict[str, str]] = []
    for row in rows:
        if row["map_match"] == "ambiguous":
            ambiguous_sources.append(row)
            continue
        entry = totals[row["map_code"]]
        entry["population_2014"] += int(row["population_2014"])
        entry["population_2024"] += int(row["population_2024"])
        entry["names"].append(row["name_fr"])
        entry["folded"] = entry["folded"] or row["map_match"] == "post_2014_split"
    # Without imada figures a multi-parent split cannot be apportioned: every
    # 2014 delegation of that governorate that could have contributed is left
    # without a value. The candidates are recorded in the CSV notes upstream;
    # here they are the delegations explicitly listed below.
    ambiguous_codes = {code for row in ambiguous_sources for code in AMBIGUOUS_PARENTS[row["ins_code"]]}
    return totals, ambiguous_codes


# Delegations created after 2014 from more than one 2014 delegation.
AMBIGUOUS_PARENTS = {
    # El Hichria: imadas taken from Sidi Bouzid Ouest and Sidi Bouzid Est.
    "4364": ("TN4351", "TN4352"),
}


def indicator_payload(
    indicator_id: str,
    label: str,
    unit: str,
    description: str,
    values: list[dict],
    source_bytes: bytes,
) -> dict:
    return {
        "indicator_id": indicator_id,
        "label": label,
        "theme": "demographics",
        "unit": unit,
        "admin_level": "delegation",
        "reference_year": 2024,
        "description": description,
        "source_file": "data/ins/rgph_delegation_population.csv",
        "source_url": "https://www.ins.tn",
        "raw_source_sha256": hashlib.sha256(source_bytes).hexdigest(),
        "values": values,
    }


def build(out_dir: Path) -> None:
    source_bytes = SOURCE.read_bytes()
    totals, ambiguous = aggregate(load(SOURCE))
    population, growth = [], []
    for code in sorted(set(totals) | ambiguous):
        if code in ambiguous:
            for target in (population, growth):
                target.append({"admin_code": code, "match_status": "ambiguous", "value": None, "source_name": SOURCE_NAME})
            continue
        entry = totals[code]
        status = "manual_verified_crosswalk" if entry["folded"] else "exact_code"
        name = " + ".join(entry["names"])
        population.append({"admin_code": code, "match_status": status, "value": entry["population_2024"], "source_name": name})
        change = (entry["population_2024"] - entry["population_2014"]) / entry["population_2014"] * 100
        growth.append({"admin_code": code, "match_status": status, "value": round(change, 2), "source_name": name})

    out_dir.mkdir(parents=True, exist_ok=True)
    payloads = {
        "ins_population_total.json": indicator_payload(
            "population_total",
            "Population totale",
            "habitants",
            "Population recensée par l’INS au RGPH 2024, par délégation (découpage 2014).",
            population,
            source_bytes,
        ),
        "ins_population_growth.json": indicator_payload(
            "population_growth_2014_2024",
            "Évolution de la population 2014–2024",
            "%",
            "Variation de la population entre les recensements INS 2014 et 2024, par délégation.",
            growth,
            source_bytes,
        ),
    }
    for name, payload in payloads.items():
        (out_dir / name).write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"{name}: {len(payload['values'])} delegations")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, required=True, help="Directory for parsed indicator files")
    build(parser.parse_args().out)


if __name__ == "__main__":
    main()
