// One search box: coordinates, places, sites and cells.
import type { AdminUnit } from "../types/admin";
import type { Areas } from "./areas";
import { LEVEL_NAMES } from "./areaIndex";
import { parseCoordinates, type LngLat } from "./geo";
import { byId, fetchJson, h, type ConsoleHost } from "./host";
import { count, t } from "./text";

export interface SearchHit {
  type: string;
  label: string;
  detail: string;
  run: () => void;
}

const plain = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** Names that start with the text come first; accents and case are ignored. */
export function matchNames<T>(items: T[], text: string, namesOf: (item: T) => string[], limit: number): { hits: T[]; total: number } {
  const wanted = plain(text.trim());
  const starts: T[] = [];
  const contains: T[] = [];
  for (const item of items) {
    const names = namesOf(item).map(plain);
    if (names.some((n) => n.startsWith(wanted))) starts.push(item);
    else if (names.some((n) => n.includes(wanted))) contains.push(item);
  }
  return { hits: [...starts, ...contains].slice(0, limit), total: starts.length + contains.length };
}

export class SearchBox {
  private readonly input = byId<HTMLInputElement>("cell-search");
  private readonly list = byId("search-results");
  private request = 0;
  private timer = 0;

  constructor(private readonly host: ConsoleHost, private readonly areas: Areas, private readonly onPoint: (at: LngLat) => void) {
    const clear = byId("search-clear");
    this.input.addEventListener("input", () => {
      clear.classList.toggle("hidden", !this.input.value);
      window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => void this.search(), 180);
    });
    clear.addEventListener("click", () => {
      this.input.value = "";
      clear.classList.add("hidden");
      void this.search();
      this.input.focus();
    });
    byId("search-box").addEventListener("keydown", (e) => {
      const items = [...this.list.querySelectorAll<HTMLButtonElement>("button")];
      const at = items.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === "ArrowDown" && items.length) items[Math.min(at + 1, items.length - 1)].focus();
      else if (e.key === "ArrowUp" && at >= 0) (at === 0 ? this.input : items[at - 1]).focus();
      else if (e.key === "Enter" && e.target === this.input) void this.openFirst();
      else return;
      e.preventDefault();
    });
  }

  /** Enter can come before the list has caught up with the text. */
  private async openFirst() {
    if (this.timer) {
      const searched = this.search();
      const { request } = this;
      await searched;
      if (request !== this.request) return;
    }
    this.list.querySelector("button")?.click();
  }

  private async search() {
    window.clearTimeout(this.timer);
    this.timer = 0;
    const text = this.input.value.trim();
    const request = ++this.request;
    if (text.length < 2) return this.list.replaceChildren();
    const at = parseCoordinates(text);
    if (at) {
      return this.show([{ type: t("Point"), label: `${at[1].toFixed(5)}, ${at[0].toFixed(5)}`, detail: t("Coordinates"), run: () => this.onPoint(at) }], 1, "");
    }
    const sites = matchNames(this.host.sites(), text, (s) => (this.areas.available ? [s.name, s.id] : [s.name, s.id, s.place]), 8);
    const cells = matchNames(this.host.cells(), text, (c) => [c.key], 8);
    const local: SearchHit[] = [
      ...sites.hits.map((s): SearchHit => ({ type: t("Site"), label: s.name, detail: s.place, run: () => this.host.showSite(s.id) })),
      ...cells.hits.map((c): SearchHit => ({ type: t("Cell"), label: c.key, detail: c.siteName, run: () => this.host.selectCell(c.key) })),
    ];
    const total = sites.total + cells.total;
    if (!this.areas.available) return this.show(local, total, "");
    this.show(local, total, t("Searching places…"));
    let places: SearchHit[] = [];
    let note = "";
    try {
      const found = await fetchJson<{ results: AdminUnit[] }>(`${this.host.runtime.apiUrl}/v1/admin/search?q=${encodeURIComponent(text)}`);
      places = matchNames(found.results, text, (u) => [u.name_fr], 6).hits
        .map((u): SearchHit => ({ type: t("Place"), label: u.name_fr, detail: LEVEL_NAMES[u.admin_level], run: () => void this.areas.open(u.code) }));
    } catch {
      note = t("Places could not be searched.");
    }
    if (request === this.request) this.show([...places, ...local], total + places.length, note);
  }

  private show(hits: SearchHit[], total: number, note: string) {
    const focused = this.list.contains(document.activeElement);
    this.list.replaceChildren(
      ...hits.map((hit) => h("button", { type: "button", class: "search-item", onclick: () => { this.input.focus(); this.list.replaceChildren(); hit.run(); } },
        h("span", { class: "search-type" }, hit.type),
        h("span", {}, h("span", { class: "search-name" }, hit.label), hit.detail && h("span", { class: "search-detail" }, hit.detail)))),
      ...(total > hits.length ? [h("div", { class: "search-note" }, t("{0} more. Type more letters to narrow down.", count(total - hits.length)))] : []),
      ...(note ? [h("div", { class: "search-note" }, note)] : []),
      ...(!hits.length && !note ? [h("div", { class: "search-note" }, t("Nothing found. Try a cell, a site, a place or coordinates such as 36.80, 10.18."))] : []),
    );
    if (focused) this.input.focus();
  }
}
