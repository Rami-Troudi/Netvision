import type { ExpressionSpecification } from "maplibre-gl";

import type { InsValuesData } from "../types/overlay";

export const INS_PALETTES: Record<string, string[]> = {
  // Diverging: decline in red, growth in blue.
  population_growth_2014_2024: ["#b2182b", "#f4a582", "#f7f7f7", "#92c5de", "#2166ac"],
  female_population: ["#fff1f7", "#fbcfe8", "#f472b6", "#db2777", "#831843"],
  internet_usage_rate: ["#ecfeff", "#a5f3fc", "#22d3ee", "#0891b2", "#164e63"],
  household_size_avg: ["#fffbeb", "#fde68a", "#fbbf24", "#d97706", "#78350f"],
  activity_rate: ["#f0fdf4", "#bbf7d0", "#4ade80", "#16a34a", "#14532d"],
  unemployment_rate: ["#fff7ed", "#fed7aa", "#fb923c", "#dc2626", "#7f1d1d"],
};

export function buildInsFillExpression(data: InsValuesData): ExpressionSpecification | null {
  const palette = INS_PALETTES[data.indicator.id];
  if (data.legend_breaks.length === 0) return null;
  const matchCases: (string | number)[] = [];
  for (const [rawCode, value] of Object.entries(data.values)) {
    let color = data.legend_breaks[0].color;
    for (const [index, legendBreak] of data.legend_breaks.entries()) {
      if (value >= legendBreak.min && (legendBreak.max === null || value <= legendBreak.max)) {
        color = palette?.[index] ?? legendBreak.color;
        break;
      }
    }
    const sourceCode = rawCode.startsWith("TN") ? rawCode : `TN${rawCode}`;
    matchCases.push(rawCode, color);
    if (sourceCode !== rawCode) matchCases.push(sourceCode, color);
  }
  if (matchCases.length === 0) return null;
  return ["match", ["get", "code"], ...matchCases, "transparent"] as unknown as ExpressionSpecification;
}

/** INS values may be keyed with or without the "TN" prefix of the map's admin codes. */
export function hasInsValue(values: Record<string, number> | undefined, code: unknown): boolean {
  if (!values) return false;
  const raw = String(code ?? "");
  const bare = raw.startsWith("TN") ? raw.slice(2) : raw;
  return bare in values || `TN${bare}` in values;
}
