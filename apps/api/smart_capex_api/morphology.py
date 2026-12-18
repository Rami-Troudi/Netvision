"""Transparent descriptive morphology metrics; no planning classification by default."""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable, Mapping
from statistics import mean, median


def safe_ratio(numerator: float | None, denominator: float | None) -> float | None:
    """Return no metric when either evidence value is missing or unusable."""
    if numerator is None or denominator is None or denominator <= 0:
        return None
    return numerator / denominator


def _percentile(values: list[float], percentile: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    position = (len(ordered) - 1) * percentile
    lower = int(position)
    upper = min(lower + 1, len(ordered) - 1)
    fraction = position - lower
    return ordered[lower] + (ordered[upper] - ordered[lower]) * fraction


def summarize_buildings(
    buildings: Iterable[Mapping[str, object]],
    area_km2: float,
    *,
    assigned_buildings: Iterable[Mapping[str, object]] | None = None,
    area_contributions: Iterable[Mapping[str, object]] | None = None,
    footprint_coverage_ratio: float | None = None,
    height_coverage_ratio: float | None = None,
    height_area_km2: float | None = None,
) -> dict[str, object]:
    """Summarize buildings using explicit assignment and area paths.

    ``assigned_buildings`` is the point-on-surface path.  It is used for
    counts, densities, and distributions so a building is counted once even
    when its polygon crosses an administrative boundary.  ``area_contributions``
    is the intersection path.  It may contain one row per unit/building pair
    and is used for clipped footprint and height-weighted totals.

    The original two-argument call remains valid for small callers and tests;
    production publication passes both paths explicitly.
    """
    base_rows = list(buildings)
    rows = list(assigned_buildings) if assigned_buildings is not None else base_rows
    contribution_rows = list(area_contributions) if area_contributions is not None else base_rows
    if area_km2 <= 0:
        raise ValueError("area_km2 must be positive")

    def number(row: Mapping[str, object], key: str) -> float | None:
        value = row.get(key)
        if value is None:
            return None
        try:
            result = float(value)
        except (TypeError, ValueError):
            return None
        return result if result >= 0 else None

    footprints = [
        value
        for row in rows
        if (value := number(row, "footprint_area_m2")) is not None
    ]
    clipped_footprints = []
    for row in contribution_rows:
        value = number(row, "clipped_footprint_area_m2")
        if value is None:
            value = number(row, "footprint_area_m2")
        if value is not None:
            clipped_footprints.append(value)
    heights = [
        value
        for row in rows
        if (value := number(row, "height_m")) is not None
    ]
    # Territory totals use clipped contributions; distributions intentionally
    # use the full footprint of the uniquely assigned source building.
    footprint_area = sum(clipped_footprints)
    covered_area_m2 = area_km2 * 1_000_000
    height_covered_area_m2 = (
        max(0.0, height_area_km2) * 1_000_000
        if height_area_km2 is not None
        else covered_area_m2
    )

    known_footprint_area = 0.0
    weighted_height_numerator = 0.0
    built_volume_m3 = 0.0
    for row in contribution_rows:
        height = number(row, "height_m")
        if height is None:
            continue
        contribution = number(row, "height_clipped_footprint_area_m2")
        if contribution is None:
            contribution = number(row, "clipped_footprint_area_m2")
        if contribution is None:
            contribution = number(row, "footprint_area_m2")
        if contribution is None:
            continue
        known_footprint_area += contribution
        weighted_height_numerator += height * contribution
        built_volume_m3 += height * contribution

    weighted_height = (
        weighted_height_numerator
        / known_footprint_area
        if known_footprint_area
        else None
    )
    observed_height_ratio = safe_ratio(float(len(heights)), float(len(rows)))
    return {
        "building_count": len(rows),
        "building_density_per_km2": len(rows) / area_km2,
        "footprint_area_m2": footprint_area,
        "footprint_share": safe_ratio(footprint_area, covered_area_m2),
        "gsi": safe_ratio(footprint_area, covered_area_m2),
        "footprint_median_m2": median(footprints) if footprints else None,
        "footprint_iqr_m2": (
            (_percentile(footprints, 0.75) or 0) - (_percentile(footprints, 0.25) or 0)
        )
        if footprints
        else None,
        "height_known_count": len(heights),
        "height_unknown_count": len(rows) - len(heights),
        # This is deliberately the observed-building ratio, not the spatial
        # coverage of the height source.  The two are published separately.
        "height_coverage_pct": (
            observed_height_ratio * 100 if observed_height_ratio is not None else None
        ),
        "observed_height_building_ratio": observed_height_ratio,
        "footprint_spatial_coverage_ratio": footprint_coverage_ratio,
        "height_spatial_coverage_ratio": height_coverage_ratio,
        "covered_area_km2": area_km2,
        "height_covered_area_km2": height_covered_area_m2 / 1_000_000,
        "height_mean_m": mean(heights) if heights else None,
        "height_median_m": median(heights) if heights else None,
        "height_p90_m": _percentile(heights, 0.9),
        "height_iqr_m": ((_percentile(heights, 0.75) or 0) - (_percentile(heights, 0.25) or 0))
        if heights
        else None,
        "weighted_verticality_m": weighted_height,
        "built_volume_m3": built_volume_m3,
        "built_volume_intensity_m3_per_km2": built_volume_m3 / (height_covered_area_m2 / 1_000_000)
        if heights and height_covered_area_m2 > 0 else None,
        "built_volume_intensity_m3_per_m2": safe_ratio(
            built_volume_m3,
            height_covered_area_m2,
        ) if heights else None,
        "height_quality": "observed_partial"
        if heights and len(heights) < len(rows)
        else "observed_complete"
        if heights
        else "unknown",
    }


def summarize_roads(
    roads: Iterable[Mapping[str, object]],
    area_km2: float | None = None,
    households: float | None = None,
    intersection_count: int | None = None,
) -> dict[str, object]:
    rows = list(roads)
    lengths = [float(row["length_m"]) for row in rows if row.get("length_m") is not None]
    classes = Counter(str(row["generalized_class"]) for row in rows if row.get("generalized_class"))
    motorized_lengths = [
        float(row["length_m"])
        for row in rows
        if row.get("length_m") is not None
        and str(row.get("generalized_class", "")) in {"MAJOR", "SECONDARY", "LOCAL"}
    ]
    result: dict[str, object] = {
        "road_feature_count": len(rows),
        "road_length_km": sum(lengths) / 1_000,
        "road_length_known_count": len(lengths),
        "road_class_counts": dict(sorted(classes.items())),
        "motorized_road_length_km": sum(motorized_lengths) / 1_000,
        "coverage_ratio": None,
    }
    motorized_by_class = {
        road_class: sum(
            float(row["length_m"])
            for row in rows
            if row.get("length_m") is not None
            and str(row.get("generalized_class", "")) == road_class
        )
        for road_class in ("MAJOR", "SECONDARY", "LOCAL")
    }
    motorized_total = sum(motorized_by_class.values())
    result["road_class_shares_pct"] = {
        road_class: safe_ratio(length, motorized_total) * 100.0
        if motorized_total > 0 else None
        for road_class, length in motorized_by_class.items()
    }
    if area_km2 is not None:
        if area_km2 <= 0:
            raise ValueError("area_km2 must be positive")
        motorized_km = sum(motorized_lengths) / 1_000
        result["motorized_road_length_per_km2"] = safe_ratio(motorized_km, area_km2)
        result["intersection_density_per_km2"] = safe_ratio(intersection_count, area_km2)
    if households is not None:
        motorized_km = sum(motorized_lengths) / 1_000
        result["residential_street_intensity_households_per_road_km"] = safe_ratio(
            households, motorized_km
        )
    return result


def classify_zone(
    metrics: Mapping[str, object], thresholds: Mapping[str, float] | None = None
) -> str:
    """Return unknown until an explicitly governed threshold configuration exists."""
    if thresholds is None:
        return "unknown"
    required = {"building_density_per_km2", "footprint_share"}
    if not required.issubset(metrics):
        return "unknown"
    dense = (
        float(metrics["building_density_per_km2"]) >= thresholds["dense_building_density_per_km2"]
    )
    built = float(metrics["footprint_share"]) >= thresholds["dense_footprint_share"]
    return "dense" if dense and built else "non_dense"
