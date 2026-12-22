// Context under the network: one coloured surface at a time (congestion by
// area, census indicator or raster) plus population, roads, buildings and
// relief. Only what the server has is offered; the rest is named in one line.
import type { ExpressionSpecification, Map as MapLibreMap } from "maplibre-gl";
import { addInsThematicAdminLevel } from "../map/adminLayers";
import { buildInsFillExpression, hasInsValue } from "../map/insStyle";
import { addRasterOverlay, RASTER_STACK_CONFIG, resolveRasterTileRequest } from "../map/rasterLayers";
import { installRoadLayers, ROAD_CASING_LAYER_IDS, ROAD_LABEL_LAYER_IDS, ROAD_LINE_LAYER_IDS, setRoadVisibility } from "../map/roads";
import { INS_PALETTES } from "../i18n";
import type { AdminLevel } from "../types/admin";
import type { InsIndicator, InsValuesData, PopulationDotMetadata, RasterEvidenceSummary, RoadEvidenceMetadata } from "../types/overlay";
import type { Areas } from "./areas";
import { byId, fetchJson, h, showLayer, type ConsoleHost } from "./host";
import { compact } from "./network";

/** Share of congested cells: one hue, light to dark. */
export const RATE_STEPS = [
  { from: 0, color: "#F2F2F2", label: "0%" },
  { from: 0.01, color: "#F9D9CF", label: "under 2%" },
  { from: 2, color: "#EFA48F", label: "2 to 5%" },
  { from: 5, color: "#DE6B4B", label: "5 to 10%" },
  { from: 10, color: "#A32C0B", label: "10% and more" },
];
export const rateColor = (rate: number) => RATE_STEPS.reduce((color, step) => (rate >= step.from ? step.color : color), RATE_STEPS[0].color);

/** The API adds the source or a French name in brackets; the year is on its own line. */
export const insLabel = (label: string) => label.replace(/\s*\((?:RGPH|Taux|Ménages|Logements|Part)[^)]*\)/g, "");
export const insValue = (value: number, unit: string) => (unit === "ratio" ? `${(value * 100).toFixed(1)}%` : compact(value));

/** Which area level carries the congestion colours at a zoom. */
export const rateLevel = (zoom: number): AdminLevel => (zoom < 7.5 ? "governorate" : zoom < 10.5 ? "delegation" : "imada");

const RASTER_NAMES: Record<string, string> = {
  "ins-constrained-pop-2024": "Population grid (INS 2024)",
  "ghsl-pop-2025": "Population grid (GHS-POP)",
  "ghsl-builts-2025": "Built-up surface",
  "ghsl-smod-2025": "Degree of urbanisation",
  "esa-worldcover-2021": "Land cover",
  elevation_m: "Elevation",
  slope_degrees: "Slope",
  local_relief_m: "Local relief",
  riley_tri_m: "Terrain ruggedness",
};
const HIDDEN_RASTERS = new Set(["copernicus-hillshade", "copernicus-terrain-rgb", "technical-raster-fixture"]);
const rasterKey = (r: RasterEvidenceSummary) => (r as { representation_id?: string | null }).representation_id || r.overlay_id;

const CLASSES: Record<string, Record<string, string>> = {
  "esa-worldcover-2021": { 10: "Trees", 20: "Shrubs", 30: "Grass", 40: "Crops", 50: "Built-up", 60: "Bare or sparse", 80: "Water", 90: "Wetland" },
  "ghsl-smod-2025": { 30: "Urban centre", 23: "Dense cluster", 22: "Semi-dense cluster", 21: "Suburban", 13: "Rural cluster", 12: "Low density rural", 11: "Very low density", 10: "Water" },
};
/** Steps shown in the legend for the raster server's named colour maps. */
const RAMPS: Record<string, string[]> = {
  terrain: ["#333399", "#00B3B3", "#7FE57F", "#FFFE98", "#AA926B", "#FFFFFF"],
  blues: ["#F7FBFF", "#C6DBEF", "#6BAED6", "#2171B5", "#08306B"],
  oranges: ["#FFF5EB", "#FDD0A2", "#FD8D3C", "#D94801", "#7F2704"],
  viridis: ["#440154", "#3B528B", "#21918C", "#5EC962", "#FDE725"],
  ylorrd: ["#FFFFCC", "#FED976", "#FD8D3C", "#E31A1C", "#800026"],
  magma: ["#000004", "#51127C", "#B73779", "#FC8961", "#FCFDBF"],
};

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
  buildings: boolean;
  relief: boolean;
}
export const CONTEXT_DEFAULT: ContextState = { surface: "", indicator: "", opacity: 70, population: false, roads: false, buildings: false, relief: false };
type Toggle = "population" | "roads" | "buildings" | "relief";

export class ContextLayers {
  state: ContextState = { ...CONTEXT_DEFAULT };
  buildingsAvailable = false;
  terrainAvailable = false;
  onBuildings: () => void = () => {};
  private rasters: RasterEvidenceSummary[] = [];
  private indicators: InsIndicator[] = [];
  private roads: RoadEvidenceMetadata | null = null;
  private dots: PopulationDotMetadata | null = null;
  private values = new Map<string, InsValuesData>();
  private loadError = "";
  private request = 0;

  constructor(private readonly host: ConsoleHost, private readonly areas: Areas) {
    byId("context-surface").addEventListener("change", (e) => void this.set({ surface: (e.target as HTMLSelectElement).value }));
    byId("context-indicator").addEventListener("change", (e) => void this.set({ indicator: (e.target as HTMLSelectElement).value }));
    byId("context-opacity").addEventListener("input", (e) => void this.set({ opacity: Number((e.target as HTMLInputElement).value) }));
    (["population", "roads", "buildings", "relief"] as Toggle[]).forEach((key) =>
      byId(`context-${key}`).addEventListener("change", (e) => void this.set({ [key]: (e.target as HTMLInputElement).checked })));
    byId("boundary-mode").addEventListener("change", (e) => areas.setMode((e.target as HTMLSelectElement).value as Areas["mode"]));
    // The area level, the people per dot and the notes depend on the zoom.
    this.host.map.on("zoomend", () => {
      if (this.names().length) this.draw();
    });
  }

  async load() {
    const base = `${this.host.runtime.apiUrl}/v1/evidence`;
    const get = <T>(path: string) => fetchJson<T>(`${base}/${path}`).catch(() => null);
    const [rasters, ins, roads, dots, buildings] = await Promise.all([
      get<{ rasters: RasterEvidenceSummary[] }>("rasters"),
      get<{ indicators: InsIndicator[] }>("ins/indicators"),
      get<RoadEvidenceMetadata>("roads"),
      get<PopulationDotMetadata>("population-dots"),
      get<{ status: string }>("buildings"),
    ]);
    this.rasters = rasters?.rasters ?? [];
    this.indicators = (ins?.indicators ?? []).filter((i) => i.acquisition_status === "acquired" && i.legend_breaks.length);
    this.roads = roads?.status === "available" ? roads : null;
    this.dots = dots?.status === "available" ? dots : null;
    this.buildingsAvailable = buildings?.status === "available";
    this.terrainAvailable = this.rasters.some((r) => r.overlay_id === "copernicus-terrain-rgb" && r.status === "available");
    this.state.indicator ||= this.indicators.find((i) => i.id === "population_total")?.id ?? this.indicators[0]?.id ?? "";
    this.renderPanel();
  }

  private get hillshade() {
    return this.rasters.find((r) => r.overlay_id === "copernicus-hillshade" && r.status === "available");
  }

  /** Fills the choices of the Layers panel from what the server published. */
  private renderPanel() {
    const surfaces = this.rasters.filter((r) => !HIDDEN_RASTERS.has(r.overlay_id));
    const areaData = this.areas.available;
    const name = (r: RasterEvidenceSummary) => RASTER_NAMES[rasterKey(r)] ?? r.name;
    const option = (value: string, text: string) => h("option", { value }, text);
    byId("context-surface").replaceChildren(
      option("", "Nothing"),
      ...(areaData ? [option("congestion", "Congested cells by area")] : []),
      ...(areaData && this.indicators.length ? [option("ins", "Census indicator (INS)")] : []),
      ...surfaces.filter((r) => r.status === "available").map((r) => option(r.artifact_id, name(r))),
    );
    byId("context-indicator").replaceChildren(...this.indicators.map((i) => option(i.id, insLabel(i.label))));
    byId("boundary-field").hidden = !areaData;
    const has: Record<Toggle, boolean> = { population: Boolean(this.dots), roads: Boolean(this.roads), buildings: this.buildingsAvailable, relief: Boolean(this.hillshade) };
    (Object.keys(has) as Toggle[]).forEach((key) => {
      (byId(`context-${key}`).closest("label") as HTMLElement).hidden = !has[key];
    });
    const missing = [
      ...(areaData ? [] : ["boundaries"]),
      ...(this.indicators.length ? [] : ["census indicators"]),
      ...(has.population ? [] : ["population dots"]),
      ...(has.roads ? [] : ["roads"]),
      ...(has.buildings ? [] : ["buildings"]),
      ...(has.relief ? [] : ["relief shading"]),
      ...surfaces.filter((r) => r.status !== "available" && rasterKey(r) in RASTER_NAMES).map((r) => name(r).replace(/^./, (c) => c.toLowerCase())),
    ];
    byId("context-missing").textContent = missing.length ? `Not on this server: ${missing.join(", ")}.` : "";
    this.syncInputs();
  }

  private syncInputs() {
    const { state } = this;
    const surface = byId<HTMLSelectElement>("context-surface");
    surface.value = state.surface;
    // A saved view may name a layer this server no longer has.
    if (surface.selectedIndex < 0) surface.value = state.surface = "";
    byId<HTMLSelectElement>("context-indicator").value = state.indicator;
    byId("context-indicator-field").hidden = state.surface !== "ins";
    byId<HTMLInputElement>("context-opacity").value = String(state.opacity);
    byId("context-opacity-value").textContent = `${state.opacity}%`;
    (["population", "roads", "buildings", "relief"] as Toggle[]).forEach((key) => { byId<HTMLInputElement>(`context-${key}`).checked = state[key]; });
    byId("context-opacity-field").hidden = !(state.surface || state.population || state.roads || state.buildings || state.relief);
  }

  async set(change: Partial<ContextState>) {
    this.state = { ...this.state, ...change };
    this.syncInputs();
    this.draw();
    const { indicator, surface } = this.state;
    if (surface !== "ins" || !indicator || this.values.has(indicator)) return;
    const request = ++this.request;
    this.loadError = "";
    try {
      this.values.set(indicator, await fetchJson<InsValuesData>(`${this.host.runtime.apiUrl}/v1/evidence/ins/indicators/${indicator}/values`));
    } catch (err) {
      this.loadError = `This indicator could not be loaded (${(err as Error).message}).`;
    }
    if (request === this.request) this.draw();
  }

  /** Runs after each basemap change. */
  install(map: MapLibreMap) {
    if (this.areas.available) {
      addInsThematicAdminLevel(map, "governorate", 0, 24, "anchor-ins-thematic");
      addInsThematicAdminLevel(map, "delegation", 5, 24, "anchor-ins-thematic");
      addInsThematicAdminLevel(map, "imada", 5, 24, "anchor-ins-thematic");
    }
    this.draw();
  }

  /** Puts the map in line with the state; safe to call at any time. */
  draw() {
    const { map, runtime } = this.host;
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
    const ins = state.surface === "ins" ? this.values.get(state.indicator) : undefined;
    if (ins) {
      const fill = buildInsFillExpression(ins);
      if (fill) fills[ins.source_admin_level] = fill;
    }
    for (const level of ["governorate", "delegation", "imada"] as AdminLevel[]) {
      const id = `ins-${level}-fill`;
      if (!map.getLayer(id)) continue;
      const fill = fills[level];
      showLayer(map, id, Boolean(fill));
      if (!fill) continue;
      map.setPaintProperty(id, "fill-color", fill);
      map.setPaintProperty(id, "fill-outline-color", "#999999");
      map.setPaintProperty(id, "fill-opacity", opacity);
    }

    // Rasters: added on first use, hidden afterwards
    for (const raster of this.rasters.filter((r) => r.status === "available" && r.overlay_id !== "copernicus-terrain-rgb")) {
      const relief = raster === this.hillshade;
      const id = `raster-${raster.artifact_id}`;
      const wanted = relief ? state.relief : state.surface === raster.artifact_id;
      if (wanted && !map.getLayer(id)) this.addRaster(map, id, raster, runtime.rasterUrl);
      showLayer(map, id, wanted);
      if (wanted && map.getLayer(id)) map.setPaintProperty(id, "raster-opacity", relief ? opacity * 0.6 : opacity);
    }

    // The rasters are rectangles; only Tunisia is shown while one is on.
    const raster = state.relief || !["", "congestion", "ins"].includes(state.surface);
    if (raster && !map.getSource("territory-mask")) {
      map.addSource("territory-mask", { type: "geojson", data: `${runtime.apiUrl}/v1/evidence/tunisia-mask` });
      map.addLayer({ id: "territory-mask", type: "fill", source: "territory-mask", paint: { "fill-color": "#EEEEEE" } }, map.getLayer("governorate-fill") ? "governorate-fill" : "anchor-lines");
    }
    showLayer(map, "territory-mask", raster);

    // Population dots
    if (state.population && this.dots && !map.getSource("population")) {
      const { tile_url, min_zoom } = this.dots;
      // The map worker needs a full address, while the server gives a path.
      const url = tile_url.startsWith("/") ? window.location.origin + tile_url : tile_url;
      map.addSource("population", { type: "vector", tiles: [url], minzoom: min_zoom, maxzoom: 14 });
      for (const { id, min, max, people } of DOTS) {
        map.addLayer({
          id, type: "circle", source: "population", "source-layer": "population-dots-v1", minzoom: min, maxzoom: max,
          filter: ["==", ["%", ["get", "ordinal"], people / 100], 0],
          paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 6, 1.2, 14, 2.4], "circle-color": "#085EBD" },
        }, "anchor-lines");
      }
    }
    DOTS.forEach(({ id }) => {
      showLayer(map, id, state.population);
      if (map.getLayer(id)) map.setPaintProperty(id, "circle-opacity", opacity);
    });

    // Roads
    if (state.roads && this.roads && !map.getLayer(ROAD_LINE_LAYER_IDS[0])) installRoadLayers(map, this.roads, runtime.martinUrl);
    setRoadVisibility(map, state.roads);
    if (state.roads) {
      [...ROAD_LINE_LAYER_IDS, ...ROAD_CASING_LAYER_IDS].forEach((id) => { if (map.getLayer(id)) map.setPaintProperty(id, "line-opacity", opacity); });
      ROAD_LABEL_LAYER_IDS.forEach((id) => { if (map.getLayer(id)) map.setPaintProperty(id, "text-opacity", opacity); });
    }

    this.onBuildings();
    this.renderLegend();
  }

  private addRaster(map: MapLibreMap, id: string, raster: RasterEvidenceSummary, rasterUrl: string) {
    const [minzoom, maxzoom] = raster.display_zoom_range ?? [0, 16];
    const stackConfig = { ...(RASTER_STACK_CONFIG[raster.overlay_id] ?? { defaultOpacity: 0.7 }), minzoom, maxzoom: Math.max(maxzoom, 18), beforeId: "anchor-ins-thematic" };
    const kind = CLASSES[raster.overlay_id] ? "categorical" : "continuous";
    const request = resolveRasterTileRequest(raster.overlay_id, { name: raster.name, legend: { kind } }, stackConfig, raster, true);
    if (!request.ok) {
      this.host.notify("This layer has no valid colours on the server.", "error");
      return;
    }
    addRasterOverlay(map, {
      id, sourceId: `${id}--source`, stackConfig, preparedMaxZoom: request.preparedMaxZoom, opacity: 1,
      tileUrl: `${rasterUrl}/cog/tiles/WebMercatorQuad/{z}/{x}/{y}.png?artifact=${request.artifactId}${request.queryParams}`,
    });
  }

  /** A line about the area clicked or hovered: the INS value, when there is one. */
  indicatorFor(code: string): string | null {
    const ins = this.state.surface === "ins" ? this.values.get(this.state.indicator) : undefined;
    if (!ins || !hasInsValue(ins.values, code)) return null;
    const bare = code.replace(/^TN/, "");
    return `${insLabel(ins.indicator.label)}: ${insValue(ins.values[bare] ?? ins.values[`TN${bare}`], ins.unit)}`;
  }

  names(): string[] {
    const { state } = this;
    const surface = byId<HTMLSelectElement>("context-surface").selectedOptions[0];
    return [
      ...(state.surface ? [state.surface === "ins" ? byId<HTMLSelectElement>("context-indicator").selectedOptions[0]?.textContent ?? "Census" : surface?.textContent ?? ""] : []),
      ...(state.population ? ["Population dots"] : []),
      ...(state.roads ? ["Roads"] : []),
      ...(state.buildings ? ["Buildings"] : []),
      ...(state.relief ? ["Relief shading"] : []),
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
      sections.push(section(`Congested cells per ${rateLevel(zoom)}`, list(...RATE_STEPS.map((s) => swatch(s.color, s.label)))));
    } else if (state.surface === "ins") {
      const ins = this.values.get(state.indicator);
      if (ins) {
        const palette = INS_PALETTES[ins.indicator.id];
        const steps = ins.legend_breaks.map((b, i) => swatch(palette?.[i] ?? b.color, b.max === null ? `${insValue(b.min, ins.unit)} and more` : `${insValue(b.min, ins.unit)} to ${insValue(b.max, ins.unit)}`));
        const tooFar = ins.source_admin_level !== "governorate" && zoom < 5;
        sections.push(section(insLabel(ins.indicator.label), list(...steps), note(tooFar ? "Zoom in to see this layer." : `INS ${ins.reference_year}, per ${ins.source_admin_level}`)));
      } else sections.push(section("Census indicator", note(this.loadError || "Loading…")));
    } else if (state.surface) {
      const raster = this.rasters.find((r) => r.artifact_id === state.surface);
      if (raster) sections.push(section(RASTER_NAMES[rasterKey(raster)] ?? raster.name, zoom < (raster.display_zoom_range?.[0] ?? 0) ? note("Zoom in to see this layer.") : null, ...this.rasterLegend(raster, swatch, list)));
    }
    const extras: Node[] = [];
    if (state.population) extras.push(swatch("#085EBD", zoom < (this.dots?.min_zoom ?? 0) ? "Population (zoom in)" : `1 dot = ${DOTS.find((d) => zoom < d.max)?.people.toLocaleString("en-US")} people`, "legend-dot"));
    if (state.roads) extras.push(swatch("#EA580C", "Motorway", "legend-line"), swatch("#FBBF24", "Main road", "legend-line"), swatch("#94A3B8", "Other road", "legend-line"));
    if (state.buildings) extras.push(swatch("#8C8C8C", zoom < 15 ? "Buildings (zoom in)" : "Building"));
    if (extras.length) sections.push(section("Context", list(...extras)));
    byId("context-legend").replaceChildren(...sections);
  }

  private rasterLegend(raster: RasterEvidenceSummary, swatch: (c: string, l: string) => Node, list: (...n: Node[]) => HTMLElement): Node[] {
    const render = raster.render_metadata as { colormap?: Record<string, string> | Array<[[number, number], string | number[]]> | null; colormap_name?: string | null; rescale?: number[] | null } | null;
    const classes = CLASSES[raster.overlay_id];
    if (classes && render?.colormap && !Array.isArray(render.colormap)) {
      const colors = render.colormap;
      return [list(...Object.keys(classes).filter((k) => colors[k]).map((k) => swatch(colors[k], classes[k])))];
    }
    const steps = Array.isArray(render?.colormap)
      ? render.colormap.filter(([, c]) => typeof c === "string").map(([, c]) => c as string)
      : RAMPS[render?.colormap_name ?? ""] ?? RAMPS.blues;
    const range = Array.isArray(render?.colormap) ? [0, render.colormap[render.colormap.length - 1][0][0]] : render?.rescale ?? [0, 1];
    const unit = { elevation_m: " m", slope_degrees: "°", local_relief_m: " m", riley_tri_m: " m" }[rasterKey(raster)] ?? "";
    return [
      h("div", { class: "legend-ramp" }, ...steps.map((c) => h("span", { style: `background:${c}` }))),
      h("div", { class: "gradient-labels" }, h("span", {}, `${range[0]}${unit}`), h("span", {}, `${range[1]}${unit}`)),
    ];
  }
}
