export interface DerivedMetric {
  metric_id: string;
  label: string;
  theme: string;
  value: number | null;
  unit: string | null;
  value_status: "available" | "partial" | "unavailable";
  dataset: string;
}

export const THEME_LABELS: Record<string, string> = {
  demographics: "Densité et évolution 2014–2024",
  settlement: "Bâti",
  roads: "Voirie",
  terrain: "Relief",
};

const UNIT_LABELS: Record<string, string> = {
  buildings: "bâtiments",
  "buildings/km²": "bâtiments/km²",
  features: "tronçons",
  "households/km": "ménages/km",
  "households/km²": "ménages/km²",
  "dwellings/km²": "logements/km²",
  "people/km²": "hab./km²",
  "people/built-km²": "hab./km² bâti",
  "households/built-km²": "ménages/km² bâti",
  "dwellings/built-km²": "logements/km² bâti",
  "persons/household": "pers./ménage",
  ratio: "",
  degrees: "°",
};

export function formatDerivedMetric(metric: Pick<DerivedMetric, "metric_id" | "value" | "unit">): string {
  if (metric.value === null) return "Non disponible";
  if (metric.metric_id === "ground_space_index") {
    return `${(metric.value * 100).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} %`;
  }
  const digits = Math.abs(metric.value) >= 100 ? 0 : Math.abs(metric.value) >= 10 ? 1 : 2;
  const unit = metric.unit ? UNIT_LABELS[metric.unit] ?? metric.unit : "";
  return `${metric.value.toLocaleString("fr-FR", { maximumFractionDigits: digits })} ${unit}`.trim();
}

export function groupDerivedMetrics(metrics: DerivedMetric[]): Array<{ theme: string; metrics: DerivedMetric[] }> {
  const groups = new Map<string, DerivedMetric[]>();
  for (const metric of metrics) {
    if (!(metric.theme in THEME_LABELS) || metric.value === null || metric.value_status === "unavailable") continue;
    groups.set(metric.theme, [...(groups.get(metric.theme) ?? []), metric]);
  }
  return Object.keys(THEME_LABELS)
    .filter((theme) => groups.has(theme))
    .map((theme) => ({ theme, metrics: groups.get(theme)! }));
}
