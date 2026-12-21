import type { ExpressionSpecification } from "maplibre-gl";
import type { AdminLevel } from "../types/admin";
import type { InsValuesData } from "../types/overlay";
import { INS_PALETTES } from "../i18n";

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

export function insIndicatorZoom(level: AdminLevel): { min: number; max: number; target: number } {
  if (level === "imada") return { min: 5, max: 24, target: 5.5 };
  if (level === "delegation") return { min: 5, max: 12, target: 5.5 };
  return { min: 0, max: 8, target: 5.5 };
}
