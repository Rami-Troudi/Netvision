// Boundaries on the map and the area shown in the left panel: breadcrumb,
// drill-down, and the outline of the selected area.
import type { FilterSpecification, Map as MapLibreMap, MapMouseEvent } from "maplibre-gl";
import { mapFile } from "../map/basemaps";
import { AreaIndex, LEVEL_NAMES, type AdminLevel, type AreaFeature, type AreaUnit } from "./areaIndex";
import { byId, fetchJson, h, saveCsv, setGeoJson, showLayer, type ConsoleHost } from "./host";
import { recommendedName, byGain, cellsCsv, compact, worklist, WORKLIST_DEFAULT, type CellFacts } from "./network";
import { count, t } from "./text";

export type BoundaryMode = "auto" | AdminLevel | "none";

/** Lines per level: colour, width and the zoom from which each one is drawn. */
const LINES: Array<{ level: AdminLevel; from: number; color: string; width: number }> = [
  { level: "governorate", from: 0, color: "#333333", width: 1.1 },
  { level: "delegation", from: 5, color: "#595959", width: 1 },
  { level: "imada", from: 8, color: "#7A7A7A", width: 0.7 },
];
const AUTO_FROM: Record<AdminLevel, number> = { governorate: 0, delegation: 8, imada: 11 };

export type Scope =
  | { kind: "country" }
  | { kind: "area"; unit: AreaUnit }
  | { kind: "selection"; label: string; keys: Set<string> };

export class Areas {
  index: AreaIndex | null = null;
  scope: Scope = { kind: "country" };
  mode: BoundaryMode = "auto";
  onChange: () => void = () => {};
  onList: () => void = () => {};
  onClearSelection: () => void = () => {};

  constructor(private readonly host: ConsoleHost) {
    byId("scope-children").addEventListener("change", (e) => {
      const code = (e.target as HTMLSelectElement).value;
      if (code) this.open(code);
    });
    byId("scope-clear").addEventListener("click", () => this.reset());
    byId("scope-list").addEventListener("click", () => this.onList());
    byId("scope-export").addEventListener("click", () => {
      const cells = this.cells().sort(byGain);
      if (!cells.length) return host.notify(t("There is no cell to export here."));
      saveCsv(`netvision-${this.label().toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${host.day()}.csv`, cellsCsv(cells, host.day(), this.label()));
      host.notify(t("CSV export ready: {0} cells.", count(cells.length)), "success");
    });
    this.render();
  }

  async load() {
    try {
      const { features } = await fetchJson<{ features: AreaFeature[] }>(mapFile("areas.geojson"));
      this.index = new AreaIndex(features, this.host.sites());
    } catch (err) {
      console.warn("Boundaries unavailable:", err);
    }
    this.render();
  }

  get available() {
    return Boolean(this.index);
  }

  label(): string {
    const { scope } = this;
    return scope.kind === "country" ? t("All Tunisia") : scope.kind === "area" ? scope.unit.name : scope.label;
  }

  cells(): CellFacts[] {
    const all = this.host.cells();
    const { scope } = this;
    if (scope.kind === "area") return this.index?.cellsIn(scope.unit.code, all) ?? [];
    if (scope.kind === "selection") return all.filter((c) => scope.keys.has(c.key));
    return all;
  }

  open(code: string, fit = true) {
    const unit = this.index?.units.get(code);
    if (!unit) return;
    if (this.scope.kind === "selection") this.onClearSelection();
    this.scope = { kind: "area", unit };
    this.drawFocus();
    this.apply();
    byId("sidebar-left").scrollTo({ top: 0 });
    const box = this.index?.box(code);
    if (fit && box) this.host.map.fitBounds(box, { padding: { top: 100, right: 60, bottom: 50, left: 60 }, maxZoom: 14 });
  }

  select(label: string, keys: Set<string>) {
    this.scope = { kind: "selection", label, keys };
    this.drawFocus();
    this.apply();
  }

  reset() {
    if (this.scope.kind === "selection") this.onClearSelection();
    this.scope = { kind: "country" };
    this.drawFocus();
    this.apply();
  }

  /** A click that hit no cell: open the area under it, or leave the one that is open. */
  click(e: MapMouseEvent) {
    if (!this.index || this.mode === "none") return;
    const code = this.index.opened([e.lngLat.lng, e.lngLat.lat], this.scope.kind === "area" ? this.scope.unit : null);
    if (code) this.open(code);
    else this.leave();
  }

  /** Back to the whole country, where the map stands. False when no area was open. */
  leave(): boolean {
    if (this.scope.kind !== "area") return false;
    this.reset();
    return true;
  }

  private apply() {
    this.host.setScope(this.scope.kind === "country" ? null : new Set(this.cells().map((c) => c.key)));
    this.render();
    this.onChange();
  }

  render() {
    const { scope, index } = this;
    byId("scope-bar").hidden = !this.available && scope.kind !== "selection";
    byId("scope-nav").hidden = scope.kind === "country";
    const path = byId("scope-path");
    const trail = scope.kind === "area" && index ? index.path(scope.unit.code) : [];
    const crumb = (text: string, action: (() => void) | null) => h("li", {}, action
      ? h("button", { type: "button", onclick: action }, text)
      : h("span", { "aria-current": "true" }, text));
    path.replaceChildren(
      crumb(t("Tunisia"), () => { this.reset(); this.host.map.fitBounds([[7.4, 30.1], [11.7, 37.6]], { padding: { top: 100, right: 20, bottom: 20, left: 20 } }); }),
      ...trail.map((u, i) => crumb(u.name, i === trail.length - 1 ? null : () => this.open(u.code))),
      ...(scope.kind === "selection" ? [crumb(scope.label, null)] : []),
    );
    const children = scope.kind === "selection" || !this.available ? [] : index?.children(scope.kind === "area" ? scope.unit.code : null) ?? [];
    const select = byId<HTMLSelectElement>("scope-children");
    select.hidden = !children.length;
    // Filled again only for another area: a day that plays must not close the open list.
    const parent = scope.kind === "area" ? scope.unit.code : "country";
    if (children.length && (select.dataset.parent !== parent || select.value)) {
      select.dataset.parent = parent;
      select.replaceChildren(
        h("option", { value: "" }, scope.kind === "country" ? t("All Tunisia") : t("Go to {0}…", LEVEL_NAMES[children[0].level].toLowerCase())),
        ...children.map((u) => h("option", { value: u.code }, u.name)),
      );
    }
    byId("scope-actions").hidden = byId("scope-top").hidden = scope.kind === "country";
    if (scope.kind === "country") return;
    const top = worklist(this.cells(), WORKLIST_DEFAULT).slice(0, 3);
    byId("scope-top").replaceChildren(
      h("div", { class: "scope-top-title" }, top.length ? t("Treat first") : t("No cell needs an action here.")),
      ...top.map((c) => h("button", { type: "button", class: "scope-cell", onclick: () => this.host.selectCell(c.key) },
        h("span", { class: "scope-cell-name" }, c.key),
        h("span", {}, t("{0}, +{1} users, +{2} GB / month", recommendedName(c.rec), compact(c.rec?.recovered_users_month), compact(c.rec?.recovered_gb_month))))),
    );
  }

  /** Runs after each basemap change. */
  install(map: MapLibreMap, territory: boolean) {
    if (!this.index) return;
    map.addSource("areas", { type: "geojson", data: mapFile("areas.geojson") });
    for (const { level, from, color, width } of LINES) {
      const filter: FilterSpecification = ["==", ["get", "level"], level];
      map.addLayer({ id: `${level}-color`, type: "fill", source: "areas", filter, layout: { visibility: "none" }, paint: { "fill-outline-color": "#999999" } }, "anchor-surfaces");
      map.addLayer({ id: `${level}-line`, type: "line", source: "areas", filter, minzoom: from, layout: { visibility: "none" }, paint: { "line-color": color, "line-width": width, "line-opacity": 0.75 } }, "anchor-lines");
    }
    if (territory) {
      setGeoJson(map, "area-names", [...this.index.units.values()].map(({ name, level, label }) => ({ type: "Feature", properties: { name, level }, geometry: { type: "Point", coordinates: label } })));
      LINES.forEach(({ level }, i) => map.addLayer({
        id: `${level}-name`, type: "symbol", source: "area-names", filter: ["==", ["get", "level"], level],
        minzoom: AUTO_FROM[level], maxzoom: LINES[i + 1] ? AUTO_FROM[LINES[i + 1].level] : 24,
        layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"], "text-size": 12, "text-max-width": 9 },
        paint: { "text-color": "#333333", "text-halo-color": "#ffffff", "text-halo-width": 1.5 },
      }, "anchor-lines"));
    }
    setGeoJson(map, "area-focus", []);
    map.addLayer({ id: "area-focus-outside", type: "fill", source: "area-focus", filter: ["==", ["get", "role"], "outside"], paint: { "fill-color": "#ffffff", "fill-opacity": 0.6 } }, "anchor-lines");
    map.addLayer({ id: "area-focus-line", type: "line", source: "area-focus", filter: ["==", ["get", "role"], "area"], paint: { "line-color": "#000000", "line-width": 3 } }, "anchor-lines");
    this.setMode(this.mode);
    this.drawFocus();
  }

  setMode(mode: BoundaryMode) {
    this.mode = mode;
    const { map } = this.host;
    for (const { level, from } of LINES) {
      if (!map.getLayer(`${level}-line`)) continue;
      showLayer(map, `${level}-line`, mode === "auto" || mode === level);
      map.setLayerZoomRange(`${level}-line`, mode === "auto" ? AUTO_FROM[level] : from, 24);
    }
  }

  private drawFocus() {
    const { map } = this.host;
    if (!map.getSource("area-focus")) return;
    setGeoJson(map, "area-focus", this.scope.kind === "area" && this.index ? this.index.focus(this.scope.unit.code) : []);
  }
}
