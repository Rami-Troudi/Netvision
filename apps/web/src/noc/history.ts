// Daily history of the selected cell against the engine's own thresholds.
import Chart from "chart.js/auto";
import type { V3CellDetail } from "../radio/v3Model";
import type { Rules } from "./consoleData";
import { byId, h, type ConsoleHost } from "./host";

export type Metric = "load" | "throughput" | "users";
type Series = V3CellDetail["series"];

export interface HistoryView {
  label: string;
  unit: string;
  values: Array<number | null>;
  threshold: number;
  /** "above" when a value over the threshold is a problem. */
  bad: "above" | "below";
}

export function historyView(series: Series, metric: Metric, technology: string, rules: Rules): HistoryView {
  if (metric === "load") return { label: "PRB load", unit: "%", values: series.map((d) => d.prb), threshold: rules.prb_congested, bad: "above" };
  if (metric === "users") return { label: "Active users", unit: "", values: series.map((d) => d.users), threshold: rules.users_high, bad: "above" };
  const low = rules.throughput_low_kbps[technology] ?? rules.throughput_low_kbps["4G"];
  return { label: "Throughput", unit: " Mbps", values: series.map((d) => (d.throughput_kbps === null ? null : d.throughput_kbps / 1000)), threshold: low / 1000, bad: "below" };
}

const METRICS: Array<[Metric, string]> = [["load", "Load"], ["throughput", "Throughput"], ["users", "Users"]];

export class CellHistory {
  private readonly root = byId("cell-history");
  private chart: Chart | null = null;
  private metric: Metric = "load";
  private request = 0;

  private redraw: (() => void) | null = null;

  constructor(private readonly host: ConsoleHost) {}

  /** Another day is shown: only the outlined bar moves. */
  refresh() {
    this.redraw?.();
  }

  async show(key: string | null) {
    const request = ++this.request;
    this.chart?.destroy();
    this.chart = null;
    this.redraw = null;
    if (!key || this.host.imported()) {
      this.root.replaceChildren();
      return;
    }
    const title = h("h3", {}, key);
    this.root.replaceChildren(title, h("div", { class: "history-note" }, "Loading history…"));
    try {
      const detail = await this.host.api.detail(key);
      const rules = this.host.api.thresholds;
      if (request !== this.request || !rules) return;
      if (!detail.series.length) this.root.replaceChildren(title, h("div", { class: "history-note" }, "No daily measurement for this cell."));
      else this.render(title, detail, rules);
    } catch (err) {
      if (request === this.request) this.root.replaceChildren(title, h("div", { class: "history-note" }, `History unavailable: ${(err as Error).message}`));
    }
  }

  private render(title: HTMLElement, detail: V3CellDetail, rules: Rules) {
    const { series } = detail;
    const note = h("div", { class: "history-note" });
    const canvas = h("canvas", { role: "img" });
    const tabs = METRICS.map(([metric, label]) => h("button", { type: "button", class: "toggle-btn", onclick: () => { this.metric = metric; draw(); } }, label));
    const days = series.filter((d) => d.congested).length;
    this.root.replaceChildren(
      title,
      h("div", { class: "history-days" }, h("strong", {}, `${days} of ${series.length}`), " days congested"),
      h("div", { class: "toggle-group", role: "group", "aria-label": "History metric" }, ...tabs),
      h("div", { class: "history-chart" }, canvas),
      note,
    );
    const draw = () => {
      const view = historyView(series, this.metric, detail.config.technology, rules);
      const limit = `${view.threshold}${view.unit}`;
      tabs.forEach((tab, i) => { tab.classList.toggle("active", METRICS[i][0] === this.metric); tab.setAttribute("aria-pressed", String(METRICS[i][0] === this.metric)); });
      note.replaceChildren(h("span", { class: "key-congested" }), "Congested day", h("span", { class: "key-limit" }), `Threshold ${limit}`);
      const seen = view.values.filter((v): v is number => v !== null);
      canvas.setAttribute("aria-label", !seen.length ? `${view.label}: not measured.` : `${view.label} per day over ${series.length} days, from ${Math.min(...seen).toFixed(1)} to ${Math.max(...seen).toFixed(1)}${view.unit}. ${days} days congested.`);
      const now = this.host.day();
      this.chart?.destroy();
      this.chart = new Chart(canvas, {
        type: "bar",
        data: {
          labels: series.map((d) => d.day.slice(8, 10) + "/" + d.day.slice(5, 7)),
          datasets: [
            { data: view.values, backgroundColor: series.map((d) => (d.congested ? "#CD3C14" : "#999999")), borderColor: "#000000", borderWidth: series.map((d) => (d.day === now ? 1 : 0)), categoryPercentage: 1, barPercentage: 0.8, order: 2 },
            { type: "line", data: series.map(() => view.threshold), borderColor: "#000000", borderWidth: 1.5, borderDash: [5, 4], pointRadius: 0, pointHitRadius: 0, order: 1 },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: false,
          interaction: { mode: "index", intersect: false },
          plugins: {
            legend: { display: false },
            tooltip: {
              filter: (item) => item.datasetIndex === 0,
              callbacks: { label: (item) => `${view.label}: ${item.raw === null ? "no data" : Number(item.raw).toFixed(1) + view.unit}${series[item.dataIndex].congested ? " (congested)" : ""}` },
            },
          },
          scales: {
            y: { beginAtZero: true, suggestedMax: this.metric === "load" ? 100 : view.threshold * 1.1, grid: { color: "#EEEEEE" }, border: { display: false }, ticks: { color: "#595959", font: { size: 11 }, maxTicksLimit: 5 } },
            x: { grid: { display: false }, ticks: { color: "#595959", font: { size: 11 }, maxRotation: 0, autoSkipPadding: 14 } },
          },
        },
      });
    };
    this.redraw = draw;
    draw();
  }
}
