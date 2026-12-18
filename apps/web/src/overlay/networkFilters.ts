import type { NetworkBooleanFilter, NetworkFilterState, NetworkSiteFeature } from "../types/network";

export const DEFAULT_NETWORK_FILTERS: NetworkFilterState = {
  technologies: [],
  excludedTechnologies: [],
  bandPresence: [],
  status: "",
  transmissionType: "",
  transmissionMinMbps: "",
  transmissionMaxMbps: "",
  manufacturer: "",
  has5gRru: "all",
  hasAau: "all",
  siteTopology: "",
  siteTypeGc: "",
  sharing: "",
  cohabitation: "",
  completenessMin: "",
  completenessMax: "",
  theme: "none",
  themeBand: "nr3500",
};

function normalized(value: unknown): string {
  return String(value ?? "").trim().toLocaleLowerCase();
}

function parsedNumber(value: string): number | null {
  if (!value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function matchesBoolean(value: unknown, filter: NetworkBooleanFilter): boolean {
  if (filter === "all") return true;
  // The API canonicalizes Orange values before they reach the browser. Do not
  // teach the UI raw source conventions or turn null/unknown into false.
  const actual = value === true ? true : value === false ? false : null;
  return filter === "yes" ? actual === true : actual === false;
}

export function matchesNetworkFilters(site: NetworkSiteFeature, filters: NetworkFilterState): boolean {
  const properties = site.properties;
  const flags = properties.technology_flags ?? {};
  const bands = properties.band_counts ?? {};
  const infrastructure = properties.infrastructure_attributes ?? {};

  // Included generations use OR semantics; excluded generations are always rejected.
  if (filters.technologies.length > 0 && !filters.technologies.some((technology) => {
    if (technology === "4G TDD") return flags.has_4g_tdd === true;
    return flags[`has_${technology.toLowerCase()}`] === true;
  })) return false;
  if (filters.excludedTechnologies.some((technology) => {
    if (technology === "4G TDD") return flags.has_4g_tdd === true;
    return flags[`has_${technology.toLowerCase()}`] === true;
  })) return false;

  // Band presence is conjunctive so a site can be narrowed to a combination.
  if (filters.bandPresence.some((band) => !(Number(bands[band]) > 0))) return false;

  if (filters.status && normalized(properties.normalized_status) !== normalized(filters.status)) return false;

  if (filters.transmissionType && normalized(properties.transmission_type) !== normalized(filters.transmissionType)) return false;
  const capacity = properties.transmission_capacity_mbps;
  const minCapacity = parsedNumber(filters.transmissionMinMbps);
  const maxCapacity = parsedNumber(filters.transmissionMaxMbps);
  if (minCapacity !== null && (capacity === null || capacity === undefined || capacity < minCapacity)) return false;
  if (maxCapacity !== null && (capacity === null || capacity === undefined || capacity > maxCapacity)) return false;

  if (filters.manufacturer && normalized(infrastructure.fabricant_ran) !== normalized(filters.manufacturer)) return false;
  if (!matchesBoolean(infrastructure.has_5g_rru, filters.has5gRru)) return false;
  if (!matchesBoolean(infrastructure.has_aau, filters.hasAau)) return false;
  if (filters.siteTopology && normalized(infrastructure.type_site_topo) !== normalized(filters.siteTopology)) return false;
  if (filters.siteTypeGc && normalized(infrastructure.type_gc) !== normalized(filters.siteTypeGc)) return false;
  if (filters.sharing && normalized(infrastructure.sharing) !== normalized(filters.sharing)) return false;
  if (filters.cohabitation && normalized(infrastructure.cohabitation) !== normalized(filters.cohabitation)) return false;

  const completeness = properties.completeness_pct;
  const minCompleteness = parsedNumber(filters.completenessMin);
  const maxCompleteness = parsedNumber(filters.completenessMax);
  if (minCompleteness !== null && (completeness === null || completeness === undefined || completeness < minCompleteness)) return false;
  if (maxCompleteness !== null && (completeness === null || completeness === undefined || completeness > maxCompleteness)) return false;

  return true;
}

export function hasActiveNetworkFilter(filters: NetworkFilterState): boolean {
  return filters.technologies.length > 0
    || filters.excludedTechnologies.length > 0
    || filters.bandPresence.length > 0
    || Boolean(filters.status || filters.transmissionType || filters.transmissionMinMbps || filters.transmissionMaxMbps)
    || Boolean(filters.manufacturer || filters.siteTopology || filters.siteTypeGc || filters.sharing || filters.cohabitation)
    || filters.has5gRru !== "all"
    || filters.hasAau !== "all"
    || Boolean(filters.completenessMin || filters.completenessMax);
}

export function selectNetworkFilterValue(current: NetworkFilterState, key: keyof NetworkFilterState, value: string): NetworkFilterState {
  return { ...current, [key]: value } as NetworkFilterState;
}
