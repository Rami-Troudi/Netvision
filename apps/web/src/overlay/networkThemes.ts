import type { NetworkSiteFeature } from "../types/network";

// ODS Data Display categorical sequence (applied in order), then the ODS
// supporting colours; more than six categories should be grouped.
const CATEGORICAL_COLORS = [
  "#5b2f98",
  "#3ba06e",
  "#b20077",
  "#a38200",
  "#007abd",
  "#4bb4e6",
  "#50be87",
  "#a885d8",
] as const;

// ODS sequential: one hue, lighter for low values (light mode).
const CONTINUOUS_COLORS = ["#d7eef9", "#a6d9f1", "#4bb4e6", "#1d8fc8", "#006a9e"] as const;
const UNKNOWN_COLOR = "#666666";

function categoryKey(value: string): string {
  return value.trim().toLowerCase();
}

function stableCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function buildCategoricalColorExpression(
  sites: NetworkSiteFeature[],
  propertyExpression: unknown[],
  valueOf: (site: NetworkSiteFeature) => unknown,
): unknown[] | string {
  const groups = new Map<string, string[]>();
  for (const site of sites) {
    const value = valueOf(site);
    if (typeof value !== "string" || !value.trim()) continue;
    const key = categoryKey(value);
    const values = groups.get(key) ?? [];
    if (!values.includes(value)) values.push(value);
    groups.set(key, values);
  }

  const orderedGroups = [...groups.entries()].sort(([left], [right]) => stableCompare(left, right));
  if (orderedGroups.length === 0) return UNKNOWN_COLOR;

  const expression: unknown[] = ["match", propertyExpression];
  orderedGroups.forEach(([, values], index) => {
    const color = CATEGORICAL_COLORS[index % CATEGORICAL_COLORS.length];
    for (const value of values.sort(stableCompare)) {
      expression.push(value, color);
    }
  });
  expression.push(UNKNOWN_COLOR);
  return expression;
}

function quantile(sorted: number[], fraction: number): number {
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

export function buildObservedCapacityColorExpression(sites: NetworkSiteFeature[]): unknown[] | string {
  return buildObservedValueColorExpression(
    sites.map((site) => ({ properties: { value: site.properties.transmission_capacity_mbps } })),
    "value",
  );
}

export function buildObservedValueColorExpression(
  features: Array<{ properties: unknown }>,
  property = "value",
): unknown[] | string {
  const values = features
    .map((feature) => {
      const properties = feature.properties as Record<string, unknown>;
      return properties[property];
    })
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value))
    .sort((left, right) => left - right);
  if (values.length === 0) return UNKNOWN_COLOR;
  const stops = [0, 0.25, 0.5, 0.75, 1]
    .map((fraction, index) => [quantile(values, fraction), CONTINUOUS_COLORS[index]] as const)
    .filter(([value], index, all) => index === 0 || value > all[index - 1][0]);

  if (stops.length === 1) {
    return ["match", ["get", property], stops[0][0], stops[0][1], UNKNOWN_COLOR];
  }
  return [
    "case",
    ["==", ["get", property], null],
    UNKNOWN_COLOR,
    ["interpolate", ["linear"], ["get", property], ...stops.flat()],
  ];
}
