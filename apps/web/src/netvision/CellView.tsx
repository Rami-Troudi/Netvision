import { cellShortLabel, V3_EXCLUSION_LABELS, type V3CellDetail, type V3Recommendation, type V3Validation } from "../radio/v3Model";
import { ActionPanel } from "./ActionPanel";
import { fmt, placeLine, shortDay, siteTitle } from "./netvisionModel";

interface Props {
  apiUrl: string;
  cellKey: string;
  item: V3Recommendation | null;
  detail: V3CellDetail | null;
  loading: boolean;
  validation: V3Validation | null;
  onBack: () => void;
  onSelect: (cellKey: string) => void;
}

function DayBars({ series }: { series: V3CellDetail["series"] }) {
  return (
    <figure className="nv-daybars">
      <div className="nv-bars nv-bars-large" role="img"
        aria-label={`Charge à l’heure chargée sur ${series.length} jours, ${series.filter((d) => d.congested).length} jours congestionnés`}>
        {series.map((d) => (
          <span key={d.day} className={d.congested ? "hot" : ""} title={`${shortDay(d.day)} : ${fmt(d.prb, 0)} %${d.congested ? ", congestionnée" : ""}`}
            style={{ height: `${Math.max(4, Math.min(100, d.prb ?? 0))}%` }} />
        ))}
        <i style={{ bottom: "80%" }} />
      </div>
      <figcaption>
        <span>{shortDay(series[0]?.day)}</span>
        <span className="nv-legend"><b className="hot" /> saturée · seuil 80 %</span>
        <span>{shortDay(series.at(-1)?.day)}</span>
      </figcaption>
    </figure>
  );
}

/** One cell: what is wrong, what to do about it, and the details on demand. */
export function CellView({ apiUrl, cellKey, item, detail, loading, validation, onBack, onSelect }: Props) {
  const cfg = detail?.config;
  const cong = detail?.congestion;
  const rec = detail?.recommendation;
  const title = item ? `${siteTitle(item)} · ${cellShortLabel(cellKey)}` : cfg ? `${siteTitle({ site_id: cfg.site_id, site_name: null })} · ${cellShortLabel(cellKey)}` : cellShortLabel(cellKey);
  return (
    <section className="nv-cell" aria-labelledby="nv-cell-title" data-testid="nv-cell">
      <button type="button" className="nv-back" onClick={onBack}>← Toutes les cellules</button>
      <header className="nv-cell-head">
        <h2 id="nv-cell-title" tabIndex={-1}>{title}</h2>
        <p className="nv-muted">
          {[item ? placeLine(item) : null, cfg ? `${cfg.technology} ${cfg.band}` : null].filter(Boolean).join(" · ")}
        </p>
      </header>

      {loading && !detail && <p className="nv-muted">Chargement…</p>}

      {cfg && cong && (
        <>
          <section className="nv-section" aria-labelledby="nv-problem-title">
            <h3 id="nv-problem-title">Le problème</h3>
            <p className="nv-lead">
              {cong.priority && <span className={`nv-prio ${cong.priority === "P0" ? "p0" : "p1"}`}>{cong.priority === "P0" ? "Urgente" : "Normale"}</span>}
              Saturée <strong>{cong.days_congested} jours sur {cong.days_observed}</strong> à l’heure chargée.
            </p>
            <DayBars series={detail.series} />
            <dl className="nv-figures">
              <div><dt>Utilisateurs gênés / mois</dt><dd>{fmt(cong.lost_users_month)}</dd></div>
              <div><dt>Charge les jours saturés</dt><dd>{fmt(cong.mean_prb_congested, 0)} %</dd></div>
              <div><dt>Qualité radio (CQI)</dt><dd>{fmt(cong.median_cqi)}</dd></div>
            </dl>
            {rec?.exclusion && (
              <p className="nv-warn">
                Pas d’action de capacité : {V3_EXCLUSION_LABELS[rec.exclusion]?.toLowerCase() ?? rec.exclusion}. Le problème vient d’ailleurs.
              </p>
            )}
          </section>

          {!rec?.exclusion && <ActionPanel key={cellKey} apiUrl={apiUrl} cellKey={cellKey} validation={validation} />}

          <details className="nv-details nv-section">
            <summary>Réglages actuels et cellules du site</summary>
            <dl className="nv-config">
              <div><dt>Bande</dt><dd>{cfg.band}, {fmt(cfg.bandwidth_mhz, 0)} MHz</dd></div>
              <div><dt>Azimut</dt><dd>{fmt(cfg.azimuth_deg, 0)}°</dd></div>
              <div><dt>Tilt</dt><dd>{fmt(cfg.tilt_deg)}°</dd></div>
              <div><dt>Hauteur</dt><dd>{fmt(cfg.height_m, 0)} m</dd></div>
              <div><dt>Puissance</dt><dd>{fmt(cfg.power_dbm)} / {fmt(cfg.max_power_dbm)} dBm</dd></div>
            </dl>
            <ul className="nv-site-cells">
              {detail.site_cells.map((c) => (
                <li key={c.cell_key}>
                  <button type="button" aria-current={c.cell_key === cellKey ? "true" : undefined} onClick={() => onSelect(c.cell_key)}>
                    <span>{cellShortLabel(c.cell_key)}</span>
                    <span className="nv-muted">{fmt(c.mean_prb, 0)} % de charge moyenne{c.priority ? ` · ${c.priority === "P0" ? "urgente" : "à traiter"}` : ""}</span>
                  </button>
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
    </section>
  );
}
