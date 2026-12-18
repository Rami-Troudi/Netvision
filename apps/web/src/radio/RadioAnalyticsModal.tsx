import { useEffect, useMemo } from "react";

import {
  CELL_STATE_CSS,
  CELL_STATE_LABELS,
  histogram,
  type CellState,
  type NetworkSummary,
  type RadioCell,
} from "./radioModel";

interface Bar {
  label: string;
  value: number;
  color: string;
}

function BarChart({ title, bars }: { title: string; bars: Bar[] }) {
  const max = Math.max(1, ...bars.map((b) => b.value));
  return (
    <figure className="radio-chart">
      <figcaption>{title}</figcaption>
      <div className="radio-chart-bars">
        {bars.map((bar) => (
          <div key={bar.label} className="radio-chart-col" title={`${bar.label} : ${bar.value.toLocaleString("fr-FR")}`}>
            <span className="radio-chart-value">{bar.value.toLocaleString("fr-FR")}</span>
            <div className="radio-chart-track"><i style={{ height: `${(bar.value / max) * 100}%`, background: bar.color }} /></div>
            <span className="radio-chart-label">{bar.label}</span>
          </div>
        ))}
      </div>
    </figure>
  );
}

const STATES: CellState[] = ["congested", "high_load", "watch", "healthy", "no_data"];
const PRB_EDGES = [0, 30, 50, 70, 80, 90, 100];
// ODS data display: one colour by default, the highlight against the neutral
// grey only where it carries meaning (the congestion zone above 80 % PRB).
const PRB_COLORS = ["var(--viz-neutral)", "var(--viz-neutral)", "var(--viz-neutral)", "var(--viz-neutral)", "var(--viz-highlight)", "var(--viz-highlight)"];
const CQI_EDGES = [0, 5, 8, 10, 12, 15, Number.POSITIVE_INFINITY];

export function RadioAnalyticsModal({ cells, summary, onClose }: { cells: RadioCell[]; summary: NetworkSummary; onClose: () => void }) {
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  const prbBins = useMemo(() => histogram(cells.map((c) => c.prb), PRB_EDGES), [cells]);
  const cqiBins = useMemo(() => histogram(cells.map((c) => c.cqi), CQI_EDGES), [cells]);
  const sites = useMemo(() => {
    const bySite = new Map<string, number>();
    for (const cell of cells) if (cell.state === "congested") bySite.set(cell.siteId ?? cell.id, (bySite.get(cell.siteId ?? cell.id) ?? 0) + 1);
    return [...bySite].sort((a, b) => b[1] - a[1]).slice(0, 8);
  }, [cells]);

  return (
    <div className="radio-modal-backdrop" role="presentation" onClick={onClose}>
      <section className="radio-modal" role="dialog" aria-modal="true" aria-labelledby="radio-analytics-title" onClick={(e) => e.stopPropagation()}>
        <header>
          <h3 id="radio-analytics-title">Analyses réseau radio</h3>
          <button type="button" className="radio-close" onClick={onClose} aria-label="Fermer les analyses">×</button>
        </header>
        <div className="radio-modal-grid">
          <BarChart title="Répartition par état" bars={STATES.map((s) => ({ label: CELL_STATE_LABELS[s], value: summary.counts[s], color: CELL_STATE_CSS[s] }))} />
          <BarChart title="Distribution de la charge PRB DL (%)" bars={prbBins.map((v, i) => ({ label: `${PRB_EDGES[i]}–${PRB_EDGES[i + 1]}`, value: v, color: PRB_COLORS[i] }))} />
          <BarChart title="Distribution du CQI" bars={cqiBins.map((v, i) => ({ label: Number.isFinite(CQI_EDGES[i + 1]) ? `${CQI_EDGES[i]}–${CQI_EDGES[i + 1]}` : `> ${CQI_EDGES[i]}`, value: v, color: "var(--viz-neutral)" }))} />
          <BarChart title="Sites avec le plus de cellules congestionnées" bars={sites.map(([site, n]) => ({ label: site.replace(/^TN-MOCK-0*/, "#"), value: n, color: "var(--viz-highlight)" }))} />
        </div>
      </section>
    </div>
  );
}
