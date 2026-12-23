// What the import page says about files, questions and checks.
import type { Check, ImportFile, Publish } from "./importApi";
import { count, fill, longDate, plural, t } from "./text";

const ERRORS: Record<string, string> = {
  empty: t("This file is empty."),
  damaged: t("This file is damaged. Export it again."),
  not_a_table: t("This is not a table. Use CSV, Excel (.xlsx) or a ZIP of them."),
  zip_without_table: t("This ZIP has no CSV or Excel file."),
  too_large: t("This file is over 2 GB. Split it, or send it as a ZIP."),
  unusual_workbook: t("This Excel file could not be read. Save it as CSV and send it again."),
  no_header: t("No row with column names was found."),
  no_rows: t("This file has column names but no row."),
  not_recognised: t("Neither cells nor KPIs were recognised in this file."),
  mixed_dates: t("The dates are written in two different orders. Export the file again."),
  monthly: t("This file has one row per month. Daily or hourly KPIs are needed."),
  unreadable_time: t("Most of the dates could not be read."),
  rows_lost: t("Some rows could not be counted, so the file was refused."),
  stopped: t("The server stopped during this step. Try again."),
  unexpected: t("This step failed for an unknown reason. Try again."),
  disk_full: t("There is not enough free space on the disk."),
  loading: t("A network is being prepared. Wait until it is done."),
  not_ready: t("Add your sites and your KPIs first, and answer the questions."),
  send_again: t("Send this file again to change its answers."),
  no_synthetic: t("The synthetic network is not on this computer."),
  no_sites: t("No site was found in your files."),
  no_kpis: t("No KPI was found in your files."),
  no_measured_cell: t("No cell has both a position and a full day of KPIs. Check that the cell names are the same in both files."),
  network: t("The server does not answer."),
};
export const errorText = (code: string | null | undefined): string => (code && ERRORS[code] ? ERRORS[code] : t("This step failed ({0}).", code || "?"));

const FIELDS: Record<string, string> = {
  time: t("date or time"),
  cell: t("cell name"),
  prb: t("PRB load (%)"),
  throughput: t("downlink throughput per user"),
  users: t("active users"),
  traffic: t("downlink traffic"),
  cqi: t("CQI"),
  distance: t("timing advance or distance"),
  s1_success: t("S1 success rate (%)"),
  rrc_success: t("RRC success rate (%)"),
  integrity: t("integrity (%)"),
  band: t("band"),
  azimuth: t("azimuth"),
  tilt: t("tilt"),
  height: t("height"),
  power: t("power"),
  bandwidth: t("bandwidth"),
};
export const fieldText = (field: string): string => FIELDS[field] ?? field;

/** One line about a file: what it holds and what was left out. */
export function fileSummary(file: ImportFile): string {
  if (file.state === "waiting") return t("Waiting…");
  if (file.state === "reading") return t("Checking…");
  if (file.state === "refused") return errorText(file.error);
  const parts: string[] = [];
  const kpi = file.reports.filter((r) => r.kind === "kpi" && r.rows);
  const total = (pick: (r: (typeof kpi)[number]) => number) => kpi.reduce((sum, r) => sum + pick(r), 0);
  if (kpi.length) {
    const technologies = [...new Set(kpi.map((r) => r.technology).filter(Boolean))];
    if (technologies.length) parts.push(technologies.join(" + "));
    // Both are unknown while a question about the file is open.
    const cells = Math.max(...kpi.map((r) => r.cells ?? 0)), days = Math.max(...kpi.map((r) => r.days ?? 0));
    if (cells) parts.push(plural(cells, "{0} cell", "{0} cells"));
    if (days) parts.push(plural(days, "{0} day", "{0} days"));
  }
  for (const kind of ["sites", "cells"] as const) {
    const lists = file.reports.filter((r) => r.kind === kind);
    if (!lists.length) continue;
    const rows = lists.reduce((sum, r) => sum + (r.counts?.read ?? 0), 0);
    parts.push(kind === "sites" ? plural(rows, "{0} site", "{0} sites") : plural(rows, "{0} cell row", "{0} cell rows"));
  }
  const questions = file.reports.reduce((sum, r) => sum + (r.questions?.length ?? 0), 0);
  if (questions) parts.push(plural(questions, "{0} question", "{0} questions"));
  const skipped = total((r) => r.rows!.bad_time + r.rows!.no_cell);
  const refused = kpi.reduce((sum, r) => sum + Object.values(r.values ?? {}).reduce((n, v) => n + v.unreadable + v.impossible, 0), 0);
  if (skipped) parts.push(plural(skipped, "{0} row left out", "{0} rows left out"));
  if (refused) parts.push(plural(refused, "{0} impossible value left out", "{0} impossible values left out"));
  if (!questions && !skipped && !refused) parts.push(t("no problem found"));
  return parts.join(" · ");
}

const CHECKS: Record<string, string> = {
  rows_accounted: t("{0} of {1} rows are unaccounted for."),
  rows_refused: t("{0} of {1} rows left out: no readable date or cell name."),
  values_refused: t("{0} of {1} values of {2} left out: unreadable or impossible."),
  cells_without_site: t("{0} of {1} cells with KPIs are not on the map: their site is not in your files."),
  cells_placed_from_site: t("{0} of {1} cells are missing from your cell list. They take the position of their site."),
  positions_refused: t("{0} of {1} rows of the site files have no position in Tunisia."),
  positions_swapped: t("{0} of {1} positions had longitude and latitude swapped. They were put right."),
  far_from_site: t("{0} of {1} cells are far from the position of their site."),
  list_conflicts: t("{0} of {1} cells or sites appear twice with different values. The last file wins."),
  hours_repeated: t("{0} of {1} hours were repeated and counted once."),
  hours_conflicting: t("{0} of {1} hours appear twice with different values. The last file wins."),
  days_incomplete: t("{0} of {1} cell days are missing too many busy hours. They are left out."),
  days_not_measured: t("{0} of {1} cell days have no load. They are left out."),
  missing_days: t("{0} of {1} days have no data."),
  short_period: t("Fewer than 5 days of data: congestion that repeats cannot be seen well."),
  frozen_cells: t("{0} of {1} cells give the same values every day. Their counters may be stuck."),
  daily_files: t("{0} of {1} KPI files are daily. Their averages hide the busy hour, so loads look lower."),
  one_row_per_day: t("{0} cell days have more than one row."),
  assumed: t("{0} of {1} cells have no {2} in your files. A usual value is used."),
};
export const checkText = (check: Check): string =>
  fill(CHECKS[check.code] ?? check.code, count(check.count), count(check.of), check.field ? fieldText(check.field) : "");

const STEPS: Record<string, string> = {
  busy_hours: t("Finding the busy hour of each cell and day…"),
  network: t("Placing the cells on their sites…"),
  loading: t("Loading the network…"),
};
export const stepText = (publish: Publish): string => STEPS[publish.step ?? "busy_hours"];

export const doneText = (p: Publish): string =>
  t("{0} sites, {1} cells, {2} days from {3} to {4}. One busy hour per cell and day.", count(p.sites ?? 0), count(p.cells ?? 0), count(p.days_used ?? 0), longDate(p.first ?? ""), longDate(p.last ?? ""));
