// Right-click menu of the map: coordinates, nearest sites, measure from here.
import type { MapMouseEvent } from "maplibre-gl";
import { formatDistance } from "../map/spatialMath";
import { nearest, type LngLat } from "./geo";
import { byId, h, type ConsoleHost } from "./host";
import { t } from "./text";

export class MapMenu {
  private readonly menu = byId("map-menu");

  constructor(private readonly host: ConsoleHost, private readonly measureFrom: (at: LngLat) => void) {
    const { map } = host;
    map.on("contextmenu", (e: MapMouseEvent) => {
      e.preventDefault();
      this.open(e.lngLat.toArray(), e.point.x, e.point.y);
    });
    map.on("movestart", () => this.close());
    document.addEventListener("pointerdown", (e) => {
      if (!this.menu.contains(e.target as Node)) this.close();
    });
    this.menu.addEventListener("keydown", (e) => {
      const items = [...this.menu.querySelectorAll("button")];
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      items[(items.indexOf(document.activeElement as HTMLButtonElement) + step + items.length) % items.length].focus();
    });
  }

  close(): boolean {
    const open = !this.menu.hidden;
    if (open && this.menu.contains(document.activeElement)) this.host.map.getCanvas().focus();
    this.menu.hidden = true;
    return open;
  }

  /** Also opened by the search on typed coordinates. */
  open(at: LngLat, x: number, y: number) {
    const text = `${at[1].toFixed(5)}, ${at[0].toFixed(5)}`;
    const item = (label: string, run: () => void, detail = "") =>
      h("button", { type: "button", class: "menu-item", role: "menuitem", onclick: () => { this.close(); run(); } }, h("span", {}, label), detail && h("span", { class: "menu-detail" }, detail));
    this.menu.replaceChildren(
      item(t("Copy coordinates"), () => void this.copy(text), text),
      item(t("Measure from here"), () => this.measureFrom(at)),
      h("div", { class: "menu-title" }, t("Nearest sites")),
      ...nearest(this.host.sites(), at, 5).map((s) => item(s.name, () => this.host.showSite(s.id), formatDistance(s.distance))),
    );
    this.menu.hidden = false;
    const area = this.host.map.getContainer();
    this.menu.style.left = `${Math.max(8, Math.min(x, area.clientWidth - this.menu.offsetWidth - 8))}px`;
    this.menu.style.top = `${Math.max(8, Math.min(y, area.clientHeight - this.menu.offsetHeight - 8))}px`;
    this.menu.querySelector("button")?.focus();
  }

  private async copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      this.host.notify(t("Copied {0}", text), "success");
    } catch {
      this.host.notify(t("Copy is blocked by the browser. Coordinates: {0}", text));
    }
  }
}
