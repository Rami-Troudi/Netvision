import { useEffect, useMemo, useState, type ReactNode } from "react";

import {
  CELL_STATE_CSS,
  CELL_STATE_LABELS,
  RADIO_THRESHOLDS,
  alertCells,
  compactNumber,
  formatNumber,
  type CellState,
} from "./radioModel";
import type { RadioMapMode } from "./useRadioMapLayers";
import type { RadioWorkspace } from "./useRadioWorkspace";

interface RadioPanelProps {
  workspace: RadioWorkspace;
  mapMode: RadioMapMode;
  onMapModeChange: (mode: RadioMapMode) => void;
  stateFilter: Set<CellState>;
  onStateFilterChange: (next: Set<CellState>) => void;
  selectedCellId: string | null;
  onSelectCell: (cellId: string) => void;
  onOpenAnalytics: () => void;
  /** NetVision V3 engine card, shown first and independent of the KPI publication. */
  v3Card?: ReactNode;
}

const FILTERABLE: CellState[] = ["congested", "high_load", "watch", "healthy", "no_data"];

function HealthGauge({ value }: { value: number | null }) {
  const pct = value === null ? 0 : Math.max(0, Math.min(100, value));
  const angle = Math.PI * (1 - pct / 100);
  const x = 50 + 40 * Math.cos(angle);
  const y = 50 - 40 * Math.sin(angle);
  return (
    <svg className="radio-gauge" viewBox="0 0 100 58" role="img" aria-label={`Santé réseau ${value === null ? "indisponible" : `${Math.round(pct)} %`}`}>
      <path d="M10 50 A40 40 0 0 1 90 50" className="radio-gauge-track" />
      {value !== null && <path d={`M10 50 A40 40 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)}`} className="radio-gauge-fill" />}
      <text x="50" y="46" textAnchor="middle" className="radio-gauge-value">{value === null ? "—" : Math.round(pct)}</text>
      <text x="50" y="57" textAnchor="middle" className="radio-gauge-label">Santé réseau</text>
    </svg>
  );
}

export function RadioPanel({
  workspace,
  mapMode,
  onMapModeChange,
  stateFilter,
  onStateFilterChange,
  selectedCellId,
  onSelectCell,
  onOpenAnalytics,
  v3Card,
}: RadioPanelProps) {
  const { summary, cells, periods, period, setPeriod } = workspace;
  const alerts = useMemo(() => alertCells(cells, 40), [cells]);
  const periodIndex = period ? periods.indexOf(period) : -1;
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!playing || periods.length < 2) return;
    const timer = window.setInterval(() => {
      setPeriod((current) => {
        const index = current ? periods.indexOf(current) : -1;
        return periods[(index + 1) % periods.length];
      });
    }, 1500);
    return () => window.clearInterval(timer);
  }, [playing, periods, setPeriod]);

  const step = (delta: number) => {
    if (!periods.length) return;
    const next = Math.max(0, Math.min(periods.length - 1, periodIndex + delta));
    setPeriod(periods[next]);
  };

  if (workspace.metadataState === "loading" || workspace.metadataState === "idle") {
    return (
      <div className="radio-panel">
        {v3Card}
        <p className="radio-empty" data-testid="radio-loading">Chargement des indicateurs radio…</p>
      </div>
    );
  }
  if (workspace.metadataState !== "ready") {
    return (
      <div className="radio-panel">
        {v3Card}
        <section className="radio-empty" data-testid="radio-unavailable">
          <h4>Analyse radio indisponible</h4>
          <p>{workspace.error ?? "Aucune publication radio locale."}</p>
        </section>
      </div>
    );
  }

  const congested = summary.counts.congested;
  const highLoad = summary.counts.high_load;
  const healthy = summary.counts.healthy + summary.counts.watch;

  return (
    <div className="radio-panel" data-testid="radio-workspace">
      {v3Card}
      {workspace.isSynthetic && (
        <p className="radio-synthetic-badge" role="note">Données radio synthétiques · non opérateur</p>
      )}

      <div className="radio-controls">
        <div className="radio-segmented" role="radiogroup" aria-label="Technologie">
          {workspace.technologies.map((tech) => (
            <button key={tech} type="button" role="radio" aria-checked={workspace.technology === tech}
              className={workspace.technology === tech ? "active" : ""} onClick={() => workspace.setTechnology(tech)}>
              {tech}
            </button>
          ))}
        </div>
        <div className="radio-segmented" role="radiogroup" aria-label="Représentation">
          <button type="button" role="radio" aria-checked={mapMode === "sectors"} className={mapMode === "sectors" ? "active" : ""} onClick={() => onMapModeChange("sectors")}>Secteurs</button>
          <button type="button" role="radio" aria-checked={mapMode === "heatmap"} className={mapMode === "heatmap" ? "active" : ""} onClick={() => onMapModeChange("heatmap")}>Chaleur</button>
        </div>
      </div>

      <div className="radio-timeline" aria-label="Période">
        <button type="button" onClick={() => step(-1)} disabled={periodIndex <= 0} aria-label="Période précédente">‹</button>
        <input
          type="range"
          min={0}
          max={Math.max(0, periods.length - 1)}
          value={Math.max(0, periodIndex)}
          onChange={(event) => setPeriod(periods[Number(event.target.value)])}
          disabled={periods.length < 2}
          aria-label="Choisir la période"
        />
        <button type="button" onClick={() => step(1)} disabled={periodIndex >= periods.length - 1} aria-label="Période suivante">›</button>
        <button type="button" className="radio-play" onClick={() => setPlaying((p) => !p)} disabled={periods.length < 2} aria-label={playing ? "Pause" : "Lecture"}>
          {playing ? "❚❚" : "▶"}
        </button>
        <span className="radio-period-label">{period ?? "—"}{workspace.cellsState === "loading" ? " · chargement…" : ""}</span>
      </div>

      <section className="radio-card" aria-labelledby="radio-overview-title">
        <h4 id="radio-overview-title">Vue d’ensemble réseau</h4>
        <div className="radio-tiles">
          <div className="radio-tile"><strong>{compactNumber(summary.total)}</strong><span>Cellules</span></div>
          <div className="radio-tile"><strong>{compactNumber(congested)}</strong><span><i className="radio-swatch" style={{ background: CELL_STATE_CSS.congested }} />Congestionnées</span></div>
          <div className="radio-tile"><strong>{compactNumber(highLoad)}</strong><span><i className="radio-swatch" style={{ background: CELL_STATE_CSS.high_load }} />Charge élevée</span></div>
          <div className="radio-tile"><strong>{compactNumber(healthy)}</strong><span><i className="radio-swatch" style={{ background: CELL_STATE_CSS.healthy }} />Saines</span></div>
        </div>
        <HealthGauge value={summary.healthScore} />
      </section>

      <section className="radio-card" aria-labelledby="radio-perf-title">
        <h4 id="radio-perf-title">Indicateurs de performance</h4>
        <dl className="radio-metrics">
          <div><dt>Charge PRB DL moyenne</dt><dd>{formatNumber(summary.avgPrb, 1, "%")}</dd></div>
          <div className="radio-bar" aria-hidden="true"><span style={{ width: `${Math.min(100, summary.avgPrb ?? 0)}%` }} /></div>
          <div><dt>Débit DL moyen</dt><dd>{formatNumber(summary.avgThroughput, 1)}</dd></div>
          <div><dt>Utilisateurs actifs moyens</dt><dd>{formatNumber(summary.avgUsers, 1)}</dd></div>
          <div><dt>CQI moyen</dt><dd>{formatNumber(summary.avgCqi, 1)}</dd></div>
        </dl>
        <p className="radio-footnote">Unités selon le contrat source ; règle de congestion : PRB &gt; {RADIO_THRESHOLDS.prbCongested} %, débit &lt; {RADIO_THRESHOLDS.throughputLow} Mbps, utilisateurs &gt; {RADIO_THRESHOLDS.usersHigh}.</p>
      </section>

      <section className="radio-card" aria-labelledby="radio-impact-title">
        <h4 id="radio-impact-title">Impact de la congestion</h4>
        <div className="radio-tiles radio-tiles-3">
          <div className="radio-tile"><strong>{formatNumber(summary.congestionRate, 1, "%")}</strong><span>Taux de congestion</span></div>
          <div className="radio-tile"><strong>{compactNumber(summary.usersAtRisk)}</strong><span>Utilisateurs en excès</span></div>
          <div className="radio-tile"><strong>{compactNumber(summary.trafficAtRisk)}</strong><span>Trafic DL en excès</span></div>
        </div>
        <button type="button" className="radio-link-button" onClick={onOpenAnalytics}>Ouvrir les analyses réseau</button>
      </section>

      <section className="radio-card" aria-labelledby="radio-filter-title">
        <h4 id="radio-filter-title">Filtrer par état</h4>
        <div className="radio-state-filter">
          {FILTERABLE.map((state) => {
            const on = stateFilter.has(state);
            return (
              <label key={state} className={on ? "on" : ""}>
                <input type="checkbox" checked={on} onChange={() => {
                  const next = new Set(stateFilter);
                  if (on) next.delete(state); else next.add(state);
                  onStateFilterChange(next);
                }} />
                <span className="radio-swatch" style={{ background: CELL_STATE_CSS[state] }} />
                {CELL_STATE_LABELS[state]} <em>{summary.counts[state]}</em>
              </label>
            );
          })}
        </div>
      </section>

      <section className="radio-card" aria-labelledby="radio-alerts-title">
        <h4 id="radio-alerts-title">Alertes actives <span className="radio-count">{congested + highLoad}</span></h4>
        {alerts.length === 0 ? <p className="radio-footnote">Aucune cellule en alerte sur cette période.</p> : (
          <ul className="radio-alerts">
            {alerts.map((cell) => (
              <li key={cell.id}>
                <button type="button" className={cell.id === selectedCellId ? "selected" : ""} onClick={() => onSelectCell(cell.id)}>
                  <span className="radio-swatch" style={{ background: CELL_STATE_CSS[cell.state] }} />
                  <span className="radio-alert-name">{cell.cellName}</span>
                  <span className="radio-alert-meta">{cell.siteId ?? "—"} · {CELL_STATE_LABELS[cell.state]} · PRB {formatNumber(cell.prb, 1, "%")}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <p className="radio-footnote">Positions et orientations des secteurs schématiques : l’azimut n’est pas disponible dans l’inventaire.</p>
    </div>
  );
}
