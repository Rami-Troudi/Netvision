// Figures of the exploration charts: one value per day, per weekday, or all days together.
import type { TimelineEntry } from "./consoleData";

export type ExploreMetric = "congested" | "avg_load" | "avg_cqi" | "congestion_rate";
export interface Explored {
  labels: string[];
  values: number[];
  total: number;
  average: number;
  /** Labels of the highest and the lowest value. */
  highest: string | null;
  lowest: string | null;
  max: number;
  min: number;
}

/** "07-12-2026" as a date, at noon so that no time zone moves it to another day. */
export function dayDate(label: string): Date {
  const [day, month, year] = label.split("-").map(Number);
  return new Date(year, month - 1, day, 12);
}

export function explore(days: TimelineEntry[], by: "day" | "week" | "all", metric: ExploreMetric, weekdays: string[]): Explored {
  const daily = days.map((d) => ({ label: d.timestamp, value: Number(d.stats[metric]) || 0 }));
  const total = daily.reduce((sum, d) => sum + d.value, 0);
  let points = daily;
  if (by === "week") {
    points = weekdays.flatMap((label, weekday) => {
      const same = daily.filter((d) => dayDate(d.label).getDay() === weekday);
      return same.length ? [{ label, value: same.reduce((sum, d) => sum + d.value, 0) / same.length }] : [];
    });
  }
  const sorted = [...points].sort((a, b) => a.value - b.value);
  return {
    labels: points.map((p) => p.label),
    values: points.map((p) => p.value),
    total,
    average: daily.length ? total / daily.length : 0,
    highest: sorted.at(-1)?.label ?? null,
    lowest: sorted[0]?.label ?? null,
    max: sorted.at(-1)?.value ?? 0,
    min: sorted[0]?.value ?? 0,
  };
}
