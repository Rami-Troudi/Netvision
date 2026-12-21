import type { AdminLevel } from "./types/admin";

const INS_LABELS_FR: Record<string, string> = {
  female_population: "Population féminine",
  male_population: "Population masculine",
  population_age_0_14: "Population de 0 à 14 ans",
  population_age_15_64: "Population de 15 à 64 ans",
  population_age_65_plus: "Population de 65 ans et plus",
  population_total: "Population totale",
  population_growth_2014_2024: "Évolution de la population 2014–2024",
  activity_rate: "Taux d’activité",
  unemployment_rate: "Taux de chômage",
  household_size_avg: "Taille moyenne des ménages",
  households_total: "Nombre total de ménages",
  dwellings_occupied: "Logements occupés",
  dwellings_total: "Nombre total de logements",
  internet_usage_rate: "Taux d’utilisation d’Internet",
};

export function insLabelFr(id: string, fallback: string): string {
  return INS_LABELS_FR[id] ?? fallback;
}

export const INS_PALETTES: Record<string, string[]> = {
  // Diverging: decline in red, growth in blue.
  population_growth_2014_2024: ["#b2182b", "#f4a582", "#f7f7f7", "#92c5de", "#2166ac"],
  female_population: ["#fff1f7", "#fbcfe8", "#f472b6", "#db2777", "#831843"],
  internet_usage_rate: ["#ecfeff", "#a5f3fc", "#22d3ee", "#0891b2", "#164e63"],
  household_size_avg: ["#fffbeb", "#fde68a", "#fbbf24", "#d97706", "#78350f"],
  activity_rate: ["#f0fdf4", "#bbf7d0", "#4ade80", "#16a34a", "#14532d"],
  unemployment_rate: ["#fff7ed", "#fed7aa", "#fb923c", "#dc2626", "#7f1d1d"],
};

export function adminLevelFr(level: AdminLevel): string {
  if (level === "governorate") return "Gouvernorat";
  if (level === "delegation") return "Délégation";
  return "Secteur (Imada)";
}

export function unitFr(unit: string): string {
  if (unit === "ratio") return "%";
  if (unit === "persons/household") return "personnes par ménage";
  if (unit === "inhabitants") return "habitants";
  if (unit === "households") return "ménages";
  if (unit === "dwellings") return "logements";
  return unit;
}

export function loadStateFr(state: string): string {
  const states: Record<string, string> = {
    idle: "inactif",
    pending: "en attente",
    loading: "chargement",
    ready: "prêt",
    rendered: "affiché",
    failed: "échec",
    degraded: "dégradé",
    unavailable: "indisponible",
    "scale-blocked": "échelle incompatible",
  };
  return states[state] ?? state;
}

export function formatInsValue(value: number, unit: string): string {
  if (unit === "ratio") return `${(value * 100).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} %`;
  return `${value.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} ${unitFr(unit)}`;
}
