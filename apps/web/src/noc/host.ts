// What the console gives to its map workbench, and small DOM helpers.
import type { Map as MapLibreMap } from "maplibre-gl";
import type { RuntimeConfig } from "../config";
import type { ConsoleData } from "./consoleData";
import type { CellFacts } from "./network";

export type Basemap = "streets" | "satellite" | "territory";

/** The view settings the console owns, for saved views. */
export interface ConsoleView {
  basemap: Basemap;
  view3d: boolean;
  viz: "sectors" | "heatmap";
  layers: Record<string, boolean>;
  filters: unknown;
  day: string;
}

export interface ConsoleHost {
  runtime: RuntimeConfig;
  api: ConsoleData;
  map: MapLibreMap;
  /** Every cell of the network on the day shown. */
  cells(): CellFacts[];
  /** Same cells after the filters of the right panel: what the map shows. */
  filteredCells(): CellFacts[];
  /** Limits the left panel to these cells; null is the whole network. */
  setScope(keys: Set<string> | null): void;
  selectCell(key: string, fly?: boolean): void;
  showSite(site: string): void;
  selectedCell(): string | null;
  day(): string;
  dayLabel(): string;
  imported(): boolean;
  sites(): Array<{ id: string; name: string; place: string; lon: number; lat: number }>;
  view(): ConsoleView;
  applyView(view: ConsoleView): Promise<void>;
  openDialog(id: string): void;
  closeDialog(id: string): void;
  notify(message: string, type?: "info" | "success" | "error"): void;
}

export const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

type Child = Node | string | null | false | undefined;
type Props = Record<string, unknown> & { class?: string; onclick?: (e: MouseEvent) => void };

/** Creates an element; text children are always escaped by the DOM. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (name === "class") el.className = String(value);
    else if (name.startsWith("on") && typeof value === "function") el.addEventListener(name.slice(2), value as EventListener);
    else el.setAttribute(name, value === true ? "" : String(value));
  }
  el.append(...children.filter((c): c is Node | string => Boolean(c)));
  return el;
}

export const icon = (name: string) => h("span", { class: "icon" }, name);

export function saveFile(name: string, content: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  h("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export const saveCsv = (name: string, csv: string) => saveFile(name, `\uFEFF${csv}`, "text/csv;charset=utf-8");

/** Sources and layers come back after a basemap change, so both are replaced by id. */
export function setGeoJson(map: MapLibreMap, id: string, features: GeoJSON.Feature[]) {
  const data: GeoJSON.FeatureCollection = { type: "FeatureCollection", features };
  const source = map.getSource(id) as { setData?: (d: GeoJSON.FeatureCollection) => void } | undefined;
  if (source?.setData) source.setData(data);
  else map.addSource(id, { type: "geojson", data });
}

export function showLayer(map: MapLibreMap, id: string, visible: boolean) {
  if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
}

export async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}
