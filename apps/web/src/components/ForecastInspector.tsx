import { useEffect, useState, type CSSProperties } from "react";
import { SiteField, SiteSection } from "./InspectorSections";

// Forecast-lab site drill-down, carried over from the Web AI map fork. Talks
// only to the map API's /v1/forecast/* proxy; unavailable data stays
// "indisponible" and is never filled in.

interface SeverityCell {
  cell_id: string;
  site_id?: string | null;
  tier_now?: string | null;
  tier_forecast?: string | null;
  trigger_step_h?: number | null;
  kpi_values?: Record<string, number | null>;
  clauses?: Array<{ tier: string; kpi: string; op: string; value: number; actual: number | null; fires: boolean }>;
}

function tierRank(tier: string | null | undefined): number {
  if (tier === "P0") return 0;
  if (tier === "P1") return 1;
  return 2;
}

function tierBadgeStyle(tier: string | null | undefined): CSSProperties {
  const base: CSSProperties = {
    borderRadius: 4,
    padding: "1px 8px",
    fontSize: 12,
    fontWeight: 700,
    whiteSpace: "nowrap",
  };
  if (tier === "P0") return { ...base, background: "#dc2626", color: "#fff" };
  if (tier === "P1") return { ...base, background: "#f59e0b", color: "#fff" };
  return { ...base, background: "#e5e7eb", color: "#374151" };
}

// Site drill-down: every cell of the site with its tier, KPI values and
// firing clauses — culprit first. Per-cell traffic chart on expansion.
export function SiteCellsSection({ siteId, apiUrl }: { siteId: string; apiUrl?: string }) {
  const [cells, setCells] = useState<SeverityCell[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "unavailable">(() =>
    apiUrl ? "loading" : "unavailable"
  );
  useEffect(() => {
    if (!apiUrl) return;
    const controller = new AbortController();
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${apiUrl}/v1/forecast/severity?site=${encodeURIComponent(siteId)}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const payload = (await res.json()) as { cells?: SeverityCell[] };
        if (!cancelled) {
          const rows = [...(payload.cells ?? [])].sort((a, b) => {
            const fa = tierRank(a.tier_forecast);
            const fb = tierRank(b.tier_forecast);
            if (fa !== fb) return fa - fb;
            return tierRank(a.tier_now) - tierRank(b.tier_now);
          });
          setCells(rows);
          setExpanded(rows[0]?.cell_id ?? null);
          setState("ok");
        }
      } catch (err) {
        if (!cancelled && (err as Error).name !== "AbortError") setState("unavailable");
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [apiUrl, siteId]);

  if (state === "loading") {
    return <p className="telecom-inspector-note">Chargement des cellules…</p>;
  }
  if (state === "unavailable" || cells.length === 0) {
    return <p className="telecom-inspector-note">Cellules indisponibles pour ce site.</p>;
  }
  return (
    <div className="telecom-site-inspector" data-testid="site-cells">
      <SiteSection title={`Cellules (${cells.length}) — pire d'abord`} open>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {cells.map((cell) => {
            const firing = (cell.clauses ?? []).filter((c) => c.fires);
            const isOpen = expanded === cell.cell_id;
            return (
              <div key={cell.cell_id} style={{ border: "1px solid #e5e7eb", borderRadius: 6, padding: 8 }}>
                <button
                  type="button"
                  style={{ display: "flex", width: "100%", alignItems: "center", justifyContent: "space-between", gap: 8, background: "none", border: "none", padding: 0, cursor: "pointer", textAlign: "left" }}
                  onClick={() => setExpanded(isOpen ? null : cell.cell_id)}
                  aria-expanded={isOpen}
                >
                  <span style={{ fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis" }}>{cell.cell_id}</span>
                  <span style={{ display: "flex", gap: 4 }}>
                    <span style={tierBadgeStyle(cell.tier_forecast)}>
                      {cell.tier_forecast ? `${cell.tier_forecast} +5h` : "OK"}
                    </span>
                    {cell.tier_now && cell.tier_now !== cell.tier_forecast && (
                      <span style={tierBadgeStyle("OK")}>{cell.tier_now} actu</span>
                    )}
                  </span>
                </button>
                {firing.length > 0 && (
                  <p className="telecom-inspector-note">
                    {firing
                      .map((c) => `${c.kpi} ${c.op} ${c.value} (=${c.actual?.toFixed?.(2) ?? c.actual})`)
                      .join(" · ")}
                  </p>
                )}
                {isOpen && (
                  <ForecastSections siteId={siteId} cellId={cell.cell_id} apiUrl={apiUrl} />
                )}
              </div>
            );
          })}
        </div>
        <p className="telecom-inspector-note">Seuils P0/P1 du tableau de bord, appliqués à chaque cellule.</p>
      </SiteSection>
    </div>
  );
}

function ForecastSections({ siteId, apiUrl, cellId }: { siteId: string; apiUrl?: string; cellId?: string }) {
  const [history, setHistory] = useState<Array<{ t: string; y: number }>>([]);
  const [paths, setPaths] = useState<Array<{ t: string; pred: number; pct: number }>>([]);
  const [steps, setSteps] = useState(5);
  const [state, setState] = useState<"loading" | "ok" | "unavailable">(() =>
    apiUrl ? "loading" : "unavailable"
  );
  // Cell grain: a cell id selects one cell (cell=), a site id selects all
  // its cells but the chart reads the single matching key.
  const scopeParam = cellId ? `cell=${encodeURIComponent(cellId)}` : `site=${encodeURIComponent(siteId)}`;
  const scopeKey = cellId ?? siteId;
  useEffect(() => {
    if (!apiUrl) return;
    const controller = new AbortController();
    let cancelled = false;
    // NOTE: no setState("loading") here — initial state already covers mount
    // and the pane remounts per inspected feature (react-hooks/set-state-in-effect).
    (async () => {
      try {
        const [hRes, fRes] = await Promise.all([
          fetch(`${apiUrl}/v1/forecast/history?${scopeParam}&hours=48`, {
            cache: "no-store",
            signal: controller.signal,
          }),
          fetch(
            `${apiUrl}/v1/forecast/forecast?${scopeParam}&steps=${steps}&cap=max`,
            {
              cache: "no-store",
              signal: controller.signal,
            }
          ),
        ]);
        if (!hRes.ok || !fRes.ok) throw new Error(`HTTP ${hRes.status}/${fRes.status}`);
        const h = (await hRes.json()) as { series?: Record<string, Array<{ t: string; y: number }>> };
        const f = (await fRes.json()) as { paths?: Record<string, Array<{ t: string; pred: number; pct: number }>> };
        if (!cancelled) {
          setHistory(h.series?.[scopeKey] ?? []);
          setPaths(f.paths?.[scopeKey] ?? []);
          setState("ok");
        }
      } catch (err) {
        if (!cancelled && (err as Error).name !== "AbortError") setState("unavailable");
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [apiUrl, scopeKey, scopeParam, steps]);

  if (state === "loading") {
    return <p className="telecom-inspector-note">Chargement de la prévision…</p>;
  }
  if (state === "unavailable" || (history.length === 0 && paths.length === 0)) {
    return <p className="telecom-inspector-note">Prévision indisponible pour ce site.</p>;
  }
  const W = 320;
  const H = 140;
  const PAD = 8;
  const allY = [...history.map((p) => p.y), ...paths.map((p) => p.pred)];
  const maxY = Math.max(...allY, 1);
  const n = history.length + paths.length;
  const x = (i: number) => PAD + (i / Math.max(1, n - 1)) * (W - 2 * PAD);
  const y = (v: number) => H - PAD - (v / maxY) * (H - 2 * PAD);
  const histPts = history.map((p, i) => `${x(i).toFixed(1)},${y(p.y).toFixed(1)}`).join(" ");
  const fcPts = paths.map((p, i) => `${x(history.length + i).toFixed(1)},${y(p.pred).toFixed(1)}`).join(" ");
  const warnY = y(maxY * 0.85);
  return (
    <div className="telecom-site-inspector" data-testid="forecast-inspector">
      <SiteSection title="Trafic et prévision" open>
        <div className="network-visualization-modes" role="group" aria-label="Horizon de prévision">
          {[1, 2, 3, 4, 5].map((h) => (
            <button
              key={h}
              type="button"
              className={steps === h ? "is-active" : ""}
              aria-pressed={steps === h}
              onClick={() => setSteps(h)}
            >
              +{h} h
            </button>
          ))}
        </div>
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Historique et prévision du trafic">
          <line x1={PAD} y1={warnY} x2={W - PAD} y2={warnY} stroke="#f59e0b" strokeDasharray="4 3" strokeWidth="1" />
          {histPts && <polyline points={histPts} fill="none" stroke="#16a34a" strokeWidth="2" />}
          {fcPts && <polyline points={fcPts} fill="none" stroke="#7c3aed" strokeWidth="2" strokeDasharray={history.length ? "" : undefined} />}
        </svg>
        <div className="telecom-metric-grid">
          <SiteField label="Historique" value={`${history.length} h observées`} />
          <SiteField label="Horizon" value={paths.length ? `+${paths.length} h (LSTM)` : "Inconnu"} />
          <SiteField
            label="Pic prévu"
            value={paths.length ? Math.max(...paths.map((p) => p.pct)).toFixed(1) + " %" : "Inconnu"}
          />
        </div>
        <p className="telecom-inspector-note">Vert : observé · Violet : prévu · Pointillés ambre : seuil 85 %.</p>
        <p className="telecom-inspector-note">Le % est relatif au maximum observé (proxy, pas la capacité radio réelle) : un dépassement de 100 % signifie un pic supérieur à tout l&apos;historique, fréquent sur les petites cellules.</p>
      </SiteSection>
    </div>
  );
}
