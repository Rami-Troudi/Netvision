"""Explicit, conservative aggregation contracts for INS territorial summaries."""

from dataclasses import dataclass
from typing import Literal

AggregationStrategy = Literal[
    "sum", "weighted_mean", "ratio_recompute", "source_only", "not_aggregatable"
]


@dataclass(frozen=True)
class IndicatorAggregation:
    strategy: AggregationStrategy
    numerator_indicator: str | None = None
    denominator_indicator: str | None = None
    weight_indicator: str | None = None


INDICATOR_AGGREGATION: dict[str, IndicatorAggregation] = {
    "population_total": IndicatorAggregation("sum"),
    "female_population": IndicatorAggregation("sum"),
    "male_population": IndicatorAggregation("sum"),
    "population_age_0_14": IndicatorAggregation("sum"),
    "population_age_15_64": IndicatorAggregation("sum"),
    "population_age_65_plus": IndicatorAggregation("sum"),
    "households_total": IndicatorAggregation("sum"),
    "dwellings_total": IndicatorAggregation("sum"),
    "dwellings_occupied": IndicatorAggregation("sum"),
    "household_size_avg": IndicatorAggregation(
        "ratio_recompute",
        numerator_indicator="population_total",
        denominator_indicator="households_total",
    ),
    # The current qualified INS release does not expose compatible labour-force
    # numerators, so these remain published at source level only.
    "unemployment_rate": IndicatorAggregation("source_only"),
    "activity_rate": IndicatorAggregation("source_only"),
    "internet_usage_rate": IndicatorAggregation("source_only"),
}


def aggregation_contract(indicator_id: str) -> IndicatorAggregation:
    return INDICATOR_AGGREGATION.get(indicator_id, IndicatorAggregation("not_aggregatable"))


def aggregate_values(values: list[float], strategy: AggregationStrategy) -> float | None:
    if not values or strategy in {"source_only", "not_aggregatable"}:
        return None
    if strategy == "sum":
        return sum(values)
    # A summary endpoint must never turn a conservative contract into a 500.
    # These strategies require additional governed inputs and are handled by
    # their dedicated callers when those inputs are available.
    if strategy in {"weighted_mean", "ratio_recompute"}:
        return None
    return None


def recompute_ratio(numerator: float | None, denominator: float | None) -> float | None:
    if numerator is None or denominator in (None, 0):
        return None
    return numerator / denominator
