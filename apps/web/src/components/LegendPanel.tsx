import { useState } from "react";
import type { InsValuesData, OverlayState, PopulationDotUnit, RasterEvidenceSummary } from "../types/overlay";
import { STAGE4_OVERLAYS, TITILER_COLORMAP_GRADIENTS } from "../overlay/registry";
import { adminLevelFr, insLabelFr, INS_PALETTES, unitFr } from "../i18n";
import { IconBarChart, IconChevronDown, IconChevronUp } from "./icons";

interface LegendPanelProps {
  overlayStates: Record<string, OverlayState>;
  insData?: InsValuesData | null;
  rasterEvidenceList?: RasterEvidenceSummary[];
  populationDotUnit?: PopulationDotUnit;
}

export function LegendPanel({
  overlayStates,
  insData,
  rasterEvidenceList = [],
  populationDotUnit = 1_000,
}: LegendPanelProps) {
  // Collapsed by default as per UX principle
  const [isCollapsed, setIsCollapsed] = useState(true);

  const insState = overlayStates["ins-rgph2024"];
  const isInsActive =
    Boolean(insState?.visible && insData && insData.legend_breaks && insData.legend_breaks.length > 0);

  // Find all visible overlays that have a legend configuration
  const activeRasterLegends = STAGE4_OVERLAYS.filter((overlay) => {
    if (overlay.id === "ins-rgph2024") return false;
    if (!overlay.legend) return false;
    const state = overlayStates[overlay.id];
    if (
      overlay.group === "thematic_rasters" ||
      overlay.group === "environment" ||
      overlay.group === "demographics" ||
      overlay.group === "settlement"
    ) {
      return Boolean(state?.visible && state?.loadState === "rendered");
    }
    return state ? state.visible : false;
  });

  const totalLegends = activeRasterLegends.length + (isInsActive ? 1 : 0);
  if (totalLegends === 0) return null;

  return (
    <div className={`legend-dock ${isCollapsed ? "collapsed" : ""}`} aria-label="Légende de la carte">
      <header className="legend-header">
        <button
          type="button"
          className="legend-collapse-btn"
          aria-label={isCollapsed ? "Ouvrir la légende" : "Réduire la légende"}
          aria-expanded={!isCollapsed}
          aria-controls="map-legend-content"
          onClick={() => setIsCollapsed((value) => !value)}
        >
          <div className="legend-title-row">
            <IconBarChart size={14} className="legend-title-icon" />
            <h4>Légende ({totalLegends})</h4>
          </div>
          {isCollapsed ? <IconChevronUp size={14} /> : <IconChevronDown size={14} />}
        </button>
      </header>

      {!isCollapsed && (
        <div id="map-legend-content" className="legend-content">
          {/* Active INS RGPH 2024 Choropleth Legend */}
          {isInsActive && insData && (
            <div className="legend-section ins-legend-section">
              <h5 className="legend-section-title">
                {insLabelFr(insData.indicator.id, insData.indicator.label)} ({unitFr(insData.unit)})
                <span className="sr-only">{insData.indicator.label}</span>
              </h5>
              <div className="legend-subhead">
                <small>
                  INS RGPH 2024 · Échelle : {adminLevelFr(insData.source_admin_level)} · Correspondance :{" "}
                  {insData.match_stats.match_rate_pct}%
                </small>
              </div>
              <ul className="legend-item-list">
                {insData.legend_breaks.map((b, idx) => (
                  <li key={idx} className="legend-item-row">
                    <span
                      className="legend-swatch swatch-square"
                      style={{ backgroundColor: INS_PALETTES[insData.indicator.id]?.[idx] ?? b.color }}
                    />
                    <span className="legend-item-label">{b.label}</span>
                  </li>
                ))}
                <li className="legend-item-row">
                  <span
                    className="legend-swatch swatch-square"
                    style={{ backgroundColor: "#cbd5e1" }}
                  />
                  <span className="legend-item-label">Sans donnée / non apparié</span>
                </li>
              </ul>
            </div>
          )}

          {/* Raster & Layer Legends */}
          {activeRasterLegends.map((overlay) => {
            const legend = overlay.legend!;
            const serverMeta = rasterEvidenceList.find((r) => r.overlay_id === overlay.id);

            const dynamicMin =
              serverMeta?.render_metadata?.legend_range?.[0] ??
              serverMeta?.render_metadata?.rescale?.[0] ??
              legend.min;
            const dynamicMax =
              serverMeta?.render_metadata?.legend_range?.[1] ??
              serverMeta?.render_metadata?.rescale?.[1] ??
              legend.max;

            const colormapName = serverMeta?.render_metadata?.colormap_name;
            const effectiveGradient: string[] =
              (colormapName ? TITILER_COLORMAP_GRADIENTS[colormapName.toLowerCase()] : undefined) ??
              legend.gradient ??
              ["#ffffff", "#000000"];

            return (
              <div key={overlay.id} className="legend-section raster-legend-section">
                <h5 className="legend-section-title">
                  {overlay.name} {legend.unit ? `(${legend.unit})` : ""}
                </h5>

                {legend.kind === "continuous" && (
                  <div className="continuous-legend-container">
                    <div
                      className="continuous-gradient-bar"
                      style={{
                        background: `linear-gradient(to right, ${effectiveGradient.join(", ")})`,
                      }}
                    />
                    <div className="continuous-ticks">
                      <span>{dynamicMin !== undefined ? dynamicMin.toLocaleString("fr-FR") : ""}</span>
                      {dynamicMax !== undefined && (
                        <span>
                          {typeof dynamicMin === "number"
                            ? ((dynamicMin + dynamicMax) / 2).toLocaleString("fr-FR", { maximumFractionDigits: 1 })
                            : ""}
                        </span>
                      )}
                      <span>{dynamicMax !== undefined ? `${dynamicMax.toLocaleString("fr-FR")}+` : ""}</span>
                    </div>
                  </div>
                )}

                {(legend.kind === "categorical" || legend.kind === "point") && legend.items && (
                  <ul className="legend-item-list categorical-grid">
                    {legend.items.map((item, idx) => (
                      <li key={idx} className="legend-item-row">
                        <span
                          className={`legend-swatch ${item.shape === "circle" ? "swatch-circle" : "swatch-square"}`}
                          style={{ backgroundColor: item.color }}
                        />
                        <span className="legend-item-label" title={item.label}>
                          {overlay.id === "ghsl-pop-dots-2025"
                            ? `1 point = ${populationDotUnit.toLocaleString("fr-FR")} habitants modélisés`
                            : item.label}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
