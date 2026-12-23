// Views kept in this browser: camera, basemap, layers, filters, day and area.
import type { BoundaryMode } from "./areas";
import type { ContextState } from "./contextLayers";
import { byId, h, icon, type ConsoleHost, type ConsoleView } from "./host";
import { closePopovers } from "./panels";
import { t } from "./text";

const KEY = "netvision.saved-views.v1";
const LIMIT = 30;

export interface SavedView {
  name: string;
  camera: { center: [number, number]; zoom: number; bearing: number; pitch: number };
  console: ConsoleView;
  context: ContextState;
  boundaries: BoundaryMode;
  area: string | null;
}

/** Reads the stored list; anything damaged is dropped rather than half applied. */
export function parseViews(raw: string | null): SavedView[] {
  try {
    const list: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(list)) return [];
    return (list as Array<Partial<SavedView> | null>).filter((v): v is SavedView =>
      typeof v?.name === "string" && Array.isArray(v.camera?.center) && v.camera.center.length === 2
      && [...v.camera.center, v.camera.zoom].every(Number.isFinite) && Boolean(v.console && v.context));
  } catch {
    return [];
  }
}

/** Same name replaces the older view; the newest is first. */
export const withView = (views: SavedView[], view: SavedView) => [view, ...views.filter((v) => v.name !== view.name)].slice(0, LIMIT);

export class SavedViews {
  private views: SavedView[] = [];

  constructor(
    private readonly host: ConsoleHost,
    private readonly read: () => Pick<SavedView, "context" | "boundaries" | "area">,
    private readonly apply: (view: SavedView) => Promise<void>,
  ) {
    byId("view-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const input = byId<HTMLInputElement>("view-name");
      const name = input.value.trim();
      if (!name) return input.focus();
      const { map } = host;
      const { lng, lat } = map.getCenter();
      const camera = { center: [lng, lat] as [number, number], zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() };
      if (this.store(withView(this.views, { name, camera, console: host.view(), ...read() }))) host.notify(t("View “{0}” saved in this browser.", name), "success");
      input.value = "";
    });
  }

  /** Called when the popover opens: another tab may have changed the list. */
  refresh() {
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(KEY);
    } catch {
      // Storage blocked: the list is simply empty.
    }
    this.views = parseViews(raw);
    this.render();
  }

  private store(views: SavedView[]): boolean {
    try {
      localStorage.setItem(KEY, JSON.stringify(views));
    } catch {
      this.host.notify(t("This browser does not allow saving views."), "error");
      return false;
    }
    this.views = views;
    this.render();
    return true;
  }

  private render() {
    byId("view-list").replaceChildren(...(this.views.length ? this.views.map((view) => h("div", { class: "view-row" },
      h("button", { type: "button", class: "menu-item", onclick: () => void this.open(view) }, view.name),
      h("button", { type: "button", class: "view-delete", title: t("Delete {0}", view.name), "aria-label": t("Delete {0}", view.name), onclick: () => { this.store(this.views.filter((v) => v !== view)); byId("view-name").focus(); } }, icon("close")),
    )) : [h("div", { class: "menu-note" }, t("No saved view yet."))]));
  }

  private async open(view: SavedView) {
    closePopovers();
    try {
      await this.apply(view);
    } catch (err) {
      this.host.notify(t("The view could not be opened: {0}", (err as Error).message), "error");
    }
  }
}
