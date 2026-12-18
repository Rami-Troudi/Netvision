"""Canonical radio-performance metadata and conservative aggregation contracts.

The registry is deliberately source-agnostic.  Raw Orange workbook columns are
matched to these stable metric identifiers during ingestion; raw rows remain in
``orange_raw`` and every canonical observation retains source provenance.
"""

from __future__ import annotations

import hashlib
import math
import re
import statistics
import unicodedata
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass
from typing import Any


def normalize_metric_header(value: object) -> str:
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(char for char in text if not unicodedata.combining(char)).lower()
    return re.sub(r"[^a-z0-9]+", "", text)


def parse_metric_number(value: object) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        result = float(value)
        return result if math.isfinite(result) else None
    text = str(value).strip().replace("\u00a0", "").replace(" ", "")
    if not text:
        return None
    is_percent = text.endswith("%")
    text = text.removesuffix("%")
    if "," in text and "." in text:
        if text.rfind(",") > text.rfind("."):
            text = text.replace(".", "").replace(",", ".")
        else:
            text = text.replace(",", "")
    else:
        text = text.replace(",", ".")
    try:
        result = float(text)
    except ValueError:
        return None
    if not math.isfinite(result):
        return None
    return result / 100 if is_percent else result


@dataclass(frozen=True)
class MetricDefinition:
    metric_id: str
    technology: str
    family: str
    label: str
    unit: str
    unit_status: str
    description: str
    native_grain: str
    cell_temporal_aggregation: str
    cell_to_site_aggregation: str
    directionality: str
    source_family: str
    provisional_status: str
    map_support: bool
    trend_support: bool
    aliases: tuple[str, ...] = ()
    numerator_aliases: tuple[str, ...] = ()
    denominator_aliases: tuple[str, ...] = ()


def _definition(
    technology: str,
    suffix: str,
    family: str,
    label: str,
    unit: str,
    description: str,
    temporal: str,
    site: str,
    directionality: str,
    aliases: tuple[str, ...],
    provisional_status: str = "provisional_source_contract",
    numerator_aliases: tuple[str, ...] = (),
    denominator_aliases: tuple[str, ...] = (),
) -> MetricDefinition:
    return MetricDefinition(
        metric_id=f"{technology.lower()}_{suffix}",
        technology=technology,
        family=family,
        label=label,
        unit=unit,
        unit_status="source_defined_unknown",
        description=description,
        native_grain="cell",
        cell_temporal_aggregation=temporal,
        cell_to_site_aggregation=site,
        directionality=directionality,
        source_family="orange_kpi_source",
        provisional_status=provisional_status,
        map_support=True,
        trend_support=True,
        aliases=aliases,
        numerator_aliases=numerator_aliases,
        denominator_aliases=denominator_aliases,
    )


def _technology_metrics(technology: str) -> tuple[MetricDefinition, ...]:
    metrics = [
        _definition(
            technology,
            "dl_traffic",
            "Demand",
            "DL Traffic",
            "source unit",
            "Downlink traffic at native cell grain.",
            "sum",
            "sum",
            "higher",
            ("dltraffic", "trafficdl", "traficdl", "dltotaltraffic"),
        ),
        _definition(
            technology,
            "ul_traffic",
            "Demand",
            "UL Traffic",
            "source unit",
            "Uplink traffic at native cell grain.",
            "sum",
            "sum",
            "higher",
            ("ultraffic", "trafficul", "traficul", "ultotaltraffic"),
        ),
        _definition(
            technology,
            "average_rrc_users",
            "Demand",
            "Average RRC Users",
            "source unit",
            "Average RRC users reported by the source.",
            "mean",
            "provisional_unweighted_mean",
            "higher",
            ("averagerrcusers", "rrcusersavg", "rrcmean", "nbrrcusers"),
        ),
        _definition(
            technology,
            "active_dl_users",
            "Demand",
            "Active DL Users",
            "source unit",
            "Active downlink users where the source provides the metric.",
            "mean",
            "provisional_unweighted_mean",
            "higher",
            ("activedlusers", "dlactiveusers", "activeusersdl"),
        ),
        _definition(
            technology,
            "dl_prb",
            "Capacity pressure",
            "DL PRB",
            "source unit",
            "Downlink physical-resource-block pressure.",
            "pressure",
            "maximum_cell_pressure",
            "higher",
            ("dlprb", "dlprbutilization", "dlprbusage", "prbdownlink"),
        ),
        _definition(
            technology,
            "ul_prb",
            "Capacity pressure",
            "UL PRB",
            "source unit",
            "Uplink physical-resource-block pressure.",
            "pressure",
            "maximum_cell_pressure",
            "higher",
            ("ulprb", "ulprbutilization", "ulprbusage", "prbuplink"),
        ),
        _definition(
            technology,
            "dl_queue",
            "Capacity pressure",
            "DL Queue",
            "source unit",
            "Downlink queue observation.",
            "pressure",
            "maximum_cell_pressure",
            "higher",
            ("dlqueue", "downlinkqueue", "queuedl"),
        ),
        _definition(
            technology,
            "ul_queue",
            "Capacity pressure",
            "UL Queue",
            "source unit",
            "Uplink queue observation.",
            "pressure",
            "maximum_cell_pressure",
            "higher",
            ("ulqueue", "uplinkqueue", "queueul"),
        ),
        _definition(
            technology,
            "dl_throughput",
            "User experience",
            "DL Throughput",
            "source unit",
            "Downlink throughput; weighting remains provisional until a governed "
            "denominator is available.",
            "provisional_unweighted_mean",
            "provisional_unweighted_mean",
            "higher",
            ("dlthroughput", "throughputdl", "debitdl"),
        ),
        _definition(
            technology,
            "ul_throughput",
            "User experience",
            "UL Throughput",
            "source unit",
            "Uplink throughput; weighting remains provisional until a governed "
            "denominator is available.",
            "provisional_unweighted_mean",
            "provisional_unweighted_mean",
            "higher",
            ("ulthroughput", "throughputul", "debitul"),
        ),
        _definition(
            technology,
            "radio_dl_delay",
            "User experience",
            "Radio DL Delay",
            "source unit",
            "Downlink radio delay.",
            "mean",
            "provisional_unweighted_mean",
            "lower",
            ("radiodldelay", "dldelay", "radiodelaydl"),
        ),
        _definition(
            technology,
            "reported_cqi",
            "Radio quality",
            "Reported CQI",
            "source unit",
            "Reported channel-quality indicator.",
            "mean",
            "provisional_unweighted_mean",
            "higher",
            ("reportedcqi", "cqi", "cquireported"),
        ),
        _definition(
            technology,
            "ul_interference",
            "Radio quality",
            "UL Interference",
            "source unit",
            "Uplink interference observation.",
            "pressure",
            "maximum_cell_pressure",
            "higher",
            ("ulinterference", "interferenceul", "uplinkinterference"),
        ),
        _definition(
            technology,
            "dl_rbler",
            "Radio quality",
            "DL RBLER",
            "source unit",
            "Downlink residual block error rate.",
            "pressure",
            "maximum_cell_pressure",
            "higher",
            ("dlrbler", "rblerdl", "downlinkrbler"),
        ),
        _definition(
            technology,
            "ul_rbler",
            "Radio quality",
            "UL RBLER",
            "source unit",
            "Uplink residual block error rate.",
            "pressure",
            "maximum_cell_pressure",
            "higher",
            ("ulrbler", "rblerul", "uplinkrbler"),
        ),
        _definition(
            technology,
            "call_setup_success",
            "Accessibility / retainability",
            "Call Setup Success",
            "source unit",
            "Call setup success ratio; counters are recomputed when explicitly available.",
            "ratio_recompute",
            "ratio_recompute",
            "higher",
            ("callsetupsuccess", "callsetupsuccessrate", "callsetuprate", "setupsuccessrate"),
            numerator_aliases=("callsetupsuccesses", "setupsuccesses", "successfulcallsetups"),
            denominator_aliases=("callsetupattempts", "setupattempts", "totalcallsetups"),
        ),
        _definition(
            technology,
            "drop_rate",
            "Accessibility / retainability",
            "Drop Rate",
            "source unit",
            "Drop ratio; counters are recomputed when explicitly available.",
            "ratio_recompute",
            "ratio_recompute",
            "lower",
            ("droprate", "calldroprate", "drop"),
            numerator_aliases=("drops", "droppedcalls", "calldrops"),
            denominator_aliases=("callattempts", "totalcalls", "calls"),
        ),
        _definition(
            technology,
            "rrc_success",
            "Accessibility / retainability",
            "RRC Success",
            "source unit",
            "RRC success ratio; counters are recomputed when explicitly available.",
            "ratio_recompute",
            "ratio_recompute",
            "higher",
            ("rrcsuccess", "rrcsuccessrate", "rrcsetupsuccess"),
            numerator_aliases=("rrcsuccesses", "successfulrrc"),
            denominator_aliases=("rrcattempts", "rrcsetupattempts", "totalrrc"),
        ),
        _definition(
            technology,
            "intra_rat_ho_success",
            "Mobility",
            "Intra-RAT HO Success",
            "source unit",
            "Intra-RAT handover success ratio.",
            "ratio_recompute",
            "ratio_recompute",
            "higher",
            ("intrarat hosuccess", "intrarat hosuccessrate", "intrarat handoversuccess"),
        ),
        _definition(
            technology,
            "inter_rat_ho_success",
            "Mobility",
            "Inter-RAT HO Success",
            "source unit",
            "Inter-RAT handover success ratio.",
            "ratio_recompute",
            "ratio_recompute",
            "higher",
            ("interrat hosuccess", "interrat hosuccessrate", "interrat handoversuccess"),
        ),
    ]
    if technology == "5G":
        metrics.extend(
            [
                _definition(
                    technology,
                    "average_nsa_dc_users",
                    "Demand",
                    "Average NSA/DC Users",
                    "source unit",
                    "Average NSA/DC users where the source reports this metric.",
                    "mean",
                    "provisional_unweighted_mean",
                    "higher",
                    ("averagensadcusers", "nsadcusers", "averagensadc", "dcusers"),
                ),
                _definition(
                    technology,
                    "sgnb_addition_success",
                    "Accessibility / retainability",
                    "SgNB Addition Success",
                    "source unit",
                    "SgNB addition success ratio; counters are recomputed when explicitly "
                    "available.",
                    "ratio_recompute",
                    "ratio_recompute",
                    "higher",
                    ("sgnbadditionsuccess", "sgnbadditionsuccessrate"),
                    numerator_aliases=("sgnbadditionsuccesses", "successfulsgnbadditions"),
                    denominator_aliases=("sgnbadditionattempts", "sgnbadditionrequests"),
                ),
                _definition(
                    technology,
                    "drb_establishment_success",
                    "Accessibility / retainability",
                    "DRB Establishment Success",
                    "source unit",
                    "DRB establishment success ratio; counters are recomputed when explicitly "
                    "available.",
                    "ratio_recompute",
                    "ratio_recompute",
                    "higher",
                    ("drbestablishmentsuccess", "drbestablishmentsuccessrate"),
                    numerator_aliases=("drbestablishmentsuccesses", "successfuldrbestablishments"),
                    denominator_aliases=("drbestablishmentattempts", "drbestablishmentrequests"),
                ),
                _definition(
                    technology,
                    "drb_drop_rate",
                    "Accessibility / retainability",
                    "DRB Drop Rate",
                    "source unit",
                    "DRB drop ratio; counters are recomputed when explicitly available.",
                    "ratio_recompute",
                    "ratio_recompute",
                    "lower",
                    ("drbdroprate", "drbdrops", "drbabnormalreleaserate"),
                    numerator_aliases=("drbdrops", "droppeddrb"),
                    denominator_aliases=("drbsessions", "drbestablished", "drbattempts"),
                ),
                _definition(
                    technology,
                    "sgnb_abnormal_release_rate",
                    "Accessibility / retainability",
                    "SgNB Abnormal Release Rate",
                    "source unit",
                    "SgNB abnormal release ratio; counters are recomputed when explicitly "
                    "available.",
                    "ratio_recompute",
                    "ratio_recompute",
                    "lower",
                    ("sgnbabnormalreleaserate", "sgnbabnormalrelease"),
                    numerator_aliases=("sgnbabnormalreleases", "abnormalsgnbreleases"),
                    denominator_aliases=("sgnbreleases", "sgnbreleaseattempts"),
                ),
                _definition(
                    technology,
                    "inter_sgnb_pscell_change_success",
                    "Mobility",
                    "Inter-SgNB PSCell Change Success",
                    "source unit",
                    "Inter-SgNB PSCell change success ratio.",
                    "ratio_recompute",
                    "ratio_recompute",
                    "higher",
                    ("intersgnbpscellchangesuccess", "intersgnbpscellchange"),
                ),
                _definition(
                    technology,
                    "intra_sgnb_pscell_change_success",
                    "Mobility",
                    "Intra-SgNB PSCell Change Success",
                    "source unit",
                    "Intra-SgNB PSCell change success ratio.",
                    "ratio_recompute",
                    "ratio_recompute",
                    "higher",
                    ("intrasgnbpscellchangesuccess", "intrasgnbpscellchange"),
                ),
            ]
        )
    return tuple(metrics)


METRIC_REGISTRY: tuple[MetricDefinition, ...] = _technology_metrics("4G") + _technology_metrics(
    "5G"
)
METRIC_BY_ID = {metric.metric_id: metric for metric in METRIC_REGISTRY}


def metric_definition(metric_id: str) -> MetricDefinition | None:
    return METRIC_BY_ID.get(metric_id)


def metric_definitions_for(technology: str) -> tuple[MetricDefinition, ...]:
    return tuple(metric for metric in METRIC_REGISTRY if metric.technology == technology.upper())


def metric_registry_payload(
    technology: str | None = None,
    available_metric_ids: set[str] | None = None,
) -> list[dict[str, Any]]:
    metrics = METRIC_REGISTRY if technology is None else metric_definitions_for(technology)
    available = available_metric_ids or set()
    return [
        {
            **{
                key: value
                for key, value in asdict(metric).items()
                if key not in {"aliases", "numerator_aliases", "denominator_aliases"}
            },
            "available": metric.metric_id in available,
        }
        for metric in metrics
    ]


UNIT_STATUSES = frozenset({"confirmed_explicit", "source_defined_unknown", "provisional"})

# Source-family-specific aliases establish exact normalized mappings from real
# Orange 4G and 5G workbooks. FT and OG are strictly segregated so that neither
# family can satisfy or resolve aliases belonging to the other.
SOURCE_FAMILY_ALIASES: dict[tuple[str, str], tuple[str, ...]] = {
    # ─── 4G FT aliases ────────────────────────────────────────────────────────
    ("FT", "4g_dl_traffic"): ("FT_4G/LTE DL TRAFFIC VOLUME (GBYTES)",),
    ("FT", "4g_ul_traffic"): ("FT_4G/LTE UL TRAFFIC VOLUME (GBYTES)",),
    ("FT", "4g_average_rrc_users"): ("FT_AVERAGE NB OF USERS (UEs RRC CONNECTED)",),
    ("FT", "4g_active_dl_users"): ("L.Traffic.ActiveUser.DL.Avg",),
    ("FT", "4g_dl_prb"): ("FT_PHYSICAL RESOURCE BLOCKS LOAD DL(%)",),
    ("FT", "4g_ul_prb"): ("FT_PHYSICAL RESOURCE BLOCKS LOAD UL",),
    ("FT", "4g_dl_queue"): ("FT_AVERAGE NUMBER OF UE QUEUED DL",),
    ("FT", "4g_ul_queue"): ("FT_AVERAGE NUMBER OF UE QUEUED UL",),
    ("FT", "4g_dl_throughput"): (
        "FT_AVE 4G/LTE DL USER THRPUT without Last TTI(ALL) (KBPS)(kbit/s)",
    ),
    ("FT", "4g_ul_throughput"): ("FT_Ave 4G/LTE UL User Thrput (ALL) (kbps)",),
    ("FT", "4g_radio_dl_delay"): ("FT_4G/LTE RADIO DOWNLINK DELAY(ms)",),
    ("FT", "4g_reported_cqi"): ("AVERAGE REPORTED CQI", "OT_Avg CQI"),
    ("FT", "4g_ul_interference"): ("FT_UL.Interference",),
    ("FT", "4g_dl_rbler"): ("DL RBLER(%)",),
    ("FT", "4g_ul_rbler"): ("UL RBLER(%)",),
    ("FT", "4g_call_setup_success"): ("FT_4G/LTE CALL SETUP SUCCESS RATE",),
    ("FT", "4g_drop_rate"): ("FT_4G/LTE DROP CALL RATE",),
    ("FT", "4g_rrc_success"): ("FT_RRC SUCCESS RATE",),
    ("FT", "4g_intra_rat_ho_success"): ("FT_INTRA-RAT HO SUCCESS RATE(%)",),
    ("FT", "4g_inter_rat_ho_success"): ("INTER-RAT HO SUCCESS RATE (LTE TO WCDMA)(%)",),

    # Also map under 4G family token for files where technology is declared as 4G
    ("4G", "4g_dl_traffic"): ("FT_4G/LTE DL TRAFFIC VOLUME (GBYTES)",),
    ("4G", "4g_ul_traffic"): ("FT_4G/LTE UL TRAFFIC VOLUME (GBYTES)",),
    ("4G", "4g_average_rrc_users"): ("FT_AVERAGE NB OF USERS (UEs RRC CONNECTED)",),
    ("4G", "4g_active_dl_users"): ("L.Traffic.ActiveUser.DL.Avg",),
    ("4G", "4g_dl_prb"): ("FT_PHYSICAL RESOURCE BLOCKS LOAD DL(%)",),
    ("4G", "4g_ul_prb"): ("FT_PHYSICAL RESOURCE BLOCKS LOAD UL",),
    ("4G", "4g_dl_queue"): ("FT_AVERAGE NUMBER OF UE QUEUED DL",),
    ("4G", "4g_ul_queue"): ("FT_AVERAGE NUMBER OF UE QUEUED UL",),
    ("4G", "4g_dl_throughput"): (
        "FT_AVE 4G/LTE DL USER THRPUT without Last TTI(ALL) (KBPS)(kbit/s)",
    ),
    ("4G", "4g_ul_throughput"): ("FT_Ave 4G/LTE UL User Thrput (ALL) (kbps)",),
    ("4G", "4g_radio_dl_delay"): ("FT_4G/LTE RADIO DOWNLINK DELAY(ms)",),
    ("4G", "4g_reported_cqi"): ("AVERAGE REPORTED CQI", "OT_Avg CQI"),
    ("4G", "4g_ul_interference"): ("FT_UL.Interference",),
    ("4G", "4g_dl_rbler"): ("DL RBLER(%)",),
    ("4G", "4g_ul_rbler"): ("UL RBLER(%)",),
    ("4G", "4g_call_setup_success"): ("FT_4G/LTE CALL SETUP SUCCESS RATE",),
    ("4G", "4g_drop_rate"): ("FT_4G/LTE DROP CALL RATE",),
    ("4G", "4g_rrc_success"): ("FT_RRC SUCCESS RATE",),
    ("4G", "4g_intra_rat_ho_success"): ("FT_INTRA-RAT HO SUCCESS RATE(%)",),
    ("4G", "4g_inter_rat_ho_success"): ("INTER-RAT HO SUCCESS RATE (LTE TO WCDMA)(%)",),

    # ─── 5G FT aliases ────────────────────────────────────────────────────────
    ("FT", "5g_dl_traffic"): ("FT_5G/NR DL TRAFFIC VOLUME (GBYTES)(GB)",),
    ("FT", "5g_ul_traffic"): ("FT_5G/NR UL TRAFFIC VOLUME (GBYTES)(GB)",),
    ("FT", "5g_average_rrc_users"): ("FT_RRC_Mean",),
    ("FT", "5g_average_nsa_dc_users"): ("FT_AVERAGE NB OF NSA DC USERS(number)",),
    ("FT", "5g_dl_prb"): ("FT_Total DL PRB Load(%)",),
    ("FT", "5g_ul_prb"): ("FT_Total UL PRB Load",),
    ("FT", "5g_dl_queue"): ("FT_AVG NB OF UE QUEUED DL(number)",),
    ("FT", "5g_dl_throughput"): ("FT_AVE 5G/NR DL USER THRPUT (KBPS)(kbit/s)",),
    ("FT", "5g_ul_throughput"): ("FT_AVE 5G/NR UL USER THRPUT (KBPS(kbit/s)",),
    ("FT", "5g_reported_cqi"): ("FT_Average Reported CQI",),
    ("FT", "5g_ul_interference"): ("FT_Interference",),
    ("FT", "5g_sgnb_abnormal_release_rate"): ("FT_NSA SgNB Abnormal Release Rate(%)",),
    ("FT", "5g_drb_establishment_success"): ("FT_NSA DRB Establishment SR",),
    ("FT", "5g_drb_drop_rate"): ("FT_NSA DRB Drop Rate(%)",),
    ("FT", "5g_inter_sgnb_pscell_change_success"): (
        "FT_Inter-SgNB PSCell Change Success Rate (NSA)(%)",
    ),
    ("FT", "5g_intra_sgnb_pscell_change_success"): ("FT_Intra-SgNB PSCell Change SR(%)",),

    # ─── 5G OG aliases ────────────────────────────────────────────────────────
    ("OG", "5g_dl_traffic"): ("OG_5G/NR DL Traffic Volume",),
    ("OG", "5g_ul_traffic"): ("OG_5G/NR UL Traffic Volume",),
    ("OG", "5g_average_nsa_dc_users"): ("OG_Average Nb of NSA DC Users",),
    ("OG", "5g_active_dl_users"): ("OG_N.User.RRCConn.Active.DL.Avg",),
    ("OG", "5g_dl_prb"): ("OG_Physical Resource Blocks Load DL",),
    ("OG", "5g_ul_prb"): ("OG_Physical Resource Blocks Load UL",),
    ("OG", "5g_dl_throughput"): ("OG_Ave 5G/NR DL User Thrput (kbps)",),
    ("OG", "5g_ul_throughput"): ("OG_Ave 5G/NR UL User Thrput (kbps)",),
    ("OG", "5g_call_setup_success"): ("OG_5G/NR NSA Setup Success Rate",),
    ("OG", "5g_drop_rate"): ("OG_5G/NR NSA Drop Call Rate",),
    ("OG", "5g_inter_sgnb_pscell_change_success"): ("OG_Inter-SgNB PSCell Change Success Rate",),
    ("OG", "5g_intra_sgnb_pscell_change_success"): ("OG_Intra-SgNB PSCell Change Success Rate",),
}


def _aliases_for(definition: MetricDefinition, source_family: str | None) -> tuple[str, ...]:
    scoped = SOURCE_FAMILY_ALIASES.get((str(source_family or "").upper(), definition.metric_id), ())
    return (*definition.aliases, *scoped)


def _find_header(headers: Sequence[str], aliases: Sequence[str]) -> str | None:
    """Return one exact normalized match, or no match when it is ambiguous."""

    aliases_normalized = {
        normalized for alias in aliases if (normalized := normalize_metric_header(alias))
    }
    matches = {
        header for header in headers if normalize_metric_header(header) in aliases_normalized
    }
    return next(iter(matches)) if len(matches) == 1 else None


def canonical_metric_values(
    technology: str,
    headers: Sequence[str],
    values: Mapping[str, Any],
    *,
    source_family: str | None = None,
) -> dict[str, dict[str, Any]]:
    output: dict[str, dict[str, Any]] = {}
    definitions = metric_definitions_for(technology)
    matched_headers = {
        definition.metric_id: source_header
        for definition in definitions
        if (source_header := _find_header(headers, _aliases_for(definition, source_family)))
    }
    header_claims = {
        header: sum(candidate == header for candidate in matched_headers.values())
        for header in matched_headers.values()
    }
    for definition in definitions:
        source_header = matched_headers.get(definition.metric_id)
        if source_header and header_claims[source_header] != 1:
            source_header = None
        if not source_header:
            continue
        observation: dict[str, Any] = {
            "value": parse_metric_number(values.get(source_header)),
            "source_header": source_header,
        }
        if definition.numerator_aliases and definition.denominator_aliases:
            numerator_header = _find_header(headers, definition.numerator_aliases)
            denominator_header = _find_header(headers, definition.denominator_aliases)
            if numerator_header and denominator_header and numerator_header != denominator_header:
                observation["numerator"] = parse_metric_number(values.get(numerator_header))
                observation["denominator"] = parse_metric_number(values.get(denominator_header))
                observation["counter_headers"] = [numerator_header, denominator_header]
        output[definition.metric_id] = observation
    return output


def cell_key_for(revision: str, technology: str, node_name: str, cell_id: str) -> str:
    material = "|".join((revision, technology.upper(), node_name, cell_id))
    return hashlib.sha256(material.encode("utf-8")).hexdigest()[:32]


def _finite_values(observations: Sequence[Mapping[str, Any]]) -> list[float]:
    return [
        float(observation["value"])
        for observation in observations
        if isinstance(observation.get("value"), (int, float))
        and not isinstance(observation.get("value"), bool)
        and math.isfinite(float(observation["value"]))
    ]


def _percentile(values: Sequence[float], fraction: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    position = (len(ordered) - 1) * fraction
    lower, upper = math.floor(position), math.ceil(position)
    if lower == upper:
        return ordered[lower]
    return ordered[lower] + (ordered[upper] - ordered[lower]) * (position - lower)


def aggregate_observations(
    observations: Sequence[Mapping[str, Any]],
    definition: MetricDefinition,
    *,
    grain: str,
) -> dict[str, Any]:
    values = _finite_values(observations)
    base = {"value": None, "method": "missing", "quality": "no_data", "observation_count": 0}
    if not values:
        return base
    strategy = (
        definition.cell_to_site_aggregation
        if grain == "site"
        else definition.cell_temporal_aggregation
    )
    result: dict[str, Any] = {"quality": "complete", "observation_count": len(values)}
    if strategy == "sum":
        result.update(value=sum(values), method="sum")
    elif strategy == "ratio_recompute":
        pairs = [
            (float(item["numerator"]), float(item["denominator"]))
            for item in observations
            if isinstance(item.get("numerator"), (int, float))
            and isinstance(item.get("denominator"), (int, float))
            and math.isfinite(float(item["numerator"]))
            and math.isfinite(float(item["denominator"]))
        ]
        if len(pairs) == len(observations) and pairs and sum(pair[1] for pair in pairs) > 0:
            numerator = sum(pair[0] for pair in pairs)
            denominator = sum(pair[1] for pair in pairs)
            result.update(
                value=numerator / denominator,
                numerator=numerator,
                denominator=denominator,
                method="ratio_recompute",
            )
        else:
            result.update(
                value=statistics.fmean(values),
                method="provisional_unweighted_mean",
                quality="provisional_missing_counters",
            )
    elif strategy in {"pressure", "maximum_cell_pressure"}:
        result.update(
            value=max(values),
            maximum=max(values),
            p95=_percentile(values, 0.95),
            method="maximum_cell_pressure" if grain == "site" else "maximum_observed_pressure",
        )
    else:
        result.update(value=statistics.fmean(values), method="provisional_unweighted_mean")
    return result
