export type FilterKind = "categorical" | "numeric" | "boolean" | "administrative";
export type FilterOperator = "in" | "between" | "equals" | "within";
export type FilterValue = string[] | [number, number] | boolean | string;

export interface MapFilterDescriptor {
  id: string;
  layerId: string;
  field: string;
  label: string;
  kind: FilterKind;
  operator: FilterOperator;
  configuredValue: FilterValue;
  defaultValue: FilterValue;
  enabled: boolean;
  allowedValues?: Array<{ value: string; label: string }>;
  range?: [number, number];
}

export function setFilterEnabled(filter: MapFilterDescriptor, enabled: boolean): MapFilterDescriptor {
  return { ...filter, enabled };
}

export function configureFilter(filter: MapFilterDescriptor, configuredValue: FilterValue): MapFilterDescriptor {
  return { ...filter, configuredValue };
}

export function disableAllFilters(filters: MapFilterDescriptor[]): MapFilterDescriptor[] {
  return filters.map((filter) => setFilterEnabled(filter, false));
}

export function clearActiveFilters(filters: MapFilterDescriptor[]): MapFilterDescriptor[] {
  return filters.map((filter) => filter.enabled
    ? { ...filter, enabled: false, configuredValue: filter.defaultValue }
    : filter);
}

export function resetFilterConfiguration(filters: MapFilterDescriptor[]): MapFilterDescriptor[] {
  return filters.map((filter) => ({ ...filter, enabled: false, configuredValue: filter.defaultValue }));
}

export function activeFilterChips(filters: MapFilterDescriptor[]): Array<{ id: string; label: string }> {
  return filters.filter((filter) => filter.enabled).map((filter) => {
    const value = Array.isArray(filter.configuredValue)
      ? filter.configuredValue.join(" – ")
      : filter.configuredValue ? String(filter.configuredValue) : "Non";
    return { id: filter.id, label: `${filter.label} : ${value}` };
  });
}

export const DEFAULT_MAP_FILTERS: MapFilterDescriptor[] = [
  {
    id: "roads-class", layerId: "roads", field: "road_class", label: "Classes routières",
    kind: "categorical", operator: "in", configuredValue: ["motorway", "trunk", "primary"],
    defaultValue: ["motorway", "trunk", "primary"], enabled: false,
    allowedValues: [
      ["motorway", "Autoroute"], ["trunk", "Axe principal"], ["primary", "Route primaire"],
      ["secondary", "Route secondaire"], ["tertiary", "Route tertiaire"], ["local", "Voie locale"],
      ["path", "Piste / chemin"],
    ].map(([value, label]) => ({ value, label })),
  },
  {
    id: "ins-range", layerId: "ins-rgph2024", field: "active_indicator", label: "Plage INS",
    kind: "numeric", operator: "between", configuredValue: [0, 100], defaultValue: [0, 100],
    enabled: false, range: [0, 100],
  },
  {
    id: "worldcover-class", layerId: "esa-worldcover-2021", field: "class", label: "Classes WorldCover",
    kind: "categorical", operator: "in", configuredValue: ["10", "20", "30", "40", "50", "60", "70", "80", "90", "95", "100"],
    defaultValue: ["10", "20", "30", "40", "50", "60", "70", "80", "90", "95", "100"], enabled: false,
    allowedValues: [
      ["10", "Couvert arboré"], ["20", "Arbustes"], ["30", "Prairie"], ["40", "Terres cultivées"],
      ["50", "Bâti"], ["60", "Sol nu / végétation clairsemée"], ["70", "Neige et glace"],
      ["80", "Eau permanente"], ["90", "Zone humide herbacée"], ["95", "Mangrove"], ["100", "Mousse et lichen"],
    ].map(([value, label]) => ({ value, label })),
  },
  {
    id: "smod-class", layerId: "ghsl-smod-2025", field: "class", label: "Classes SMOD",
    kind: "categorical", operator: "in", configuredValue: ["10", "11", "12", "13", "21", "22", "23", "30"],
    defaultValue: ["10", "11", "12", "13", "21", "22", "23", "30"], enabled: false,
    allowedValues: [
      ["10", "Eau"], ["11", "Zone rurale très peu dense"], ["12", "Zone rurale peu dense"], ["13", "Zone rurale"],
      ["21", "Zone suburbaine"], ["22", "Agglomération semi-dense"], ["23", "Agglomération dense"], ["30", "Centre urbain"],
    ].map(([value, label]) => ({ value, label })),
  },
];
