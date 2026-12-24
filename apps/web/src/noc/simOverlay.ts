// After a simulation: the target and the affected neighbours on the map, each
// with its load before and after.
import { LngLatBounds, type Map as MapLibreMap } from "maplibre-gl";
import type { ConsoleSimResult } from "./consoleData";
import { byId, h, setGeoJson, type ConsoleHost } from "./host";
import { mapStatus } from "./panels";
import { percent, plural, t } from "./text";
import { dimNetwork, networkWedge } from "./networkLayers";

/** Beyond this the labels cover each other. */
const MAX_SECTORS = 12;

export interface SimCell {
  key: string;
  target: boolean;
  before: number;
  /** The middle of `range` when only a range is known. */
  after: number;
  range?: [number, number];
}

export function simCells(cellKey: string, result: ConsoleSimResult): SimCell[] {
  const range = result.loadRange;
  const after = range ? (range[0] + range[1]) / 2 : result.after.load;
  const target: SimCell[] = result.before.load === null || after === null ? [] : [{ key: cellKey, target: true, before: result.before.load, after, ...(range ? { range } : {}) }];
  return [...target, ...result.affected.map((c) => ({ key: c.name, target: false, before: c.before, after: c.after, ...(c.range ? { range: c.range } : {}) }))];
}

export function loadChange(c: Pick<SimCell, "before" | "after" | "range">): string {
  const [low, high] = (c.range ?? [c.after, c.after]).map((load) => percent(load));
  return t("{0} to {1}", percent(c.before), low === high ? low : `${low.replace(/\s*%$/, "")}–${high}`);
}

/** What the banner says about the cells around. */
export function affectedText(action: string, count: number): string {
  if (action === "interband_balancing") return t("Load of this cell, before to after. The other bands of the sector are listed in the result.");
  return count ? plural(count, "{0} neighbor affected. Load before to after, largest change per sector.", "{0} neighbors affected. Load before to after, largest change per sector.") : t("No neighbor affected.");
}

const LOAD_UP = "#CD3C14";
const LOAD_DOWN = "#228722";

/** These colours show the change in load, not the status colours of the legend. */
const changeKey = (color: string, label: string) => h("span", { class: "sim-key" }, h("span", { class: "legend-color", style: `background:${color}` }), label);

export class SimOverlay {
  private shown: { title: string; cells: SimCell[] } | null = null;

  constructor(private readonly host: ConsoleHost) {
    host.map.on("moveend", () => this.draw());
  }

  show(cellKey: string, title: string, result: ConsoleSimResult) {
    const cells = simCells(cellKey, result);
    if (!cells.length) return this.clear();
    this.shown = { title, cells };
    dimNetwork(this.host.map, true);
    this.draw();
    const at = new Map(this.host.cells().map((c) => [c.key, c]));
    const bounds = new LngLatBounds();
    cells.forEach(({ key }) => { const c = at.get(key); if (c) bounds.extend([c.lon, c.lat]); });
    const area = this.host.map.getContainer();
    const panel = byId("cell-info-panel");
    const right = panel.classList.contains("hidden") ? 70 : panel.offsetWidth + 40;
    if (!bounds.isEmpty()) this.host.map.fitBounds(bounds, { padding: { top: 150, bottom: 60, left: 60, right: Math.min(right, area.clientWidth / 2) }, maxZoom: 15 });
    const neighbours = cells.filter((c) => !c.target).length;
    mapStatus(
      "simulation",
      h("strong", {}, t("Simulated: {0}", title)),
      h("span", {}, affectedText(result.action, neighbours)),
      changeKey(LOAD_UP, t("Load goes up")),
      changeKey(LOAD_DOWN, t("Load goes down")),
      h("button", { type: "button", class: "link-btn", onclick: () => this.clear() }, t("Clear")),
    );
  }

  clear() {
    if (!this.shown) return;
    this.shown = null;
    dimNetwork(this.host.map, false);
    mapStatus("simulation");
    this.draw();
  }

  install(map: MapLibreMap) {
    if (map.getSource("sim-cells")) return;
    setGeoJson(map, "sim-cells", []);
    const color = ["match", ["get", "change"], "up", LOAD_UP, "down", LOAD_DOWN, "#595959"] as never;
    map.addLayer({ id: "sim-fill", type: "fill", source: "sim-cells", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": color, "fill-opacity": 0.35 } });
    map.addLayer({ id: "sim-line", type: "line", source: "sim-cells", filter: ["==", ["geometry-type"], "Polygon"], paint: { "line-color": ["case", ["get", "target"], "#000000", color] as never, "line-width": ["case", ["get", "target"], 3, 2] } });
    map.addLayer({
      id: "sim-label", type: "symbol", source: "sim-cells", filter: ["==", ["geometry-type"], "Point"],
      layout: { "text-field": ["get", "label"], "text-font": ["Noto Sans Medium"], "text-size": 13, "text-variable-anchor": ["center", "top", "bottom", "left", "right"], "text-radial-offset": 0.6, "symbol-sort-key": ["case", ["get", "target"], 0, 1] },
      paint: { "text-color": "#000000", "text-halo-color": "#ffffff", "text-halo-width": 2.5 },
    });
    if (this.shown) dimNetwork(this.host.map, true);
    this.draw();
  }

  private draw() {
    const { map } = this.host;
    if (!map.getSource("sim-cells")) return;
    const at = new Map(this.shown ? this.host.cells().map((c) => [c.key, c]) : []);
    // Bands of one sector share a wedge: the target, else the largest change, stands for it.
    const drawn = new Set<string>();
    const features = (this.shown?.cells ?? []).flatMap((c): GeoJSON.Feature[] => {
      const shape = at.has(c.key) && drawn.size <= MAX_SECTORS ? networkWedge(c.key, map.getZoom(), 1.25) : null;
      if (!shape || drawn.has(shape.sector)) return [];
      drawn.add(shape.sector);
      const delta = c.after - c.before;
      const properties = { target: c.target, change: Math.abs(delta) < 0.05 ? "same" : delta > 0 ? "up" : "down", label: loadChange(c) };
      return [
        { type: "Feature", properties, geometry: { type: "Polygon", coordinates: [shape.ring] } },
        { type: "Feature", properties, geometry: { type: "Point", coordinates: shape.middle } },
      ];
    });
    setGeoJson(map, "sim-cells", features);
  }
}
