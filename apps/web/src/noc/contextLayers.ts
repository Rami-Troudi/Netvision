// What is drawn under the network: one coloured surface at a time (congestion by
// area, census indicator or image) plus population, roads and relief shading.
import type { ExpressionSpecification, Map as MapLibreMap } from "maplibre-gl";
import { LATIN_NAME, mapFile, STREETS, tileFile } from "../map/basemaps";
import { ELEVATION_STEPS, SURFACES } from "./surfaces";
import { LEVEL_NAMES, LEVELS, type AdminLevel } from "./areaIndex";
import type { Areas } from "./areas";
import { censusName } from "./censusNames";
import { byId, fetchJson, h, showLayer, type ConsoleHost } from "./host";
import { compact } from "./network";
import { count, percent, t } from "./text";
import { addRelief } from "./view3d";

/** One census indicator (census.json). */
export interface Indicator {
  id: string;
  label: string;
  unit: string;
  level: AdminLevel;
  steps: Array<[min: number, max: number | null, color: string]>;
  values: Record<string, number>;
}

/** Share of congested cells: one hue, light to dark. */
export const RATE_STEPS = [
  { from: 0, color: "#F2F2F2", label: "0%" },
  { from: 0.01, color: "#F9D9CF", label: t("under 2%") },
  { from: 2, color: "#EFA48F", label: t("2 to 5%") },
  { from: 5, color: "#DE6B4B", label: t("5 to 10%") },
  { from: 10, color: "#A32C0B", label: t("10% and more") },
];
export const rateColor = (rate: number) => RATE_STEPS.reduce((color, step) => (rate >= step.from ? step.color : color), RATE_STEPS[0].color);

export const insValue = (value: number, unit: string) => (unit === "ratio" ? percent(value * 100, 1) : compact(value));

/** Which area level carries the congestion colours at a zoom. */
export const rateLevel = (zoom: number): AdminLevel => (zoom < 7.5 ? "governorate" : zoom < 10.5 ? "delegation" : "imada");

const PALETTES: Record<string, string[]> = {
  // Decline in red, growth in blue.
  population_growth_2014_2024: ["#b2182b", "#f4a582", "#f7f7f7", "#92c5de", "#2166ac"],
  female_population: ["#fff1f7", "#fbcfe8", "#f472b6", "#db2777", "#831843"],
  internet_usage_rate: ["#ecfeff", "#a5f3fc", "#22d3ee", "#0891b2", "#164e63"],
  household_size_avg: ["#fffbeb", "#fde68a", "#fbbf24", "#d97706", "#78350f"],
  activity_rate: ["#f0fdf4", "#bbf7d0", "#4ade80", "#16a34a", "#14532d"],
  unemployment_rate: ["#fff7ed", "#fed7aa", "#fb923c", "#dc2626", "#7f1d1d"],
};
const stepColor = (indicator: Indicator, at: number) => PALETTES[indicator.id]?.[at] ?? indicator.steps[at][2];

/** The colour of each area by its code, for the map. */
export function indicatorFill(indicator: Indicator): ExpressionSpecification {
  const colors = Object.entries(indicator.values).flatMap(([code, value]) => {
    const at = indicator.steps.findIndex(([, max]) => max === null || value <= max);
    return [code, stepColor(indicator, at < 0 ? indicator.steps.length - 1 : at)];
  });
  return ["match", ["get", "code"], ...colors, "transparent"] as unknown as ExpressionSpecification;
}

const ROADS: Array<{ kinds: string[]; name: string; color: string; width: number }> = [
  { kinds: ["minor_road", "medium_road"], name: t("Other road"), color: "#94A3B8", width: 1 },
  { kinds: ["major_road"], name: t("Main road"), color: "#FBBF24", width: 2 },
  { kinds: ["highway"], name: t("Motorway"), color: "#EA580C", width: 3 },
];

/** One dot stands for more people when the map is far away. */
const DOTS = [
  { id: "population-far", min: 0, max: 8, people: 5000 },
  { id: "population-mid", min: 8, max: 11, people: 1000 },
  { id: "population-near", min: 11, max: 24, people: 100 },
];

export interface ContextState {
  surface: string;
  indicator: string;
  opacity: number;
  population: boolean;
  roads: boolean;
  relief: boolean;
}
const CONTEXT_DEFAULT: ContextState = { surface: "", indicator: "", opacity: 70, population: false, roads: false, relief: false };
const TOGGLES = ["population", "roads", "relief"] as const;

export class ContextLayers {
  state: ContextState = { ...CONTEXT_DEFAULT };
  /** Read when the census is first asked for. */
  private indicators: Indicator[] = [];
  private loadError = "";

  constructor(private readonly host: ConsoleHost, private readonly areas: Areas) {
    byId("context-surface").addEventListener("change", (e) => void this.set({ surface: (e.target as HTMLSelectElement).value }));
    byId("context-indicator").addEventListener("change", (e) => void this.set({ indicator: (e.target as HTMLSelectElement).value }));
    byId("context-opacity").addEventListener("input", (e) => void this.set({ opacity: Number((e.target as HTMLInputElement).value) }));
    TOGGLES.forEach((key) =>
      byId(`context-${key}`).addEventListener("change", (e) => void this.set({ [key]: (e.target as HTMLInputElement).checked })));
    byId("boundary-mode").addEventListener("change", (e) => areas.setMode((e.target as HTMLSelectElement).value as Areas["mode"]));
    // The area level, the people per dot and the notes depend on the zoom.
    this.host.map.on("zoomend", () => {
      if (this.names().length) this.draw();
    });
  }

  /** Fills the choices of the Layers panel. */
  load() {
    const option = (value: string, text: string) => h("option", { value }, text);
    byId("context-surface").replaceChildren(
      option("", t("Nothing")),
      ...(this.areas.available ? [option("congestion", t("Congested cells by area")), option("ins", t("Census indicator (INS)"))] : []),
      ...Object.entries(SURFACES).map(([id, { name }]) => option(id, name)),
    );
    byId("boundary-field").hidden = !this.areas.available;
    this.syncInputs();
  }

  private syncInputs() {
    const { state } = this;
    const surface = byId<HTMLSelectElement>("context-surface");
    surface.value = state.surface;
    // A view saved by an older version may name another layer.
    if (surface.selectedIndex < 0) surface.value = state.surface = "";
    byId<HTMLSelectElement>("context-indicator").value = state.indicator;
    byId("context-indicator-field").hidden = state.surface !== "ins";
    byId<HTMLInputElement>("context-opacity").value = String(state.opacity);
    byId("context-opacity-value").textContent = `${state.opacity}%`;
    TOGGLES.forEach((key) => { byId<HTMLInputElement>(`context-${key}`).checked = state[key]; });
    byId("context-opacity-field").hidden = !(state.surface || state.population || state.roads || state.relief);
  }

  async set(change: Partial<ContextState>) {
    this.state = { ...this.state, ...change };
    this.syncInputs();
    this.draw();
    if (this.state.surface !== "ins" || this.indicators.length) return;
    this.loadError = "";
    try {
      this.indicators = await fetchJson<Indicator[]>(mapFile("census.json"));
      byId("context-indicator").replaceChildren(...this.indicators.map((i) => h("option", { value: i.id }, censusName(i))));
      this.state.indicator ||= "population_total";
    } catch (err) {
      this.loadError = t("The census could not be loaded ({0}).", (err as Error).message);
    }
    this.syncInputs();
    this.draw();
  }

  private get indicator(): Indicator | undefined {
    return this.state.surface === "ins" ? this.indicators.find((i) => i.id === this.state.indicator) : undefined;
  }

  /** Puts the map in line with the state; safe to call at any time. */
  draw() {
    const { map } = this.host;
    if (!map.getLayer("anchor-lines")) return;
    const { state } = this;
    const opacity = state.opacity / 100;

    // Coloured surface
    const fills: Partial<Record<AdminLevel, ExpressionSpecification>> = {};
    if (state.surface === "congestion" && this.areas.index) {
      const level = rateLevel(map.getZoom());
      const rates = [...this.areas.index.congestionRates(level, this.host.cells())];
      if (rates.length) fills[level] = ["match", ["get", "code"], ...rates.flatMap(([code, rate]) => [code, rateColor(rate)]), "transparent"] as unknown as ExpressionSpecification;
    }
    if (this.indicator) fills[this.indicator.level] = indicatorFill(this.indicator);
    for (const level of LEVELS) {
      const id = `${level}-color`;
      const fill = fills[level];
      showLayer(map, id, Boolean(fill));
      if (!fill || !map.getLayer(id)) continue;
      map.setPaintProperty(id, "fill-color", fill);
      map.setPaintProperty(id, "fill-opacity", opacity);
    }

    // Images and relief: added on first use, hidden afterwards
    if (state.surface in SURFACES && !map.getLayer(state.surface)) this.addSurface(map, state.surface);
    for (const id of Object.keys(SURFACES)) {
      showLayer(map, id, state.surface === id);
      if (map.getLayer(id)) map.setPaintProperty(id, id === "elevation" ? "color-relief-opacity" : "raster-opacity", opacity);
    }
    if (state.relief && !map.getLayer("shading")) {
      addRelief(map, "relief");
      map.addLayer({ id: "shading", type: "hillshade", source: "relief" }, "anchor-surfaces");
    }
    showLayer(map, "shading", state.relief);
    if (map.getLayer("shading")) map.setPaintProperty("shading", "hillshade-exaggeration", opacity * 0.8);

    // The images are rectangles; only Tunisia is shown while one is on.
    const image = state.relief || state.surface in SURFACES;
    if (image && !map.getLayer("outside-tunisia")) {
      if (!map.getSource("tunisia")) map.addSource("tunisia", { type: "geojson", data: mapFile("tunisia.geojson") });
      map.addLayer({ id: "outside-tunisia", type: "fill", source: "tunisia", filter: ["==", ["get", "part"], "outside"], paint: { "fill-color": "#EEEEEE" } }, "anchor-surfaces");
    }
    showLayer(map, "outside-tunisia", image);
    if (image && map.getLayer("outside-tunisia")) map.moveLayer("outside-tunisia", "anchor-surfaces");

    // Population dots
    if (state.population && !map.getSource("population")) {
      map.addSource("population", { type: "geojson", data: mapFile("population-dots.geojson") });
      for (const { id, min, max, people } of DOTS) {
        map.addLayer({
          id, type: "circle", source: "population", minzoom: min, maxzoom: max, filter: [">=", ["get", "n"], people / 100],
          paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 6, 1.2, 14, 2.4], "circle-color": "#085EBD" },
        }, "anchor-lines");
      }
    }
    DOTS.forEach(({ id }) => {
      showLayer(map, id, state.population);
      if (map.getLayer(id)) map.setPaintProperty(id, "circle-opacity", opacity);
    });

    // Roads
    if (state.roads && !map.getLayer("roads-names")) this.addRoads(map);
    ROADS.forEach((_, i) => {
      showLayer(map, `roads-${i}`, state.roads);
      if (map.getLayer(`roads-${i}`)) map.setPaintProperty(`roads-${i}`, "line-opacity", opacity);
    });
    showLayer(map, "roads-names", state.roads);

    this.renderLegend();
  }

  private addSurface(map: MapLibreMap, id: string) {
    if (id === "elevation") {
      addRelief(map, "relief");
      const color = ["interpolate", ["linear"], ["elevation"], ...ELEVATION_STEPS] as unknown as ExpressionSpecification;
      map.addLayer({ id, type: "color-relief", source: "relief", paint: { "color-relief-color": color } }, "anchor-surfaces");
      return;
    }
    map.addSource(id, { type: "raster", url: tileFile(id), tileSize: 512 });
    map.addLayer({ id, type: "raster", source: id }, "anchor-surfaces");
  }

  private addRoads(map: MapLibreMap) {
    if (!map.getSource("streets")) map.addSource("streets", STREETS);
    ROADS.forEach(({ kinds, color, width }, i) => map.addLayer({
      id: `roads-${i}`, type: "line", source: "streets", "source-layer": "roads", filter: ["in", ["get", "kind"], ["literal", kinds]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": color, "line-width": ["interpolate", ["exponential", 1.6], ["zoom"], 6, width * 0.4, 12, width, 18, width * 6] },
    }, "anchor-lines"));
    map.addLayer({
      id: "roads-names", type: "symbol", source: "streets", "source-layer": "roads", minzoom: 12,
      layout: { "symbol-placement": "line", "text-field": LATIN_NAME, "text-font": ["Noto Sans Regular"], "text-size": 11 },
      paint: { "text-color": "#333333", "text-halo-color": "#ffffff", "text-halo-width": 1.5 },
    }, "anchor-lines");
  }

  names(): string[] {
    const { state } = this;
    const surface = byId<HTMLSelectElement>("context-surface").selectedOptions[0];
    return [
      ...(state.surface ? [state.surface === "ins" ? byId<HTMLSelectElement>("context-indicator").selectedOptions[0]?.textContent ?? t("Census indicator") : surface?.textContent ?? ""] : []),
      ...(state.population ? [t("Population dots")] : []),
      ...(state.roads ? [t("Roads")] : []),
      ...(state.relief ? [t("Relief shading")] : []),
    ];
  }

  private renderLegend() {
    const { state } = this;
    const zoom = this.host.map.getZoom();
    const swatch = (color: string, label: string, kind = "") => h("div", { class: "legend-item" }, h("span", { class: `legend-color ${kind}`, style: `background:${color}` }), h("span", {}, label));
    const section = (title: string, ...items: Array<Node | null>) => h("div", { class: "legend-section" }, h("div", { class: "legend-subtitle" }, title), ...items.filter((i): i is Node => Boolean(i)));
    const list = (...items: Node[]) => h("div", { class: "legend-items legend-items-context" }, ...items);
    const note = (text: string) => h("div", { class: "legend-note" }, text);
    const sections: Node[] = [];

    if (state.surface === "congestion") {
      sections.push(section(t("Congested cells per {0}", LEVEL_NAMES[rateLevel(zoom)].toLowerCase()), list(...RATE_STEPS.map((s) => swatch(s.color, s.label)))));
    } else if (state.surface === "ins") {
      const { indicator } = this;
      if (indicator) {
        const value = (v: number) => insValue(v, indicator.unit);
        const steps = indicator.steps.map(([min, max], i) => swatch(stepColor(indicator, i), max === null ? t("{0} and more", value(min)) : t("{0} to {1}", value(min), value(max))));
        sections.push(section(censusName(indicator), list(...steps), note(t("INS {0}, per {1}", 2024, LEVEL_NAMES[indicator.level].toLowerCase()))));
      } else sections.push(section(t("Census indicator"), note(this.loadError || t("Loading…"))));
    } else if (state.surface) {
      const { name, minzoom, classes, ramp } = SURFACES[state.surface];
      sections.push(section(name,
        zoom < minzoom ? note(t("Zoom in to see this layer.")) : null,
        classes ? list(...classes.map(([color, label]) => swatch(color, label))) : null,
        ramp ? h("div", { class: "legend-ramp" }, ...ramp.colors.map((c) => h("span", { style: `background:${c}` }))) : null,
        ramp ? h("div", { class: "gradient-labels" }, h("span", {}, ramp.from), h("span", {}, ramp.to)) : null,
      ));
    }
    const extras: Node[] = [];
    if (state.population) extras.push(swatch("#085EBD", t("1 dot = {0} people", count(DOTS.find((d) => zoom < d.max)?.people ?? 0)), "legend-dot"));
    if (state.roads) extras.push(...[...ROADS].reverse().map(({ name, color }) => swatch(color, name, "legend-line")));
    if (extras.length) sections.push(section(t("Context"), list(...extras)));
    byId("context-legend").replaceChildren(...sections);
  }
}
