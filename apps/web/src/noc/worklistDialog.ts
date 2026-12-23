// The cells to treat first, ranked by users and GB recovered.
import { ACTIONS } from "./consoleData";
import type { Areas } from "./areas";
import { byId, h, saveCsv, type ConsoleHost } from "./host";
import { actionName, cellsCsv, compact, summarize, worklist, WORKLIST_DEFAULT, type WorklistFilter } from "./network";

const PAGE = 100;

export class WorklistDialog {
  private filter: WorklistFilter = { ...WORKLIST_DEFAULT };
  private shown = PAGE;

  constructor(private readonly host: ConsoleHost, private readonly areas: Areas) {
    byId("btn-worklist").addEventListener("click", () => this.open("treat"));
    byId("worklist-close").addEventListener("click", () => host.closeDialog("worklist-modal"));
    const on = (id: string, change: (value: string) => void) => byId(id).addEventListener("change", (e) => {
      change((e.target as HTMLSelectElement).value);
      this.shown = PAGE;
      this.render();
    });
    on("worklist-show", (value) => { this.filter.show = value as WorklistFilter["show"]; });
    on("worklist-family", (value) => { this.filter.family = value; });
    on("worklist-action", (value) => { this.filter.action = value; });
    byId("worklist-area").addEventListener("change", (e) => {
      const code = (e.target as HTMLSelectElement).value;
      if (code === "selection") return;
      if (code) void this.areas.open(code);
      else this.areas.reset();
      this.shown = PAGE;
      this.render();
    });
    byId("worklist-export").addEventListener("click", () => {
      const cells = this.rows();
      if (!cells.length) return host.notify("The list is empty.");
      saveCsv(`netvision-worklist-${host.day()}.csv`, cellsCsv(cells, host.day(), areas.label()));
      host.notify(`CSV export ready: ${cells.length} cells.`, "success");
    });
  }

  open(show: WorklistFilter["show"]) {
    this.filter = { ...WORKLIST_DEFAULT, show };
    this.shown = PAGE;
    this.host.openDialog("worklist-modal");
    this.render();
  }

  private rows() {
    return worklist(this.areas.cells(), this.filter);
  }

  private render() {
    const { filter, areas } = this;
    byId<HTMLSelectElement>("worklist-show").value = filter.show;
    byId<HTMLSelectElement>("worklist-family").value = filter.family;
    const present = new Set(areas.cells().map((c) => c.rec?.action_id).filter(Boolean));
    if (filter.action && !present.has(filter.action)) filter.action = "";
    byId("worklist-action").replaceChildren(h("option", { value: "" }, "Every action"), ...Object.entries(ACTIONS).filter(([id]) => present.has(id)).map(([id, a]) => h("option", { value: id }, a.name)));
    byId<HTMLSelectElement>("worklist-action").value = filter.action;
    this.renderAreas();

    const rows = this.rows();
    const total = summarize(rows);
    byId("worklist-count").textContent = `${rows.length.toLocaleString("en-US")} cells. Estimated recovery: ${compact(total.gainUe)} users and ${compact(total.gainGb)} GB per month.`;
    const cell = (text: string, number = false) => h("td", number ? { class: "num" } : {}, text);
    byId("worklist-rows").replaceChildren(...(rows.length ? rows.slice(0, this.shown).map((c, i) => h("tr", {},
      cell(String(i + 1), true),
      h("td", {}, h("button", { type: "button", class: "link-btn", onclick: () => { this.host.closeDialog("worklist-modal"); this.host.selectCell(c.key); } }, c.key), h("div", { class: "cell-place" }, c.place || c.siteName)),
      cell(c.load === null ? "--" : `${c.load.toFixed(0)}%`, true),
      cell(c.daysCongested === null ? "--" : `${c.daysCongested} of ${c.daysObserved}`, true),
      cell(actionName(c.rec) || "None"),
      cell(c.rec?.action_id ? c.rec.family ?? "" : ""),
      cell(compact(c.lostUe), true),
      cell(c.rec?.action_id ? compact(c.rec.recovered_users_month) : "--", true),
      cell(c.rec?.action_id ? compact(c.rec.recovered_gb_month) : "--", true),
    )) : [h("tr", {}, h("td", { colspan: 9 }, "No cell matches these filters."))]));
    const more = byId("worklist-more");
    more.replaceChildren(...(rows.length > this.shown ? [h("button", { type: "button", class: "btn-secondary", onclick: () => { this.shown += PAGE; this.render(); } }, `Show ${Math.min(PAGE, rows.length - this.shown)} more`)] : []));
  }

  private renderAreas() {
    const { index, scope } = this.areas;
    const select = byId<HTMLSelectElement>("worklist-area");
    const path = scope.kind === "area" && index ? index.path(scope.unit.code) : [];
    const inside = scope.kind === "area" && index ? index.children(scope.unit.code) : [];
    const governorates = index?.children(null) ?? [];
    const options = [...path, ...inside, ...governorates.filter((g) => !path.includes(g))];
    select.replaceChildren(
      h("option", { value: "" }, "Whole country"),
      ...(scope.kind === "selection" ? [h("option", { value: "selection" }, scope.label)] : []),
      ...options.map((u) => h("option", { value: u.code }, `${"\u2003".repeat(["governorate", "delegation", "imada"].indexOf(u.level))}${u.name}`)),
    );
    select.value = scope.kind === "area" ? scope.unit.code : scope.kind === "selection" ? "selection" : "";
  }
}
