// Measure a distance or an area, and select cells by rectangle, polygon or
// radius. The shape stays on the map until it is cleared.
import type { Map as MapLibreMap, MapMouseEvent } from "maplibre-gl";
import { distanceMeters, formatArea, formatDistance, pathDistanceMeters, polygonAreaSquareMeters } from "../map/spatialMath";
import { insideRing, shapeRing, type LngLat, type SelectShape } from "./geo";
import { byId, h, setGeoJson, type ConsoleHost } from "./host";
import { closePopovers, mapStatus } from "./panels";
import { plural, t } from "./text";
import type { CellFacts } from "./network";

export type Tool = "distance" | "area" | SelectShape;

const HELP: Record<Tool, string> = {
  distance: t("Click each point. Double-click or Enter to finish."),
  area: t("Click each corner. Double-click or Enter to finish."),
  rectangle: t("Click two opposite corners."),
  polygon: t("Click each corner. Double-click or Enter to finish."),
  radius: t("Click the center, then the edge."),
};
const isSelect = (tool: Tool): tool is SelectShape => tool === "rectangle" || tool === "polygon" || tool === "radius";

export function reading(tool: Tool, points: LngLat[]): string {
  if (tool === "distance") return points.length > 1 ? formatDistance(pathDistanceMeters(points)) : "";
  if (tool === "area") return points.length > 2 ? t("{0}, perimeter {1}", formatArea(polygonAreaSquareMeters(points)), formatDistance(pathDistanceMeters([...points, points[0]]))) : "";
  if (tool === "radius") return points.length > 1 ? t("Radius {0}", formatDistance(distanceMeters(points[0], points[1]))) : "";
  return "";
}

export class MapTools {
  onSelect: (cells: CellFacts[], label: string) => void = () => {};
  private tool: Tool | null = null;
  private drawing = false;
  private points: LngLat[] = [];
  private cursor: LngLat | null = null;

  constructor(private readonly host: ConsoleHost) {
    document.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((button) =>
      button.addEventListener("click", () => {
        closePopovers();
        this.start(button.dataset.tool as Tool);
      }));
    const { map } = host;
    map.on("mousemove", (e) => {
      if (!this.drawing || !this.points.length) return;
      this.cursor = e.lngLat.toArray();
      this.draw();
    });
    map.on("dblclick", (e) => {
      if (!this.drawing) return;
      e.preventDefault();
      this.finish();
    });
  }

  get active() {
    return this.drawing;
  }

  start(tool: Tool, from?: LngLat) {
    this.clear();
    this.tool = tool;
    this.drawing = true;
    this.points = from ? [from] : [];
    this.host.map.getCanvas().style.cursor = "crosshair";
    byId(isSelect(tool) ? "tool-select" : "tool-measure").classList.add("active");
    this.draw();
  }

  click(e: MapMouseEvent) {
    if (!this.drawing || !this.tool) return;
    const at = e.lngLat.toArray();
    const last = this.points[this.points.length - 1];
    // The second click of a double click lands on the same point.
    if (last && this.host.map.project(last).dist(e.point) < 4) return;
    this.points.push(at);
    if ((this.tool === "rectangle" || this.tool === "radius") && this.points.length === 2) this.finish();
    else this.draw();
  }

  finish() {
    const { tool } = this;
    if (!this.drawing || !tool) return;
    const enough = tool === "distance" || tool === "rectangle" || tool === "radius" ? 2 : 3;
    if (this.points.length < enough) return this.host.notify(t("Add at least {0} points first.", enough));
    this.drawing = false;
    this.cursor = null;
    this.host.map.getCanvas().style.cursor = "";
    this.draw();
    if (!isSelect(tool)) return;
    const ring = shapeRing(tool, this.points);
    const cells = ring ? insideRing(this.host.filteredCells(), ring) : [];
    if (!cells.length) {
      this.clear();
      this.host.notify(t("No visible cell inside this shape."));
      return;
    }
    this.onSelect(cells, plural(cells.length, "Selection: {0} cell", "Selection: {0} cells"));
  }

  /** True when there was something to cancel. */
  cancel(): boolean {
    const had = this.drawing;
    if (had) this.clear();
    return had;
  }

  clear() {
    this.tool = null;
    this.drawing = false;
    this.points = [];
    this.cursor = null;
    this.host.map.getCanvas().style.cursor = "";
    document.querySelectorAll("#tool-measure, #tool-select").forEach((b) => b.classList.remove("active"));
    this.draw();
  }

  install(map: MapLibreMap) {
    if (map.getSource("tool-shape")) return;
    setGeoJson(map, "tool-shape", []);
    map.addLayer({ id: "tool-fill", type: "fill", source: "tool-shape", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": "#ff7900", "fill-opacity": 0.12 } });
    map.addLayer({ id: "tool-casing", type: "line", source: "tool-shape", filter: ["!=", ["geometry-type"], "Point"], paint: { "line-color": "#ffffff", "line-width": 5 } });
    map.addLayer({ id: "tool-line", type: "line", source: "tool-shape", filter: ["!=", ["geometry-type"], "Point"], paint: { "line-color": "#000000", "line-width": 2 } });
    map.addLayer({ id: "tool-points", type: "circle", source: "tool-shape", filter: ["==", ["geometry-type"], "Point"], paint: { "circle-radius": 4, "circle-color": "#ff7900", "circle-stroke-color": "#000000", "circle-stroke-width": 2 } });
    this.draw();
  }

  private draw() {
    const { tool, host: { map } } = this;
    const points = this.cursor ? [...this.points, this.cursor] : this.points;
    if (map.getSource("tool-shape")) {
      const ring = tool === "area" ? shapeRing("polygon", points) : tool && isSelect(tool) ? shapeRing(tool, points) : null;
      const features: GeoJSON.Feature[] = this.points.map((p) => ({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: p } }));
      if (ring) features.unshift({ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [ring] } });
      else if (points.length > 1) features.unshift({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: points } });
      setGeoJson(map, "tool-shape", features);
    }
    if (!tool || (isSelect(tool) && !this.drawing)) return mapStatus("tool");
    const value = reading(tool, points);
    mapStatus(
      "tool",
      h("strong", {}, value || (isSelect(tool) ? t("Select cells") : t("Measure"))),
      ...(this.drawing ? [h("span", {}, HELP[tool])] : []),
      h("button", { type: "button", class: "link-btn", onclick: () => this.clear() }, this.drawing ? t("Cancel") : t("Clear")),
    );
  }
}
