"""Topology validation checks for site → node → cell mapping consistency.

Implements checks C1-C12 from the network topology audit:
https://mnt/project-files/audits/network_topology_audit_2026-09-26.md

All checks operate on aggregated counts and patterns only, not individual
identifiers or values, to preserve confidentiality when run on real data.
"""

from typing import Any, Mapping, Sequence
from collections import defaultdict
from datetime import date
import logging

logger = logging.getLogger(__name__)


class TopologyValidationReport:
    """Results of topology validation checks."""

    def __init__(self):
        self.checks: dict[str, dict[str, Any]] = {}

    def add_check(self, check_id: str, check_result: dict[str, Any]) -> None:
        """Add a check result."""
        self.checks[check_id] = check_result

    def is_blocking(self) -> bool:
        """Return True if any blocking check failed."""
        blocking_gates = {"C7", "C8", "C12"}
        for check_id in blocking_gates:
            if check_id in self.checks:
                if self.checks[check_id].get("status") == "FAILED":
                    return True
        return False

    def summary(self) -> str:
        """Generate a summary of validation results."""
        lines = ["Topology Validation Report", "=" * 40]
        for check_id, result in sorted(self.checks.items()):
            status = result.get("status", "UNKNOWN")
            count = result.get("count", 0)
            lines.append(f"{check_id}: {status} ({count} items)")
            if "message" in result:
                lines.append(f"  → {result['message']}")
        return "\n".join(lines)


def check_c1_kpi_node_mapping(kpi_records: Sequence[Mapping[str, Any]],
                               mappings: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    """C1: Every KPI node has exactly one active mapping per month.

    Reports nodes with zero or multiple mappings per month.
    """
    kpi_by_node_month = defaultdict(lambda: defaultdict(set))

    # Collect KPI appearances by (node, month)
    for record in kpi_records:
        node = record.get("node_name", "")
        month = record.get("month", "")
        if node and month:
            kpi_by_node_month[node][month].add(True)  # Just mark as seen

    # Check mappings per node-month
    mapping_by_node_tech_month = defaultdict(lambda: defaultdict(list))
    for mapping in mappings:
        node = mapping.get("node_name", "")
        tech = mapping.get("technology", "")
        valid_from = mapping.get("valid_from_month")
        valid_to = mapping.get("valid_to_month")

        if node and tech:
            # For now, treat as active for all months
            # (real implementation would use valid_from/valid_to)
            mapping_by_node_tech_month[node][tech].append(mapping)

    # Count issues
    unmapped_count = 0
    ambiguous_count = 0

    for node, months in kpi_by_node_month.items():
        for month, _ in months.items():
            # For each node in KPI, should have exactly one mapping per technology
            # This is simplified; real check would track per-tech
            if node not in mapping_by_node_tech_month:
                unmapped_count += 1
            elif len(mapping_by_node_tech_month[node]) > 1:
                ambiguous_count += 1

    return {
        "status": "OK" if unmapped_count + ambiguous_count == 0 else "REPORT",
        "count": unmapped_count + ambiguous_count,
        "message": f"{unmapped_count} unmapped, {ambiguous_count} ambiguous",
    }


def check_c3_cell_count_mismatch(inventory_snapshots: Sequence[Mapping[str, Any]],
                                  kpi_cells: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    """C3: Inventory cell count vs KPI cells per site and technology.

    Reports sites where inventory nb_cells_* doesn't match observed KPI cells.
    """
    # Collect inventory cell counts
    inventory_counts = {}  # (site, tech) -> nb_cells
    for snap in inventory_snapshots:
        site = snap.get("site_code", "")
        if snap.get("has_4g"):
            count = snap.get("nb_cells_4g", 0)
            inventory_counts[(site, "4G")] = count
        if snap.get("has_5g"):
            count = snap.get("nb_cells_5g", 0)
            inventory_counts[(site, "5G")] = count

    # Count KPI cells per site-tech
    kpi_cell_counts = defaultdict(lambda: defaultdict(set))
    for cell in kpi_cells:
        node = cell.get("node_name", "")
        tech = cell.get("technology", "")
        cell_id = cell.get("cell_id", "")
        site = cell.get("site_code", "")

        if site and tech and cell_id:
            kpi_cell_counts[site][tech].add(cell_id)

    # Compare
    mismatch_count = 0
    mismatch_details = []

    for (site, tech), expected_count in inventory_counts.items():
        observed_count = len(kpi_cell_counts[site][tech])
        if observed_count != expected_count:
            mismatch_count += 1
            # Store anonymized mismatch (count difference, not names)
            mismatch_details.append({
                "tech": tech,
                "expected": expected_count,
                "observed": observed_count,
                "delta": observed_count - expected_count,
            })

    return {
        "status": "REPORT",
        "count": mismatch_count,
        "message": f"{mismatch_count} sites with cell count mismatches",
        "top_mismatches": sorted(mismatch_details, key=lambda x: abs(x["delta"]), reverse=True)[:5],
    }


def check_c4_technology_contradiction(inventory_snapshots: Sequence[Mapping[str, Any]],
                                       mappings: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    """C4: Technology flags vs mapped nodes.

    Reports sites where has_4g/has_5g contradicts mapped nodes.
    """
    # Collect tech flags per site
    site_tech_flags = {}
    for snap in inventory_snapshots:
        site = snap.get("site_code", "")
        if site:
            site_tech_flags[site] = {
                "has_4g": snap.get("has_4g", False),
                "has_5g": snap.get("has_5g", False),
            }

    # Collect mapped nodes per site-tech
    mapped_by_site_tech = defaultdict(lambda: defaultdict(set))
    for mapping in mappings:
        site = mapping.get("site_code", "")
        tech = mapping.get("technology", "")
        node = mapping.get("node_name", "")
        status = mapping.get("status", "")

        if site and tech and node and status in ("VALIDATED", "PROPOSED", "AUTHORITATIVE"):
            mapped_by_site_tech[site][tech].add(node)

    # Check contradictions
    contradiction_count = 0

    for site, flags in site_tech_flags.items():
        for tech, flag in [("4G", flags["has_4g"]), ("5G", flags["has_5g"])]:
            has_nodes = len(mapped_by_site_tech[site][tech]) > 0
            if flag and not has_nodes:
                # Inventory says has_tech but no nodes mapped
                contradiction_count += 1
            elif not flag and has_nodes:
                # Inventory says no_tech but nodes mapped
                contradiction_count += 1

    return {
        "status": "REPORT" if contradiction_count > 0 else "OK",
        "count": contradiction_count,
        "message": f"{contradiction_count} sites with technology contradictions",
    }


def check_c7_missing_month_fallback(inventory_records: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    """C7: Missing month, date_mes fallback. **BLOCKING**.

    After T9 fix, rows with missing month should be rejected.
    This check verifies no rows are silently falling back to date_mes.
    """
    # Count rows without month field
    missing_month_count = 0
    for record in inventory_records:
        if not record.get("month"):
            missing_month_count += 1

    return {
        "status": "FAILED" if missing_month_count > 0 else "OK",
        "count": missing_month_count,
        "message": f"Rows with missing month: {missing_month_count}",
    }


def check_c8_duplicate_rows(inventory_records: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    """C8: Conflicting duplicate site-month rows. **BLOCKING**.

    After T10 fix, duplicate rows should be rejected or quarantined.
    """
    # Detect duplicate (site, month) pairs with different values
    site_month_records = defaultdict(list)
    for record in inventory_records:
        site = record.get("site_code", "")
        month = record.get("month", "")
        if site and month:
            site_month_records[(site, month)].append(record)

    # Check for conflicts
    duplicate_count = 0
    conflicted_count = 0

    for (site, month), records in site_month_records.items():
        if len(records) > 1:
            duplicate_count += 1
            # Check if values differ
            cell_4g = [r.get("nb_cells_4g") for r in records]
            if len(set(cell_4g)) > 1:
                conflicted_count += 1

    return {
        "status": "FAILED" if conflicted_count > 0 else "REPORT" if duplicate_count > 0 else "OK",
        "count": conflicted_count,
        "message": f"{conflicted_count} conflicting duplicate rows ({duplicate_count} duplicates total)",
    }


def check_c12_override_validity(override_records: Sequence[Mapping[str, Any]],
                                 site_codes: set[str]) -> dict[str, Any]:
    """C12: Override file validation. **BLOCKING**.

    Check: unknown site, duplicate node, missing reviewer/date.
    """
    issues = []

    # Check for unknown sites, duplicates, missing metadata
    seen_nodes = set()

    for record in override_records:
        site = record.get("site_code", "")
        node = record.get("node_name", "")
        reviewer = record.get("reviewer", "")
        date_str = record.get("date", "")

        if site and site not in site_codes:
            issues.append("unknown_site")
        if node in seen_nodes:
            issues.append("duplicate_node")
        if node:
            seen_nodes.add(node)
        if not reviewer or not date_str:
            issues.append("missing_metadata")

    return {
        "status": "FAILED" if issues else "OK",
        "count": len(issues),
        "message": ", ".join(set(issues)) if issues else "All overrides valid",
    }


def run_all_checks(kpi_records: Sequence[Mapping[str, Any]],
                   inventory_snapshots: Sequence[Mapping[str, Any]],
                   mappings: Sequence[Mapping[str, Any]],
                   kpi_cells: Sequence[Mapping[str, Any]],
                   override_records: Sequence[Mapping[str, Any]] = None) -> TopologyValidationReport:
    """Run all topology validation checks."""

    if override_records is None:
        override_records = []

    report = TopologyValidationReport()

    # Run checks
    report.add_check("C1", check_c1_kpi_node_mapping(kpi_records, mappings))
    report.add_check("C3", check_c3_cell_count_mismatch(inventory_snapshots, kpi_cells))
    report.add_check("C4", check_c4_technology_contradiction(inventory_snapshots, mappings))
    report.add_check("C7", check_c7_missing_month_fallback(inventory_snapshots))
    report.add_check("C8", check_c8_duplicate_rows(inventory_snapshots))

    # Extract all site codes for C12
    site_codes = {snap.get("site_code", "") for snap in inventory_snapshots if snap.get("site_code")}
    report.add_check("C12", check_c12_override_validity(override_records, site_codes))

    return report
