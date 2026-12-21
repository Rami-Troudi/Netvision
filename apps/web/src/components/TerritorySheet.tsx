import { useEffect, useId } from "react";
import type { AdminDetail, AdminUnit } from "../types/admin";
import type { TerritorialMetric, TerritorialSummary } from "../types/territory";
import { adminLevelFr, formatInsValue, insLabelFr } from "../i18n";
import { TerritoryDerivedMetrics } from "./TerritoryDerivedMetrics";
import { IconClose, IconMapPin, IconChevronRight } from "./icons";

interface TerritorySheetProps {
  apiUrl: string;
  territory: AdminDetail;
  summary: TerritorialSummary | null;
  loading: boolean;
  onClose: () => void;
  onClearFocus: () => void;
  onSelectAdminUnit: (unit: AdminUnit | { code: string }) => void;
  onShowMetric: (metric: TerritorialMetric) => void;
}

function formatMetric(metric: TerritorialMetric): string {
  if ((metric.value_status !== "available" && metric.value_status !== "partial") || metric.value === null) return "Non disponible";
  if (metric.map_indicator_id && metric.unit) return formatInsValue(metric.value, metric.unit);
  return `${metric.value.toLocaleString("fr-FR", { maximumFractionDigits: 2 })}${metric.unit ? ` ${metric.unit}` : ""}`;
}

function metricLabel(metric: TerritorialMetric): string {
  return metric.map_indicator_id ? insLabelFr(metric.map_indicator_id, metric.label) : metric.label;
}

function metricHasData(metric: TerritorialMetric): boolean {
  return (metric.value_status === "available" || metric.value_status === "partial")
    && (metric.value !== null || Boolean(metric.dimensions && Object.keys(metric.dimensions).length));
}

const overviewPriority = [
  "population_total",
  "households_total",
  "unemployment_rate",
  "internet_usage_rate",
  "ghs_pop",
  "ghs_built_s",
  "elevation",
];

export function TerritorySheet({ apiUrl, territory, summary, loading, onClose, onClearFocus, onSelectAdminUnit, onShowMetric }: TerritorySheetProps) {
  const titleId = useId();
  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [onClose]);

  const availableMetrics = summary?.themes.flatMap((theme) => theme.metrics).filter(metricHasData) ?? [];
  const overviewMetrics = [...availableMetrics].sort((a, b) => {
    const aIndex = overviewPriority.indexOf(a.id);
    const bIndex = overviewPriority.indexOf(b.id);
    return (aIndex < 0 ? overviewPriority.length : aIndex) - (bIndex < 0 ? overviewPriority.length : bIndex);
  }).slice(0, 6);
  const visibleThemes = summary?.themes
    .map((theme) => ({ ...theme, metrics: theme.metrics.filter(metricHasData) }))
    .filter((theme) => theme.metrics.length > 0) ?? [];
  return (
    <section className="unified-inspector territory-sheet" role="dialog" aria-modal="false" aria-labelledby={titleId}>
      <header className="inspector-header territory-sheet-header">
        <div className="inspector-title-area">
          <span className="feature-type-badge">Fiche territoire</span>
          <h2 id={titleId} className="inspector-title">{territory.name_fr}</h2>
          {territory.name_ar && <span className="territory-name-ar" lang="ar" dir="rtl">{territory.name_ar}</span>}
          <span className="territory-meta">{adminLevelFr(territory.admin_level)} · {territory.code}</span>
        </div>
        <button type="button" onClick={onClose} className="inspector-close-btn" aria-label="Fermer la fiche territoire"><IconClose size={16} /></button>
      </header>
      <div className="inspector-content territory-sheet-content">
        <nav className="territory-inline-breadcrumb" aria-label="Hiérarchie territoriale">
          <span>Tunisie</span><span>›</span>
          {(territory.ancestors ?? []).map((ancestor) => <span key={ancestor.code}><button type="button" onClick={() => onSelectAdminUnit(ancestor)}>{ancestor.name_fr}</button><span>›</span></span>)}
          <strong>{territory.name_fr}</strong>
        </nav>

        <section className="territory-section">
          <h3>Vue d’ensemble</h3>
          {loading ? <p className="territory-muted">Chargement des données gouvernées…</p> : (
            <div className="territory-overview-grid">
              {overviewMetrics.map((metric) => <div key={metric.id} className="territory-overview-metric"><span>{metricLabel(metric)}</span><strong>{formatMetric(metric)}</strong></div>)}
              {overviewMetrics.length === 0 && <p className="territory-muted">Aucune métrique disponible pour ce niveau.</p>}
            </div>
          )}
        </section>

        {visibleThemes.map((theme) => (
          <details className="territory-section territory-collapsible" key={theme.id}>
            <summary><span>{theme.label}</span><small>{theme.metrics.length}</small></summary>
            <div className="territory-metric-list">
              {theme.metrics.map((metric) => (
                <article className="territory-metric" key={metric.id}>
                  <div><span>{metricLabel(metric)}</span><strong className={metric.value_status === "partial" ? "metric-partial" : ""}>{formatMetric(metric)}</strong></div>
                  {metric.dimensions && <div className="territory-dimension-list">{Object.entries(metric.dimensions).map(([label, value]) => <span key={label}>{label}: {value.toLocaleString("fr-FR", { maximumFractionDigits: 2 })}</span>)}</div>}
                  {metric.territorial_scope === "parent_context" && <small>Contexte du niveau {metric.source_admin_level ? adminLevelFr(metric.source_admin_level) : "parent"} : {metric.source_admin_name}</small>}
                  {metric.territorial_scope === "derived_aggregation" && <small>{metric.aggregation_method === "sum" ? "Somme" : metric.aggregation_method === "ratio_recompute" ? "Ratio recalculé" : "Agrégation gouvernée"} de {metric.aggregation_count} {metric.source_admin_level ? adminLevelFr(metric.source_admin_level).toLowerCase() : "unités"}{metric.coverage_ratio !== null && metric.coverage_ratio !== undefined ? ` · couverture ${(metric.coverage_ratio * 100).toFixed(0)} %` : ""}</small>}
                  {metric.territorial_scope === "derived_spatial" && <small>Donnée spatiale dérivée / modélisée</small>}
                  {(metric.map_overlay_id || metric.map_indicator_id) && <button type="button" className="territory-map-link" onClick={() => onShowMetric(metric)}>Afficher sur la carte</button>}
                </article>
              ))}
            </div>
          </details>
        ))}

        <TerritoryDerivedMetrics apiUrl={apiUrl} code={territory.code} />

        <details className="territory-section territory-collapsible">
          <summary><span>Hiérarchie</span><small>{territory.children.length}</small></summary>
          {territory.parent && <button type="button" className="parent-nav-btn" onClick={() => onSelectAdminUnit(territory.parent!)}><IconMapPin size={13} /> Parent : {territory.parent.name_fr}<IconChevronRight size={13} /></button>}
          <div className="territory-children">{territory.children.map((child) => <button type="button" key={child.code} onClick={() => onSelectAdminUnit(child)}>{child.name_fr}</button>)}</div>
        </details>

        <details className="territory-section territory-collapsible territory-provenance">
          <summary><span>Sources & provenance</span></summary>
          <p>Géométrie administrative provisoire, réconciliée avec le découpage RGPH 2024. Elle ne constitue pas une géométrie officielle JORT/INS.</p>
          <p>Les statistiques INS conservent leur niveau administratif et leur année de référence. Les données spatiales sont identifiées comme modélisées ou issues de télédétection.</p>
        </details>
        <button type="button" className="territory-clear-focus" onClick={onClearFocus}>Quitter le focus</button>
      </div>
    </section>
  );
}
