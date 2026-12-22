import { formatNumber } from "./radioModel";
import { V3Simulator } from "./V3Simulator";
import { cellShortLabel, V3_EXCLUSION_LABELS, type V3Alternative, type V3CellDetail } from "./v3Model";

interface Props {
  apiUrl: string;
  cellKey: string;
  detail: V3CellDetail | null;
  loading: boolean;
  onClose: () => void;
  onSelect: (cellKey: string) => void;
}

function PrbStrip({ series }: { series: V3CellDetail["series"] }) {
  return (
    <div className="v3-strip" role="img" aria-label="Charge PRB à l’heure chargée, jour par jour">
      {series.map((d) => (
        <span key={d.day} title={`${d.day} · PRB ${formatNumber(d.prb, 1, "%")}${d.congested ? " · congestionnée" : ""}`}
          className={d.congested ? "congested" : ""} style={{ height: `${Math.max(4, Math.min(100, d.prb ?? 0))}%` }} />
      ))}
      <i className="v3-strip-threshold" style={{ bottom: "80%" }} />
    </div>
  );
}

function Gain({ users, gb }: { users: number | null; gb: number | null }) {
  if (users === null) return <span>Estimation non disponible (taux non défini par le cahier)</span>;
  return <span>+{formatNumber(users, 1)} UE · +{formatNumber(gb, 1)} Go / mois</span>;
}

export function V3CellPanel({ apiUrl, cellKey, detail, loading, onClose, onSelect }: Props) {
  const cfg = detail?.config;
  const cong = detail?.congestion;
  const rec = detail?.recommendation;
  return (
    <aside className="radio-cell-panel v3-cell-panel" data-testid="v3-cell-panel" aria-label={`Cellule ${cellKey}`}>
      <header>
        <div>
          <span className="radio-eyebrow">Recommandation V3{detail?.is_synthetic ? " · synthétique" : ""}</span>
          <h3>{cellShortLabel(cellKey)}</h3>
          <span className="radio-sub">{cfg ? `${cfg.site_id} · ${cfg.technology}` : cellKey}</span>
        </div>
        <button type="button" className="radio-close" onClick={onClose} aria-label="Fermer la cellule">×</button>
      </header>
      {loading && !detail && <p className="radio-footnote">Chargement…</p>}
      {cfg && cong && (
        <>
          <p className="radio-state-pill" style={{ borderColor: cong.priority === "P0" ? "var(--state-congested)" : "var(--state-high-load)" }}>
            <span className="radio-swatch" style={{ background: cong.priority === "P0" ? "var(--state-congested)" : "var(--state-high-load)" }} />
            {cong.chronic ? `${cong.priority} · congestion chronique` : "Non chronique"} · {cong.days_congested}/{cong.days_observed} jours
          </p>
          <PrbStrip series={detail.series} />
          <div className="radio-kpis">
            <div><span>PRB moyen (jours congestionnés)</span><strong>{formatNumber(cong.mean_prb_congested, 1, "%")}</strong></div>
            <div><span>UE impactés / mois</span><strong>{formatNumber(cong.lost_users_month, 1)}</strong></div>
            <div><span>Go impactés / mois</span><strong>{formatNumber(cong.lost_gb_month, 1)}</strong></div>
            <div><span>CQI médian</span><strong>{formatNumber(cong.median_cqi, 1)}</strong></div>
            <div><span>TA p90 médian</span><strong>{formatNumber(cong.median_ta_p90_m, 0, "m")}</strong></div>
          </div>

          <section className="radio-card">
            <h4>Action recommandée</h4>
            {rec?.exclusion && <p className="radio-footnote">Exclue des actions de capacité : {V3_EXCLUSION_LABELS[rec.exclusion] ?? rec.exclusion}.</p>}
            {rec?.action_id && (
              <ol className="radio-recos">
                <li>
                  <div className="radio-reco-head">
                    <strong>{rec.label}</strong>
                    <span className={`radio-badge ${(rec.family ?? "").toLowerCase()}`}>{rec.family === "OPEX" ? "OPEX" : rec.recovery_rate === null ? "consultatif" : `↑${Math.round(rec.recovery_rate * 100)} %`}</span>
                  </div>
                  <p>{rec.reason}</p>
                  <p className="radio-reco-gain">{rec.family !== "OPEX" && <><Gain users={rec.recovered_users_month} gb={rec.recovered_gb_month} /> · </>}rang #{rec.rank ?? "—"}</p>
                  {rec.sim_target_days_after != null && (
                    <p className="radio-reco-gain">
                      Simulé : {rec.sim_target_days_before} → {rec.sim_target_days_after} jours congestionnés · {formatNumber(rec.sim_net_users_month ?? null, 1)} UE nets / mois
                      {rec.sim_newly_congested?.length ? ` · ${rec.sim_newly_congested.length} cellule(s) voisine(s) deviendraient congestionnées` : ""}
                    </p>
                  )}
                </li>
              </ol>
            )}
            {detail.helpers.length > 0 && (
              <>
                <h5>Cellules d’appui</h5>
                <ul className="radio-alerts">
                  {detail.helpers.map((h) => (
                    <li key={h.cell_key}>
                      <button type="button" onClick={() => onSelect(h.cell_key)}>
                        <span className="radio-alert-name">{h.site_id} · {cellShortLabel(h.cell_key)}</span>
                        <span className="radio-alert-meta">PRB moyen {formatNumber(h.mean_prb, 1, "%")} · azimut {formatNumber(h.azimuth_deg, 0, "°")} · tilt {formatNumber(h.tilt_deg, 1, "°")}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {(rec?.alternatives?.length ?? 0) > 0 && (
              <>
                <h5>Autres actions possibles</h5>
                <ol className="radio-recos">
                  {rec!.alternatives.map((a: V3Alternative) => (
                    <li key={a.action_id}>
                      <div className="radio-reco-head">
                        <strong>{a.label}</strong>
                        <span className={`radio-badge ${a.family.toLowerCase()}`}>{a.family}</span>
                      </div>
                      <p>{a.reason}{a.family !== "OPEX" && <> · <Gain users={a.recovered_users_month} gb={a.recovered_gb_month} /></>}</p>
                    </li>
                  ))}
                </ol>
              </>
            )}
            <p className="radio-footnote">OPEX d’abord quand une action est faisable, sinon bande → secteur → nouveau site. Gains = part de la charge au-delà de 80 % PRB × taux du cahier × faisabilité. Pas de valorisation financière.</p>
          </section>

          <V3Simulator
            key={cellKey}
            apiUrl={apiUrl}
            cellKey={cellKey}
            technology={cfg.technology}
            suggested={[rec?.action_id, ...(rec?.alternatives ?? []).map((a) => a.action_id)].filter((a): a is string => Boolean(a))}
          />

          <section className="radio-card">
            <h4>Paramètres de la cellule</h4>
            <dl className="radio-metrics">
              <div><dt>Bande · largeur</dt><dd>{cfg.band} · {formatNumber(cfg.bandwidth_mhz, 0, "MHz")}</dd></div>
              <div><dt>Azimut</dt><dd>{formatNumber(cfg.azimuth_deg, 0, "°")}</dd></div>
              <div><dt>Tilt total</dt><dd>{formatNumber(cfg.tilt_deg, 1, "°")}</dd></div>
              <div><dt>Hauteur</dt><dd>{formatNumber(cfg.height_m, 0, "m")}</dd></div>
              <div><dt>Puissance</dt><dd>{formatNumber(cfg.power_dbm, 1)} / {formatNumber(cfg.max_power_dbm, 1, "dBm")}</dd></div>
            </dl>
          </section>

          <section className="radio-card">
            <h4>Cellules du site</h4>
            <ul className="radio-alerts">
              {detail.site_cells.map((c) => (
                <li key={c.cell_key}>
                  <button type="button" className={c.cell_key === cellKey ? "selected" : ""} onClick={() => onSelect(c.cell_key)}>
                    <span className="radio-alert-name">{cellShortLabel(c.cell_key)} · {c.technology}</span>
                    <span className="radio-alert-meta">PRB moyen {formatNumber(c.mean_prb, 1, "%")} · {c.priority ?? "non chronique"} · azimut {formatNumber(c.azimuth_deg, 0, "°")}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </aside>
  );
}
