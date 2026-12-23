// Puts the map functions together. console.js calls `install` after every
// basemap change and hands over the clicks that did not hit a cell.
import type { MapMouseEvent } from "maplibre-gl";
import { captureMapPng, downloadBlob, ENGLISH_EXPORT_LABELS } from "../workspace/mapExport";
import { Areas } from "./areas";
import type { ConsoleSimResult } from "./consoleData";
import { ContextLayers } from "./contextLayers";
import { CellHistory } from "./history";
import { byId, type ConsoleHost } from "./host";
import { MapMenu } from "./mapMenu";
import { closePopovers, installPopover } from "./panels";
import { SavedViews } from "./savedViews";
import { SearchBox } from "./search";
import { SimOverlay } from "./simOverlay";
import { MapTools } from "./tools";
import { View3d } from "./view3d";
import { WorklistDialog } from "./worklistDialog";

export interface Workbench {
  install(): void;
  /** True when a tool used the click, so the map must not select anything. */
  toolClick(e: MapMouseEvent): boolean;
  areaClick(e: MapMouseEvent): void;
  toolActive(): boolean;
  /** Closes what is on top of the map; false when nothing was open. */
  escape(): boolean;
  finishTool(): void;
  set3d(on: boolean): void;
  is3d(): boolean;
  cellSelected(key: string | null): void;
  simulated(cell: string, title: string, result: ConsoleSimResult): void;
  clearSimulation(): void;
  dataChanged(): void;
  datasetChanged(): void;
}

/** Bottom to top: rasters, area colours, roads, then lines and the network. */
function addAnchors(host: ConsoleHost) {
  const { map } = host;
  if (map.getLayer("anchor-lines")) return;
  const anchor = (id: string, before?: string) => map.addLayer({ id, type: "background", layout: { visibility: "none" } }, before);
  // Surfaces go under the names of the basemap, so that they stay readable.
  const names = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
  anchor("anchor-ins-thematic", names);
  anchor("anchor-admin", names);
  anchor("anchor-lines");
}

export function createWorkbench(host: ConsoleHost): Workbench {
  const { map } = host;
  const areas = new Areas(host);
  const context = new ContextLayers(host, areas);
  const view3d = new View3d(host, context);
  const tools = new MapTools(host);
  const menu = new MapMenu(host, (at) => tools.start("distance", at));
  const history = new CellHistory(host);
  const overlay = new SimOverlay(host);
  const worklist = new WorklistDialog(host, areas);
  let selected: string | null = null;

  context.onBuildings = () => view3d.sync();
  areas.onList = () => worklist.open("all");
  areas.onClearSelection = () => tools.clear();
  tools.onSelect = (cells, label) => {
    byId("sidebar-left").classList.remove("collapsed");
    byId("sidebar-left").scrollTo({ top: 0 });
    areas.select(label, new Set(cells.map((c) => c.key)));
  };
  new SearchBox(host, areas, (at) => {
    map.once("moveend", () => {
      const { x, y } = map.project(at);
      menu.open(at, x, y);
    });
    map.flyTo({ center: at, zoom: Math.max(map.getZoom(), 14) });
  });

  let viewRequest = 0;
  const views = new SavedViews(
    host,
    () => ({ context: { ...context.state }, boundaries: areas.mode, area: areas.scope.kind === "area" ? areas.scope.unit.code : null }),
    async (view) => {
      // A second view can be opened while the first one loads: the last one wins.
      const request = ++viewRequest;
      overlay.clear();
      view3d.set(view.console.view3d, false);
      await host.applyView(view.console);
      if (request !== viewRequest) return;
      byId<HTMLSelectElement>("boundary-mode").value = view.boundaries;
      areas.setMode(view.boundaries);
      await context.set(view.context);
      if (request !== viewRequest) return;
      if (view.area) await areas.open(view.area, false);
      else areas.reset();
      if (request !== viewRequest) return;
      map.flyTo({ ...view.camera, essential: true });
    },
  );

  installPopover("tool-measure", "measure-popover");
  installPopover("tool-select", "select-popover");
  installPopover("tool-views", "views-popover", () => views.refresh());
  byId("tool-image").addEventListener("click", () => void exportImage());

  async function exportImage() {
    try {
      const confidential = !host.api.synthetic;
      const { basemap, viz } = host.view();
      const blob = await captureMapPng(map, {
        title: `NetVision, ${host.dayLabel()}, ${areas.label()}`,
        activeLayers: [byId<HTMLSelectElement>("basemap-select").selectedOptions[0]?.textContent ?? basemap, viz === "heatmap" ? "Load heatmap" : "Site and sector status", ...context.names()],
        filters: [`${host.filteredCells().length.toLocaleString("en-US")} of ${host.cells().length.toLocaleString("en-US")} cells shown`],
        provenance: host.api.synthetic ? "Synthetic data" : "Orange Tunisia network data",
        confidential,
      }, ENGLISH_EXPORT_LABELS);
      downloadBlob(blob, `netvision-map-${host.day()}${confidential ? "-CONFIDENTIAL" : ""}.png`);
      host.notify("Map image ready.", "success");
    } catch (err) {
      console.error("Map image failed:", err);
      host.notify("The map image could not be created. Try again once the map has finished loading.", "error");
    }
  }

  const install = () => {
    if (!map.getSource("cells")) return;
    addAnchors(host);
    if (!map.getSource("stage2-governorate")) areas.install(map, host.view().basemap === "territory");
    if (!map.getLayer("ins-governorate-fill")) context.install(map);
    overlay.install(map);
    tools.install(map);
    view3d.sync();
  };

  void areas.load().then(() => context.load()).then(() => {
    install();
    context.draw();
  });

  return {
    install,
    toolClick: (e) => {
      if (!tools.active) return false;
      tools.click(e);
      return true;
    },
    areaClick: (e) => void areas.click(e),
    toolActive: () => tools.active,
    escape: () => closePopovers() || menu.close() || tools.cancel(),
    finishTool: () => tools.finish(),
    set3d: (on) => view3d.set(on),
    is3d: () => view3d.on,
    cellSelected: (key) => {
      if (key !== selected) overlay.clear();
      selected = key;
      void history.show(key);
    },
    simulated: (cell, title, result) => overlay.show(cell, title, result),
    clearSimulation: () => overlay.clear(),
    dataChanged: () => {
      overlay.clear();
      areas.render();
      context.draw();
      history.refresh();
    },
    datasetChanged: () => {
      overlay.clear();
      areas.reset();
      void history.show(selected);
    },
  };
}
