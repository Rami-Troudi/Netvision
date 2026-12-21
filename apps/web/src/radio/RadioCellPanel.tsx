import { useMemo, useState } from "react";

import {
  CELL_STATE_CSS,
  CELL_STATE_LABELS,
  estimateAction,
  formatNumber,
  recommendActions,
  RADIO_ACTIONS,
  type ActionEstimate,
  type RadioCell,
} from "./radioModel";
import { ACTION_LABELS, HORIZON_LABELS, exclusionReason, useCellRadioDetail, type CellRadioDetail } from "./recommendationsApi";

interface RadioCellPanelProps {
  apiUrl: string;
  cell: RadioCell;
  period: string | null;
  technology: string;
  onClose: () => void;
}

function EstimateResult({ estimate }: { estimate: ActionEstimate }) {
  if (estimate.prbAfter === null) {
    return <p className="radio-footnote">Action consultative : le cahier ne fixe pas de taux de récupération, aucune estimation n’est produite.</p>;
  }
  const max = 100;
  const bar = (value: number | null) => `${Math.min(100, ((value ?? 0) / max) * 100)}%`;
  return (
    <div className="radio-estimate" data-testid="radio-estimate">
      <div className="radio-estimate-grid">
        <span />
        <strong>Avant</strong>
        <strong>Après</strong>
        <span>Charge PRB</span>
        <span>{formatNumber(estimate.prbBefore, 1, "%")}</span>
        <span className="radio-after">{formatNumber(estimate.prbAfter, 1, "%")}</span>
        <span>Débit DL</span>
        <span>{formatNumber(estimate.throughputBefore, 1)}</span>
        <span className="radio-after">{formatNumber(estimate.throughputAfter, 1)}</span>
      </div>
      <div className="radio-estimate-bars" aria-hidden="true">
        <div><i style={{ width: bar(estimate.prbBefore) }} className="before" /></div>
        <div><i style={{ width: bar(estimate.prbAfter) }} className="after" /></div>
      </div>
      <p className="radio-footnote">
        Récupéré : {formatNumber(estimate.recoveredUsers, 2)} utilisateurs · {formatNumber(estimate.recoveredTraffic, 2)} trafic DL (unité source).
        Estimation indicative à partir du taux de récupération du cahier ({Math.round((estimate.action.recoveryRate ?? 0) * 100)} %) ; ce n’est pas une simulation radio.
      </p>
    </div>
  );
}

const bandName = (layer: string) => /^[a-z]+\d+$/.test(layer) ? layer.toUpperCase() : layer;

function PublishedDetail({ detail }: { detail: CellRadioDetail }) {
  const { assessment: a, config, recommendations, neighbours } = detail;
  const reason = exclusionReason(a);
  const partnerName = (key?: string) => {
    const match = neighbours.find((n) => n.neighbour_cell_key === key);
    return match ? match.cell_name ?? match.neighbour_cell_key : null;
  };
  const tilt = config && (config.tilt_mech_deg !== null || config.tilt_elec_deg !== null)
    ? (config.tilt_mech_deg ?? 0) + (config.tilt_elec_deg ?? 0) : null;
  return (
    <>
      <section className="radio-card" data-testid="radio-published-recommendations">
        <h4>Recommandations <span className="radio-count">{recommendations.length}</span></h4>
        <p className="radio-footnote">
          {a.chronic && <>Priorité {a.priority} · congestionnée {a.congested_days} jours sur {a.days_observed} · {formatNumber(a.ue_affected, 1)} UE et {formatNumber(a.gb_lost_month, 0, "Go/mois")} concernés. </>}
          {reason}
        </p>
        {recommendations.length > 0 && (
          <ol className="radio-recos">
            {recommendations.map((item) => {
              const partner = partnerName(item.rationale.partner);
              return (
                <li key={item.action}>
                  <div className="radio-reco-head">
                    <strong>{ACTION_LABELS[item.action] ?? item.action}</strong>
                    <span className={`radio-badge ${item.kind.toLowerCase()}`}>{item.kind}</span>
                  </div>
                  <p>
                    {item.is_primary ? `Action proposée · rang national ${item.national_rank ?? "—"}` : "Alternative"} · {HORIZON_LABELS[item.horizon] ?? item.horizon}
                    {partner && ` · vers ${partner} (PRB ${formatNumber(item.rationale.partner_prb_p95 ?? null, 0, "%")})`}
                    {item.rationale.missing_bands && ` · bande(s) : ${item.rationale.missing_bands.map((band) => bandName(detail.band_layers[band] ?? band)).join(", ")}`}
                  </p>
                  <p className="radio-reco-gain">
                    {formatNumber(item.ue_recovered, 1)} UE · {formatNumber(item.gb_recovered_month, 0)} Go/mois · PRB après {formatNumber(item.after_prb, 0, "%")}
                    {item.clears_congestion ? "" : " (reste au-dessus du seuil)"}
                  </p>
                </li>
              );
            })}
          </ol>
        )}
      </section>
      {config && (
        <section className="radio-card">
          <h4>Réglages du secteur</h4>
          <dl className="radio-metrics">
            <div><dt>Bande · secteur</dt><dd>{bandName(config.layer ?? config.band ?? "—")} · {config.sector ?? "—"}</dd></div>
            <div><dt>Azimut</dt><dd>{formatNumber(config.azimuth_deg, 0, "°")}</dd></div>
            <div><dt>Tilt total</dt><dd>{formatNumber(tilt, 1, "°")}</dd></div>
            <div><dt>Hauteur</dt><dd>{formatNumber(config.height_m, 0, "m")}</dd></div>
            <div><dt>Puissance max</dt><dd>{formatNumber(config.max_power_dbm, 1, "dBm")}</dd></div>
          </dl>
        </section>
      )}
    </>
  );
}

export function RadioCellPanel({ apiUrl, cell, period, technology, onClose }: RadioCellPanelProps) {
  const detail = useCellRadioDetail(apiUrl, cell.id);
  const recommendations = useMemo(() => recommendActions(cell), [cell]);
  const [actionId, setActionId] = useState<string>(recommendations[0]?.action.id ?? RADIO_ACTIONS[0].id);
  const [estimate, setEstimate] = useState<ActionEstimate | null>(null);
  const action = RADIO_ACTIONS.find((a) => a.id === actionId) ?? RADIO_ACTIONS[0];
  const opex = recommendations.filter((r) => r.action.family === "OPEX");
  const capex = recommendations.filter((r) => r.action.family === "CAPEX");

  const run = (id: string) => {
    const chosen = RADIO_ACTIONS.find((a) => a.id === id);
    if (!chosen) return;
    setActionId(id);
    setEstimate(estimateAction(cell, chosen));
  };

  return (
    <aside className="radio-cell-panel" data-testid="radio-cell-panel" aria-label={`Cellule ${cell.cellName}`}>
      <header>
        <div>
          <span className="radio-eyebrow">Cellule {technology} · {period ?? "—"}</span>
          <h3>{cell.cellName}</h3>
          <span className="radio-sub">{cell.siteId ?? "Site inconnu"}{cell.nodeName ? ` · ${cell.nodeName}` : ""}</span>
        </div>
        <button type="button" className="radio-close" onClick={onClose} aria-label="Fermer la cellule">×</button>
      </header>

      <p className="radio-state-pill" style={{ borderColor: CELL_STATE_CSS[cell.state] }}>
        <span className="radio-swatch" style={{ background: CELL_STATE_CSS[cell.state] }} />
        {CELL_STATE_LABELS[cell.state]}
      </p>

      <div className="radio-kpis">
        <div><span>Charge PRB DL</span><strong>{formatNumber(cell.prb, 1, "%")}</strong></div>
        <div><span>Débit DL</span><strong>{formatNumber(cell.throughput, 1)}</strong></div>
        <div><span>Utilisateurs actifs</span><strong>{formatNumber(cell.users, 1)}</strong></div>
        <div><span>CQI</span><strong>{formatNumber(cell.cqi, 1)}</strong></div>
        <div><span>Trafic DL</span><strong>{formatNumber(cell.traffic, 1)}</strong></div>
      </div>

      {detail.state === "ready" ? (
        <PublishedDetail detail={detail.data} />
      ) : detail.state === "loading" ? (
        <p className="radio-footnote">Chargement des recommandations…</p>
      ) : (
        <section className="radio-card">
          <h4>Recommandations <span className="radio-count">{recommendations.length}</span></h4>
          {recommendations.length === 0 ? (
            <p className="radio-footnote">Aucune action recommandée : la cellule n’est pas au-dessus du seuil de charge.</p>
          ) : (
            <>
              {[["OPEX · optimisation", opex], ["CAPEX · capacité", capex]].map(([title, items]) => (
                <div key={title as string} className="radio-reco-group">
                  <h5>{title as string}</h5>
                  <ol className="radio-recos">
                    {(items as ActionEstimate[]).map((item) => (
                      <li key={item.action.id}>
                        <div className="radio-reco-head">
                          <strong>{item.action.label}</strong>
                          <span className={`radio-badge ${item.action.family.toLowerCase()}`}>{item.action.recoveryRate === null ? "consultatif" : `↑${Math.round(item.action.recoveryRate * 100)} %`}</span>
                        </div>
                        <p>{item.action.description}</p>
                        {item.action.recoveryRate !== null && (
                          <p className="radio-reco-gain">Gain estimé : {formatNumber(item.recoveredUsers, 2)} UE · {formatNumber(item.recoveredTraffic, 2)} trafic</p>
                        )}
                        <button type="button" className="radio-primary" onClick={() => run(item.action.id)}>Estimer cette action</button>
                      </li>
                    ))}
                  </ol>
                </div>
              ))}
            </>
          )}
        </section>
      )}

      <section className="radio-card">
        <h4>Simulateur d’action</h4>
        <div className="radio-sim-row">
          <select value={actionId} onChange={(event) => setActionId(event.target.value)} aria-label="Action à estimer">
            {RADIO_ACTIONS.map((a) => <option key={a.id} value={a.id}>{a.family} · {a.label}</option>)}
          </select>
          <button type="button" className="radio-primary" onClick={() => run(action.id)}>Lancer l’estimation</button>
        </div>
        {estimate && estimate.action.id === actionId && <EstimateResult estimate={estimate} />}
      </section>
    </aside>
  );
}
