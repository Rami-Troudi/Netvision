#!/usr/bin/env python3
"""Audit Stage 7 publication by metric, administrative grain and derivation."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
from collections import defaultdict
from collections.abc import Iterable
from datetime import datetime, timezone
from itertools import combinations
from pathlib import Path

import asyncpg


def rank(values: list[float]) -> list[float]:
    ordered = sorted((value, index) for index, value in enumerate(values))
    result = [0.0] * len(values)
    cursor = 0
    while cursor < len(ordered):
        end = cursor + 1
        while end < len(ordered) and ordered[end][0] == ordered[cursor][0]:
            end += 1
        average = (cursor + 1 + end) / 2.0
        for _, index in ordered[cursor:end]:
            result[index] = average
        cursor = end
    return result


def spearman(left: list[float], right: list[float]) -> float | None:
    if len(left) != len(right) or len(left) < 3:
        return None
    left_ranks, right_ranks = rank(left), rank(right)
    left_mean, right_mean = sum(left_ranks) / len(left), sum(right_ranks) / len(right)
    numerator = sum((a - left_mean) * (b - right_mean) for a, b in zip(left_ranks, right_ranks))
    denominator_left = sum((a - left_mean) ** 2 for a in left_ranks)
    denominator_right = sum((b - right_mean) ** 2 for b in right_ranks)
    if denominator_left <= 0 or denominator_right <= 0:
        return None
    return numerator / (denominator_left * denominator_right) ** 0.5


def build_spearman_audit(rows: Iterable[dict[str, object]], minimum_pairs: int = 5) -> dict[str, object]:
    grouped: dict[str, dict[str, dict[str, float]]] = defaultdict(lambda: defaultdict(dict))
    for row in rows:
        if row.get("value") is not None:
            grouped[str(row["admin_level"])][str(row["metric_id"])][str(row["admin_code"])] = float(row["value"])
    matrix: dict[str, dict[str, float]] = {}
    high_pairs: list[dict[str, object]] = []
    for level, metrics in grouped.items():
        matrix[level] = {}
        for left_id, right_id in combinations(sorted(metrics), 2):
            common = sorted(set(metrics[left_id]) & set(metrics[right_id]))
            if len(common) < minimum_pairs:
                continue
            rho = spearman([metrics[left_id][code] for code in common], [metrics[right_id][code] for code in common])
            if rho is None:
                continue
            key = f"{left_id}::{right_id}"
            matrix[level][key] = round(rho, 6)
            if abs(rho) >= 0.85:
                high_pairs.append({"admin_level": level, "metric_a": left_id, "metric_b": right_id, "rho": round(rho, 6), "paired_units": len(common)})
    redundancy_groups: list[dict[str, object]] = []
    for level in sorted({str(pair["admin_level"]) for pair in high_pairs}):
        level_pairs = [pair for pair in high_pairs if pair["admin_level"] == level]
        graph: dict[str, set[str]] = defaultdict(set)
        for pair in level_pairs:
            left_id, right_id = str(pair["metric_a"]), str(pair["metric_b"])
            graph[left_id].add(right_id)
            graph[right_id].add(left_id)
        remaining = set(graph)
        while remaining:
            root = min(remaining)
            component: set[str] = set()
            frontier = [root]
            while frontier:
                metric_id = frontier.pop()
                if metric_id in component:
                    continue
                component.add(metric_id)
                frontier.extend(graph[metric_id] - component)
            remaining -= component
            component_pairs = [
                pair for pair in level_pairs
                if str(pair["metric_a"]) in component and str(pair["metric_b"]) in component
            ]
            redundancy_groups.append({
                "admin_level": level,
                "metric_ids": sorted(component),
                "pair_count": len(component_pairs),
                "max_abs_rho": max((abs(float(pair["rho"])) for pair in component_pairs), default=None),
            })
    return {
        "matrix": matrix,
        "high_redundancy_pairs": high_pairs,
        "redundancy_groups": redundancy_groups,
        "threshold_abs_spearman": 0.85,
        "minimum_pairs": minimum_pairs,
    }


async def audit(db_url: str) -> dict[str, object]:
    conn = await asyncpg.connect(db_url)
    try:
        expected_rows = await conn.fetch("SELECT admin_level, COUNT(*) AS expected_units FROM stage2.admin_unit GROUP BY admin_level")
        expected = {row["admin_level"]: int(row["expected_units"]) for row in expected_rows}
        groups = await conn.fetch("""
            SELECT metric_id, admin_level, derivation_version,
                   COUNT(*) AS published_rows, COUNT(value) AS available_rows,
                   COUNT(*) FILTER (WHERE value_status = 'available') AS available_status_rows,
                   COUNT(*) FILTER (WHERE value_status = 'partial') AS partial_status_rows,
                   COUNT(*) FILTER (WHERE value_status = 'unavailable') AS unavailable_status_rows,
                   COUNT(*) - COUNT(value) AS null_rows, MIN(value) AS min_val,
                   MAX(value) AS max_val, AVG(value) AS avg_val,
                   MIN(coverage_ratio) AS min_coverage,
                   MAX(coverage_ratio) AS max_coverage,
                   AVG(coverage_ratio) AS avg_coverage
            FROM stage4.stage7_metric_public
            GROUP BY metric_id, admin_level, derivation_version
            ORDER BY metric_id, admin_level, derivation_version
        """)
        duplicates = await conn.fetch("""
            SELECT metric_id, admin_level, admin_code, derivation_version, COUNT(*) AS n
            FROM stage4.stage7_metric_public
            GROUP BY metric_id, admin_level, admin_code, derivation_version HAVING COUNT(*) > 1
        """)
        zero_rows = await conn.fetch("""
            SELECT metric_id, admin_level, derivation_version, COUNT(*) AS zero_rows
            FROM stage4.stage7_metric_public WHERE value = 0
            GROUP BY metric_id, admin_level, derivation_version
        """)
        correlation_rows = await conn.fetch("SELECT metric_id, admin_level, admin_code, value FROM stage4.stage7_metric_public")
        zero_by_group = {(row["metric_id"], row["admin_level"], row["derivation_version"]): int(row["zero_rows"]) for row in zero_rows}
        metrics = []
        for row in groups:
            key = (row["metric_id"], row["admin_level"], row["derivation_version"])
            expected_units = expected.get(row["admin_level"], 0)
            published = int(row["published_rows"])
            metrics.append({
                "metric_id": row["metric_id"], "admin_level": row["admin_level"], "derivation_version": row["derivation_version"],
                "published_rows": published, "available_rows": int(row["available_rows"]), "null_rows": int(row["null_rows"]),
                "available_status_rows": int(row["available_status_rows"]),
                "partial_status_rows": int(row["partial_status_rows"]),
                "unavailable_status_rows": int(row["unavailable_status_rows"]),
                "expected_units": expected_units, "coverage_pct": round(100 * published / expected_units, 2) if expected_units else None,
                "over_expected": published > expected_units, "zero_rows": zero_by_group.get(key, 0),
                "min": float(row["min_val"]) if row["min_val"] is not None else None,
                "max": float(row["max_val"]) if row["max_val"] is not None else None,
                "avg": round(float(row["avg_val"]), 4) if row["avg_val"] is not None else None,
                "min_coverage_ratio": round(float(row["min_coverage"]), 4) if row["min_coverage"] is not None else None,
                "max_coverage_ratio": round(float(row["max_coverage"]), 4) if row["max_coverage"] is not None else None,
                "avg_coverage_ratio": round(float(row["avg_coverage"]), 4) if row["avg_coverage"] is not None else None,
            })
        return {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "total_rows": sum(item["published_rows"] for item in metrics),
            "duplicate_pk_count": len(duplicates),
            "duplicates": [dict(row) for row in duplicates],
            "expected_units_by_admin_level": expected,
            "metrics": metrics,
            "spearman": build_spearman_audit([dict(row) for row in correlation_rows]),
        }
    finally:
        await conn.close()


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db-url", "--database-url", dest="db_url", default=os.environ.get("DATABASE_URL", "postgresql://smart_capex:smart_capex@localhost:5432/smart_capex"))
    parser.add_argument("--output")
    args = parser.parse_args()
    output = json.dumps(await audit(args.db_url), indent=2, ensure_ascii=False)
    if args.output:
        await asyncio.to_thread(Path(args.output).write_text, output, encoding="utf-8")
        print(f"Report written to {args.output}")
    else:
        print(output)


if __name__ == "__main__":
    asyncio.run(main())
