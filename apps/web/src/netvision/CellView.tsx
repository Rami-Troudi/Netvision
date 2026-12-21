import { cellShortLabel, type V3CellDetail, type V3Recommendation, type V3Validation } from "../radio/v3Model";
import { ActionPanel } from "./ActionPanel";
import { fmt, placeLine, shortDay, siteTitle } from "./netvisionModel";

const CHRONIC_MIN_DAYS = 5;

/** Excluded cells: why adding capacity would not help, and what to check instead. */
const EXCLUSION_ADVICE: Record<string, string> = {
  coverage_limited:
    "Ajouter de la capacité n’aiderait pas : la qualité radio est faible (CQI bas). À vérifier d’abord : couverture, obstacles, interférences, réglage de l’antenne.",
  core_limited:
    "Ajouter de la capacité n’aiderait pas : les connexions au cœur de réseau échouent (S1). À vérifier d’abord : lien de transmission et cœur de réseau.",
};

interface Props {
  apiUrl: string;
  cellKey: string;
  item: V3Recommendation | null;
  detail: V3CellDetail | null;
  loading: boolean;
  missing: boolean;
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
          <span key={d.day} className={d.congested ? "hot" : ""} title={`${shortDay(d.day)} : ${fmt(d.prb, 0)} %${d.congested ? ", saturée" : ""}`}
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
export function CellView({ apiUrl, cellKey, item, detail, loading, missing, validation, onBack, onSelect }: Props) {
  const cfg = detail?.config;
  const cong = detail?.congestion;
  const rec = detail?.recommendation;
  const site = cfg ?? item;
  const title = site ? `${siteTitle({ site_id: site.site_id, site_name: site.site_name ?? null })} · ${cellShortLabel(cellKey)}` : cellShortLabel(cellKey);
  const place = site ? placeLine({ delegation_name: site.delegation_name ?? null, governorate_name: site.governorate_name ?? null }) : "";
  return (
    <section className="nv-cell" aria-labelledby="nv-cell-title" data-testid="nv-cell">
      <button type="button" className="nv-back" onClick={onBack}>← Toutes les cellules</button>
      <header className="nv-cell-head">
        <h2 id="nv-cell-title" tabIndex={-1}>{title}</h2>
        <p className="nv-muted">
          {[place, cfg ? `${cfg.technology} ${cfg.band}` : null].filter(Boolean).join(" · ")}
        </p>
      </header>

      {loading && !detail && <p className="nv-muted">Chargement…</p>}
      {missing && <p className="nv-error" role="alert">Cellule introuvable dans le jeu de données actuel.</p>}

      {cfg && cong && (
        <>
          <section className="nv-section" aria-labelledby="nv-problem-title">
            <h3 id="nv-problem-title">Le problème</h3>
            <p className="nv-lead">
              {cong.priority === "P0" && <><span className="nv-urgent">Urgente</span>{" "}</>}
              Saturée <strong>{cong.days_congested} {cong.days_congested > 1 ? "jours" : "jour"} sur {cong.days_observed}</strong> à l’heure chargée.
            </p>
            <DayBars series={detail.series} />
            <dl className="nv-figures">
              <div><dt>Utilisateurs gênés / mois</dt><dd>{fmt(cong.lost_users_month)}</dd></div>
              <div><dt>Charge les jours saturés</dt><dd>{fmt(cong.mean_prb_congested, 0)} %</dd></div>
              <div><dt>Qualité radio (CQI)</dt><dd>{fmt(cong.median_cqi)}<small>{cong.median_cqi == null ? "" : cong.median_cqi < 7 ? "faible" : cong.median_cqi < 10 ? "correcte" : "bonne"}</small></dd></div>
            </dl>
            {rec?.exclusion && (
              <p className="nv-warn">
                {EXCLUSION_ADVICE[rec.exclusion] ?? `Pas d’action de capacité (${rec.exclusion}).`}
              </p>
            )}
            {!cong.chronic && !rec && (
              <p className="nv-ok">Pas de congestion chronique (moins de {CHRONIC_MIN_DAYS} jours saturés) : aucune action nécessaire.</p>
            )}
          </section>

          {cong.chronic && !rec?.exclusion && <ActionPanel key={cellKey} apiUrl={apiUrl} cellKey={cellKey} validation={validation} />}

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
