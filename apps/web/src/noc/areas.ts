// Boundaries on the map and the area shown in the left panel: breadcrumb,
// drill-down, and the outline of the selected area.
import type { Map as MapLibreMap, MapMouseEvent } from "maplibre-gl";
import { addAdminLabelLevel, addNormalAdminLevel } from "../map/adminLayers";
import type { AdminLevel, AdminUnit } from "../types/admin";
import { AreaIndex, areaForClick, LEVEL_NAMES, type AreaPayload, type AreaUnit } from "./areaIndex";
import { byId, fetchJson, h, saveCsv, setGeoJson, showLayer, type ConsoleHost } from "./host";
import { recommendedName, byGain, cellsCsv, compact, worklist, WORKLIST_DEFAULT, type CellFacts } from "./network";
import { count, t } from "./text";

export type BoundaryMode = "auto" | AdminLevel | "none";

/** Lines per level: colour, width and the zoom from which each one is drawn. */
const LINES: Array<{ level: AdminLevel; from: number; color: string; width: number; sourceMax: number }> = [
  { level: "governorate", from: 0, color: "#333333", width: 1.1, sourceMax: 8 },
  { level: "delegation", from: 5, color: "#595959", width: 1, sourceMax: 11 },
  { level: "imada", from: 8, color: "#7A7A7A", width: 0.7, sourceMax: 14 },
];
const AUTO_FROM: Record<AdminLevel, number> = { governorate: 0, delegation: 8, imada: 11 };

interface Focus {
  geometry: GeoJSON.Geometry;
  context_geometry: GeoJSON.Geometry | null;
  territory: AdminUnit;
}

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
  private focus: Focus | null = null;
  private request = 0;

  constructor(private readonly host: ConsoleHost) {
    byId("scope-children").addEventListener("change", (e) => {
      const code = (e.target as HTMLSelectElement).value;
      if (code) void this.open(code);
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
      const payload = await fetchJson<AreaPayload>(`${this.host.runtime.apiUrl}/v1/v3/console/areas`);
      if (payload.available) this.index = new AreaIndex(payload);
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

  async open(code: string, fit = true) {
    const unit = this.available ? this.index?.units.get(code) : undefined;
    if (!unit) return;
    if (this.scope.kind === "selection") this.onClearSelection();
    this.scope = { kind: "area", unit };
    this.apply();
    byId("sidebar-left").scrollTo({ top: 0 });
    const request = ++this.request;
    try {
      const focus = await fetchJson<Focus>(`${this.host.runtime.apiUrl}/v1/admin/${encodeURIComponent(code)}/focus`);
      if (request !== this.request) return;
      this.focus = focus;
      this.drawFocus();
      const [w, s, e, n] = focus.territory.bbox;
      if (fit) this.host.map.fitBounds([w, s, e, n], { padding: { top: 100, right: 60, bottom: 50, left: 60 }, maxZoom: 14 });
    } catch (err) {
      if (request === this.request) this.host.notify(t("The outline of {0} could not be loaded: {1}", unit.name, (err as Error).message), "error");
    }
  }

  select(label: string, keys: Set<string>) {
    this.request++;
    this.focus = null;
    this.drawFocus();
    this.scope = { kind: "selection", label, keys };
    this.apply();
  }

  reset() {
    this.request++;
    if (this.scope.kind === "selection") this.onClearSelection();
    this.scope = { kind: "country" };
    this.focus = null;
    this.drawFocus();
    this.apply();
  }

  /** A click that hit no cell: open the area under it. */
  async click(e: MapMouseEvent) {
    if (!this.available || this.mode === "none") return;
    const request = ++this.request;
    try {
      const { lng, lat } = e.lngLat;
      const found = await fetchJson<{ results: AdminUnit[] }>(`${this.host.runtime.apiUrl}/v1/admin/coordinate?lon=${lng}&lat=${lat}`);
      if (request !== this.request) return;
      const code = areaForClick(found.results.map((u) => ({ code: u.code, level: u.admin_level })), this.scope.kind === "area" ? this.scope.unit : null);
      if (code) await this.open(code);
    } catch (err) {
      console.warn("Area lookup failed:", err);
    }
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
      ...trail.map((u, i) => crumb(u.name, i === trail.length - 1 ? null : () => void this.open(u.code))),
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
    byId("scope-actions").hidden = scope.kind === "country";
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
    const { martinUrl, apiUrl } = this.host.runtime;
    for (const { level, from, color, width, sourceMax } of LINES) {
      addNormalAdminLevel(map, martinUrl, level, from, 24, color, width, 0.75, "anchor-lines", false, sourceMax);
      map.setPaintProperty(`${level}-fill`, "fill-opacity", 0);
    }
    if (territory) {
      addAdminLabelLevel(map, apiUrl, "governorate", 0, 8, "anchor-lines");
      addAdminLabelLevel(map, apiUrl, "delegation", 8, 11, "anchor-lines");
      addAdminLabelLevel(map, apiUrl, "imada", 11, 24, "anchor-lines");
      LINES.forEach(({ level }) => showLayer(map, `${level}-label`, true));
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
    const part = (role: string, geometry: GeoJSON.Geometry | null): GeoJSON.Feature[] => (geometry ? [{ type: "Feature", properties: { role }, geometry }] : []);
    setGeoJson(map, "area-focus", this.focus ? [...part("outside", this.focus.context_geometry), ...part("area", this.focus.geometry)] : []);
  }
}
