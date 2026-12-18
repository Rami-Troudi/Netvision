import { useEffect, useId, useState, type ReactNode } from "react";
import type { InspectedFeature } from "../types/overlay";
import type { AdminUnit } from "../types/admin";
import {
  IconClose,
  IconUsers,
  IconBarChart,
  IconMapPin,
  IconChevronDown,
  IconChevronUp,
  IconChevronRight,
} from "./icons";

interface InspectorProps {
  feature: InspectedFeature | null;
  onClose: () => void;
  onSelectAdminUnit?: (unit: AdminUnit | { code: string }) => void;
}

function SiteField({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="telecom-metric-item">
      <span className="telecom-metric-label">{label}</span>
      <span className="telecom-metric-val">{value === undefined || value === null || value === "" ? "Inconnu" : String(value)}</span>
    </div>
  );
}

function SiteSection({ title, children, open = false }: { title: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="telecom-inspector-section site-inspector-details" open={open}>
      <summary className="telecom-section-header">{title}</summary>
      <div className="site-inspector-section-body">{children}</div>
    </details>
  );
}

function SiteInventorySections({ isOrange, properties }: { isOrange: boolean; properties: Record<string, unknown> }) {
  const technologies = String(properties["Technologies"] ?? properties["Réseau"] ?? "");
  const hasTechnology = (technology: string) => technologies.includes(technology);
  return (
    <div className="telecom-site-inspector" data-testid="physical-site-inspector">
      <SiteSection title="SITE · Vue d’ensemble" open>
        <div className="telecom-pill-row">
          <span className="telecom-mock-badge">{isOrange ? "ORANGE — CONFIDENTIEL" : "RÉSEAU · SYNTHÉTIQUE"}</span>
        </div>
        <div className="telecom-metric-grid">
          <SiteField label="Identifiant" value={properties["Identifiant site"]} />
          <SiteField label="Nom" value={properties["Nom du site"]} />
          <SiteField label="Statut" value={properties["Statut"] ?? properties["Statut source"]} />
          <SiteField label="Mois de l’inventaire" value={properties["Mois de l’inventaire"] ?? properties["Référence"]} />
          <SiteField label="Gouvernorat" value={properties["Gouvernorat"]} />
          <SiteField label="Délégation" value={properties["Délégation"]} />
          <SiteField label="Longitude" value={properties["Longitude"]} />
          <SiteField label="Latitude" value={properties["Latitude"]} />
          {!isOrange && <SiteField label="Classe urbaine" value={properties["Classe urbaine"] ?? properties["Gouvernorat"]} />}
        </div>
      </SiteSection>

      <SiteSection title="Technologies & bandes" open>
        <div className="telecom-pill-row">
          {(["2G", "3G", "4G", "4G TDD", "5G"] as const).map((technology) => {
            const label = technology === "4G" && !isOrange ? "4G LTE" : technology;
            return <span key={label} className={`telecom-tech-pill ${hasTechnology(technology) ? "active" : "inactive"}`}>{label}</span>;
          })}
        </div>
        <div className="telecom-metric-grid">
          <SiteField label="Couches radio" value={properties["Couches radio"]} />
          <SiteField label="Secteurs / cellules" value={properties["Configuration"]} />
        </div>
      </SiteSection>

      <SiteSection title="Infrastructure">
        <div className="telecom-metric-grid">
          <SiteField label="Topologie du site" value={properties["Type site topo"]} />
          <SiteField label="Support / génie civil" value={properties["Type GC"] ?? properties["Infrastructure"]} />
          <SiteField label="Pylône / mât" value={properties["Type pylône"]} />
          <SiteField label="Hauteur" value={properties["Hauteur"]} />
          <SiteField label="Local" value={properties["Local"]} />
          <SiteField label="Partage" value={properties["Partage"]} />
          <SiteField label="Cohabitation" value={properties["Cohabitation"]} />
        </div>
      </SiteSection>

      <SiteSection title="Équipement">
        <div className="telecom-metric-grid">
          <SiteField label="Fabricant RAN" value={properties["Fabricant RAN"]} />
          <SiteField label="RRU" value={properties["RRU"]} />
          <SiteField label="Secteurs RRU" value={properties["Secteurs RRU"]} />
          <SiteField label="5G RRU" value={properties["5G RRU"]} />
          <SiteField label="AAU" value={properties["AAU"]} />
          <SiteField label="Contexte équipement" value={properties["Équipement"]} />
        </div>
      </SiteSection>

      <SiteSection title="Transmission">
        <div className="telecom-metric-grid">
          <SiteField label="Type" value={properties["Transmission"]} />
          <SiteField label="Capacité" value={properties["Capacité transmission (Mbps)"]} />
        </div>
      </SiteSection>

      {!isOrange && (
        <SiteSection title="Contexte synthétique">
          <div className="telecom-card-highlight">
            <div className="telecom-card-label">Population estimée dans l'emprise*</div>
            <div className="telecom-card-value">{String(properties["Population estimée dans l'emprise"] ?? "Indisponible")}</div>
            <div className="telecom-card-footnote">* Estimation issue de GHS-POP et de l’emprise simulée.</div>
          </div>
          <div className="telecom-metric-grid">
            <SiteField label="Portée simulée" value={properties["Portée simulée"] ?? properties["Portée mock"]} />
            <SiteField label="Surface emprise" value={properties["Surface de l'emprise"]} />
            <SiteField label="Densité" value={properties["Densité de population"]} />
            <SiteField label="Routes" value={properties["Routes dans l'emprise"]} />
            <SiteField label="Part bâtie" value={properties["Part bâtie"]} />
          </div>
        </SiteSection>
      )}

      <SiteSection title="Données & provenance">
        <div className="telecom-metric-grid">
          <SiteField label="Complétude" value={properties["Complétude (%)"]} />
          <SiteField label="Statut normalisé" value={properties["Statut normalisé"]} />
          <SiteField label="Type de source" value={properties["Type de source"]} />
        </div>
      </SiteSection>
    </div>
  );
}

function TerritorySections({
  feature,
  properties,
  onSelectAdminUnit,
}: {
  feature: InspectedFeature;
  properties: Record<string, unknown>;
  onSelectAdminUnit?: (unit: AdminUnit | { code: string }) => void;
}) {
  const popTotal = properties["Population totale (RGPH 2024)"] ?? properties["Population totale"] ?? properties["population"];
  const pop014 = properties["Population 0-14 ans (enfants)"] ?? properties["Population 0–14 ans"];
  const pop1564 = properties["Population 15-64 ans (actifs)"] ?? properties["Population 15–64 ans"];
  const pop65plus = properties["Population 65 ans et plus (seniors)"] ?? properties["Population 65+ ans"];

  const households = properties["Nombre de ménages"] ?? properties["Ménages"];
  const householdSize = properties["Taille moyenne des ménages"];
  const dwellingsTotal = properties["Nombre total de logements"] ?? properties["Logements"];
  const dwellingsOccupied = properties["Logements occupés"];

  const unemploymentRate = properties["Taux de chômage"] ?? properties["Chômage"];
  const internetRate = properties["Taux d'utilisation d'Internet"] ?? properties["Internet"];
  const activityRate = properties["Taux d'activité"] ?? properties["Activité"];

  const parseNum = (val: unknown): number | null => {
    if (typeof val === "number") return val;
    if (typeof val === "string") {
      const cleaned = val.replace(/[\s%]/g, "").replace(",", ".");
      const parsed = parseFloat(cleaned);
      return isNaN(parsed) ? null : parsed;
    }
    return null;
  };

  const parsedPop = parseNum(popTotal);
  const parsed014 = parseNum(pop014);
  const parsed1564 = parseNum(pop1564);
  const parsed65plus = parseNum(pop65plus);
  const parsedUnemployment = parseNum(unemploymentRate);
  const parsedInternet = parseNum(internetRate);

  const hasAgeBreakdown = parsed014 !== null && parsed1564 !== null && parsed65plus !== null && parsedPop !== null && parsedPop > 0;
  const pct014 = hasAgeBreakdown ? ((parsed014! / parsedPop!) * 100).toFixed(1) : null;
  const pct1564 = hasAgeBreakdown ? ((parsed1564! / parsedPop!) * 100).toFixed(1) : null;
  const pct65plus = hasAgeBreakdown ? ((parsed65plus! / parsedPop!) * 100).toFixed(1) : null;

  const handledKeys = new Set([
    "Nom", "Nom officiel", "Code", "Code administratif", "Niveau", "Niveau administratif",
    "Chef-lieu", "Capitale", "Unité parente", "Population totale (RGPH 2024)", "Population totale",
    "population", "Population masculine", "Population féminine", "Population 0-14 ans (enfants)",
    "Population 0–14 ans", "Population 15-64 ans (actifs)", "Population 15–64 ans",
    "Population 65 ans et plus (seniors)", "Population 65+ ans", "Densité de population", "Densité",
    "Nombre de ménages", "Ménages", "Taille moyenne des ménages", "Nombre total de logements",
    "Logements", "Logements occupés", "Taux de chômage", "Chômage", "Taux d'activité", "Activité",
    "Taux d'utilisation d'Internet", "Internet", "Niveau officiel INS", "Niveau de publication",
  ]);

  const extraEntries = Object.entries(properties).filter(
    ([key, value]) => !handledKeys.has(key) && value !== undefined && value !== null && value !== "" && key !== "Unité parente"
  );

  return (
    <div className="telecom-site-inspector" data-testid="territory-inspector">
      <SiteSection title="Aperçu territorial" open>
        <div className="telecom-metric-grid">
          <SiteField label="Nom" value={properties["Nom"] ?? properties["Nom officiel"] ?? feature.title} />
          <SiteField label="Code" value={properties["Code"] ?? properties["Code administratif"] ?? feature.id} />
          <SiteField label="Niveau administratif" value={properties["Niveau"] ?? properties["Niveau administratif"] ?? feature.featureType} />
          <SiteField label="Chef-lieu" value={properties["Chef-lieu"] ?? properties["Capitale"]} />
        </div>
        {feature.parentCode && onSelectAdminUnit && (
          <div className="inspector-parent-nav" style={{ marginTop: "6px" }}>
            <button
              type="button"
              className="parent-nav-btn"
              onClick={() => onSelectAdminUnit({ code: feature.parentCode! })}
            >
              <IconMapPin size={13} />
              <span>Niveau parent : <strong>{String(properties["Unité parente"] ?? feature.parentCode)}</strong></span>
              <IconChevronRight size={13} />
            </button>
          </div>
        )}
      </SiteSection>

      <SiteSection title="Démographie & Population" open>
        {parsedPop !== null && (
          <div className="inspector-kpi-card highlight-card">
            <div className="kpi-card-header">
              <span className="kpi-icon-pill"><IconUsers size={14} /></span>
              <span className="kpi-label">Population totale (RGPH 2024)</span>
            </div>
            <div className="kpi-main-metric">
              <span className="kpi-number">{parsedPop.toLocaleString("fr-FR")}</span>
              <span className="kpi-unit">habitants</span>
            </div>
            {hasAgeBreakdown && (
              <div className="age-distribution-section">
                <div className="age-bar-track">
                  <div className="age-bar-segment seg-children" style={{ width: `${pct014}%` }} title={`0–14 ans : ${pct014}%`} />
                  <div className="age-bar-segment seg-working" style={{ width: `${pct1564}%` }} title={`15–64 ans : ${pct1564}%`} />
                  <div className="age-bar-segment seg-seniors" style={{ width: `${pct65plus}%` }} title={`65+ ans : ${pct65plus}%`} />
                </div>
                <div className="age-legend-row">
                  <span className="age-label-item"><span className="dot dot-children" /> 0–14: <strong>{pct014}%</strong></span>
                  <span className="age-label-item"><span className="dot dot-working" /> 15–64: <strong>{pct1564}%</strong></span>
                  <span className="age-label-item"><span className="dot dot-seniors" /> 65+: <strong>{pct65plus}%</strong></span>
                </div>
              </div>
            )}
          </div>
        )}
        <div className="telecom-metric-grid" style={{ marginTop: "6px" }}>
          <SiteField label="Population masculine" value={properties["Population masculine"]} />
          <SiteField label="Population féminine" value={properties["Population féminine"]} />
          <SiteField label="Densité" value={properties["Densité de population"] ?? properties["Densité"]} />
        </div>
      </SiteSection>

      <SiteSection title="Ménages & Logements" open>
        <div className="telecom-metric-grid">
          <SiteField label="Nombre de ménages" value={households ? (parseNum(households)?.toLocaleString("fr-FR") ?? String(households)) : null} />
          <SiteField label="Taille moyenne" value={householdSize ? `${householdSize} pers./ménage` : null} />
          <SiteField label="Nombre total de logements" value={dwellingsTotal ? (parseNum(dwellingsTotal)?.toLocaleString("fr-FR") ?? String(dwellingsTotal)) : null} />
          <SiteField label="Logements occupés" value={dwellingsOccupied ? (parseNum(dwellingsOccupied)?.toLocaleString("fr-FR") ?? String(dwellingsOccupied)) : null} />
        </div>
      </SiteSection>

      <SiteSection title="Emploi & Équipement / Numérique" open>
        <div className="telecom-metric-grid">
          <SiteField label="Taux d'activité" value={activityRate ? (typeof activityRate === "number" ? `${activityRate.toFixed(1)} %` : String(activityRate)) : null} />
          <SiteField label="Taux de chômage" value={parsedUnemployment !== null ? `${parsedUnemployment.toFixed(1)} %` : null} />
          <SiteField label="Accès Internet" value={parsedInternet !== null ? `${parsedInternet.toFixed(1)} %` : null} />
        </div>
      </SiteSection>

      <SiteSection title="Source & Traçabilité">
        <div className="telecom-metric-grid">
          <SiteField label="Source" value="INS RGPH 2024" />
          <SiteField label="Maillage officiel" value={properties["Niveau officiel INS"] ?? properties["Niveau de publication"] ?? (feature.id.length > 4 ? "Délégation / Imada" : "Gouvernorat")} />
          <SiteField label="Millésime" value={feature.versionDate || "2024"} />
          <SiteField label="Autorité" value={feature.authority || "Officiel INS"} />
        </div>
      </SiteSection>

      {extraEntries.length > 0 && (
        <SiteSection title="Attributs complémentaires">
          <table className="inspector-props-table">
            <tbody>
              {extraEntries.map(([key, value]) => (
                <tr key={key}>
                  <th scope="row" className="prop-key">{key}</th>
                  <td className="prop-val">{String(value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </SiteSection>
      )}
    </div>
  );
}

export function Inspector({ feature, onClose, onSelectAdminUnit }: InspectorProps) {
  const titleId = useId();
  const [childrenOpen, setChildrenOpen] = useState(false);

  useEffect(() => {
    function handleEscape(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [onClose]);

  if (!feature) return null;

  const props = feature.properties;

  const popTotal = props["Population totale (RGPH 2024)"] ?? props["Population totale"] ?? props["population"];
  const households = props["Nombre de ménages"] ?? props["Ménages"];
  const dwellingsTotal = props["Nombre total de logements"] ?? props["Logements"];

  const isPhysicalSite = feature.featureType === "Site Orange (Confidentiel)" || feature.featureType === "Site synthétique";
  const isTerritory = !isPhysicalSite && (
    popTotal !== undefined
    || Boolean(households)
    || Boolean(dwellingsTotal)
    || feature.featureType === "Gouvernorat"
    || feature.featureType === "Délégation"
    || feature.featureType === "Imada"
    || Boolean(feature.dataset?.includes("INS"))
    || Boolean(feature.dataset?.includes("administratif"))
    || Boolean(props["Code"])
    || Boolean(props["Niveau"])
  );

  const authorityBadge = (() => {
    if (feature.authority === "official_tunisia") {
      return { label: "Officiel INS", className: "status-badge tag-authoritative" };
    }
    if (feature.authority === "modelled_global") {
      return { label: "Modélisé (source globale)", className: "status-badge tag-modelled" };
    }
    if (feature.geometryStatus === "provisional_derived") {
      return { label: "Géométrie provisoire", className: "status-badge tag-provisional" };
    }
    if (feature.geometryStatus === "authoritative") {
      return { label: "Officiel INS", className: "status-badge tag-authoritative" };
    }
    return { label: feature.geometryStatus || "Documenté", className: `status-badge tag-${feature.geometryStatus || "default"}` };
  })();

  return (
    <section
      className="unified-inspector selection-card"
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
    >
      <header className="inspector-header">
        <div className="inspector-title-area">
          <div className="type-badge-row">
            <span className="feature-type-badge">{feature.featureType}</span>
            <span className={authorityBadge.className}>
              {authorityBadge.label}
            </span>
          </div>
          <h2 id={titleId} className="inspector-title">{feature.title}</h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="inspector-close-btn"
          title="Fermer la fiche"
          aria-label="Fermer"
        >
          <IconClose size={16} />
        </button>
      </header>

      <div className="inspector-content">
        {/* Physical-site inventory view */}
        {isPhysicalSite && (
          <SiteInventorySections isOrange={feature.featureType === "Site Orange (Confidentiel)"} properties={props} />
        )}

        {/* Territorial inspection view with collapsible sections */}
        {isTerritory && (
          <TerritorySections feature={feature} properties={props} onSelectAdminUnit={onSelectAdminUnit} />
        )}

        {/* Fallback for non-site, non-territorial features (e.g. buildings, roads) */}
        {!isPhysicalSite && !isTerritory && (
          <>
            {feature.parentCode && onSelectAdminUnit && (
              <div className="inspector-parent-nav">
                <button
                  type="button"
                  className="parent-nav-btn"
                  onClick={() => onSelectAdminUnit({ code: feature.parentCode! })}
                >
                  <IconMapPin size={13} />
                  <span>Niveau parent : <strong>{String(props["Unité parente"] ?? feature.parentCode)}</strong></span>
                  <IconChevronRight size={13} />
                </button>
              </div>
            )}
            <div className="inspector-details-section">
              <div className="details-section-title">Attributs détaillés</div>
              <table className="inspector-props-table">
                <tbody>
                  {Object.entries(props).map(([key, value]) => {
                    if (value === undefined || value === null || value === "" || key === "Unité parente") return null;
                    return (
                      <tr key={key}>
                        <th scope="row" className="prop-key">{key}</th>
                        <td className="prop-val">{String(value)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}

        {/* Sub-units Accordion */}
        {feature.children && feature.children.length > 0 && onSelectAdminUnit && (
          <div className="inspector-children-section">
            <button
              type="button"
              className="children-accordion-toggle"
              onClick={() => setChildrenOpen((prev) => !prev)}
              aria-expanded={childrenOpen}
            >
              <div className="accordion-toggle-label">
                <IconBarChart size={14} />
                <span>{feature.children.length} sous-unités territoriales</span>
              </div>
              {childrenOpen ? <IconChevronUp size={14} /> : <IconChevronDown size={14} />}
            </button>

            {childrenOpen && (
              <ul className="children-list">
                {feature.children.slice(0, 100).map((child) => (
                  <li key={child.code}>
                    <button
                      type="button"
                      className="child-unit-pill"
                      onClick={() => onSelectAdminUnit({ code: child.code })}
                    >
                      <span className="child-name">{child.name}</span>
                      <span className="child-code">{child.code}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Provenance & Audit Info */}
        <div className="meta-provenance-banner">
          <span className="dataset-label">{feature.dataset}</span>
          <span className="source-label">Source : {feature.source}</span>
          <span className="version-label">Référence : {feature.versionDate}</span>
          <span className="authority-label">Autorité : {feature.authority}</span>
        </div>
      </div>
    </section>
  );
}
