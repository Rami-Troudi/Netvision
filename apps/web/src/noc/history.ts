// Daily history of the selected cell against the engine's own thresholds.
import Chart from "chart.js/auto";
import type { V3CellDetail } from "../radio/v3Model";
import type { Rules } from "./consoleData";
import { byId, h, type ConsoleHost } from "./host";
import { decimal, locale, percent, t } from "./text";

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
  if (metric === "load") return { label: t("PRB load"), unit: percent(0).slice(1), values: series.map((d) => d.prb), threshold: rules.prb_congested, bad: "above" };
  if (metric === "users") return { label: t("Active users"), unit: "", values: series.map((d) => d.users), threshold: rules.users_high, bad: "above" };
  const low = rules.throughput_low_kbps[technology] ?? rules.throughput_low_kbps["4G"];
  return { label: t("Throughput"), unit: " Mbps", values: series.map((d) => (d.throughput_kbps === null ? null : d.throughput_kbps / 1000)), threshold: low / 1000, bad: "below" };
}

const METRICS: Array<[Metric, string]> = [["load", t("Load")], ["throughput", t("Throughput")], ["users", t("Users")]];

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
    if (!key) {
      this.root.replaceChildren();
      return;
    }
    this.root.replaceChildren(h("div", { class: "history-note" }, t("Loading history…")));
    try {
      const detail = await this.host.api.detail(key);
      const rules = this.host.api.thresholds;
      if (request !== this.request || !rules) return;
      if (!detail.series.length) this.root.replaceChildren(h("div", { class: "history-note" }, t("No daily measurement for this cell.")));
      else this.render(detail, rules);
    } catch (err) {
      if (request === this.request) this.root.replaceChildren(h("div", { class: "history-note" }, t("History unavailable: {0}", (err as Error).message)));
    }
  }

  private render(detail: V3CellDetail, rules: Rules) {
    const { series } = detail;
    const note = h("div", { class: "history-note" });
    const canvas = h("canvas", { role: "img" });
    const tabs = METRICS.map(([metric, label]) => h("button", { type: "button", class: "toggle-btn", onclick: () => { this.metric = metric; draw(); } }, label));
    const days = series.filter((d) => d.congested).length;
    this.root.replaceChildren(
      h("div", { class: "history-days" }, h("strong", {}, t("{0} of {1}", days, series.length)), ` ${t("days congested")}`),
      h("div", { class: "toggle-group", role: "group", "aria-label": t("Figure shown") }, ...tabs),
      h("div", { class: "history-chart" }, canvas),
      note,
    );
    const draw = () => {
      const view = historyView(series, this.metric, detail.config.technology, rules);
      const limit = `${view.threshold.toLocaleString(locale)}${view.unit}`;
      tabs.forEach((tab, i) => { tab.classList.toggle("active", METRICS[i][0] === this.metric); tab.setAttribute("aria-pressed", String(METRICS[i][0] === this.metric)); });
      note.replaceChildren(h("span", { class: "key-limit" }), t("Dashed line: {0} limit", limit));
      const seen = view.values.filter((v): v is number => v !== null);
      canvas.setAttribute("aria-label", !seen.length ? t("{0}: not measured.", view.label) : t("{0} per day over {1} days, from {2} to {3}. {4} days congested.", view.label, series.length, decimal(Math.min(...seen)), decimal(Math.max(...seen)) + view.unit, days));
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
              callbacks: { label: (item) => `${view.label}: ${item.raw === null ? t("no data") : decimal(Number(item.raw)) + view.unit}${series[item.dataIndex].congested ? ` (${t("congested")})` : ""}` },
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
