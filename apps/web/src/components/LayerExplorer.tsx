import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  POPULATION_DOT_MAX_UNIT,
  POPULATION_DOT_MIN_UNIT,
  POPULATION_DOT_STEP,
} from "../types/overlay";
import {
  type CoverageMode,
  type NetworkFilterState,
} from "../types/network";
import { DEFAULT_NETWORK_FILTERS } from "../overlay/networkFilters";
import type {
  BuildingEvidenceMetadata,
  GpuFilterState,
  InfrastructureTileMetadata,
  InsIndicator,
  OverlayState,
  PopulationDotMetadata,
  PopulationDotUnit,
  RasterEvidenceSummary,
  RoadEvidenceMetadata,
  RenderingQualityProfile,
} from "../types/overlay";
import { OVERLAY_GROUPS, STAGE4_OVERLAYS, isOverlayAvailable, isZoomInRange } from "../overlay/registry";
import { adminLevelFr, insLabelFr, loadStateFr } from "../i18n";
import {
  IconLayers,
  IconChevronLeft,
  IconChevronRight,
  IconSearch,
  IconInfo,
  IconSliders,
  IconSparkles,
  IconRadio,
} from "./icons";
import type { MapFilterDescriptor } from "../workspace/filters";
import type { SavedMapView } from "../workspace/persistence";
import { GenericFilterPanel } from "./GenericFilterPanel";

const SIDEBAR_STORAGE_KEY = "smart-capex.sidebar-collapsed";

export type ExplorerTab = "layers" | "views" | "filters" | "radio";

interface LayerExplorerProps {
  /** Radio workspace body; when absent the Radio tab shows the placeholder. */
  radioContent?: ReactNode;
  onActiveTabChange?: (tab: ExplorerTab) => void;
  currentZoom: number;
  forecastVisible?: boolean;
  forecastCount?: number;
  forecastStatus?: "loading" | "ok" | "unavailable";
  onToggleForecast?: () => void;
  overlayStates: Record<string, OverlayState>;
  onToggleVisibility: (id: string) => void;
  onChangeOpacity: (id: string, opacity: number) => void;
  insIndicators?: InsIndicator[];
  selectedIndicatorId?: string;
  onSelectIndicator?: (id: string) => void;
  onZoomToAdminLevel?: (level: "governorate" | "delegation" | "imada") => void;
  rasterEvidenceState?: "pending" | "ready" | "failed";
  rasterEvidenceList?: RasterEvidenceSummary[];
  insMetadataState?: "pending" | "ready" | "failed";
  diagnosticsEnabled?: boolean;
  compareMode?: boolean;
  onCompareModeChange?: (enabled: boolean) => void;
  savedViews?: SavedMapView[];
  activeViewId?: string;
  activeViewDirty?: boolean;
  onSaveView?: (name: string) => void;
  onApplyView?: (view: SavedMapView) => void;
  onRenameView?: (viewId: string, name: string) => void;
  onToggleViewFavorite?: (viewId: string) => void;
  onUpdateView?: (viewId: string) => void;
  onDeleteView?: (viewId: string) => void;
  onCollapsedChange?: (collapsed: boolean) => void;
  infrastructure?: InfrastructureTileMetadata | null;
  buildings?: BuildingEvidenceMetadata | null;
  roads?: RoadEvidenceMetadata | null;
  populationDots?: PopulationDotMetadata | null;
  populationDotUnit?: PopulationDotUnit;
  onPopulationDotUnitChange?: (unit: PopulationDotUnit) => void;
  renderingProfile?: RenderingQualityProfile;
  onRenderingProfileChange?: (profile: RenderingQualityProfile) => void;
  relief3d?: boolean;
  onRelief3dChange?: (enabled: boolean) => void;
  gpuFilters?: GpuFilterState;
  onGpuFiltersChange?: (filters: GpuFilterState) => void;
  onRunGpuBenchmark?: () => void;
  mapFilters?: MapFilterDescriptor[];
  onMapFiltersChange?: (filters: MapFilterDescriptor[]) => void;
  onDisableAllFilters?: () => void;
  onClearActiveFilters?: () => void;
  onResetFilters?: () => void;
  networkSitesVisible?: boolean;
  networkSitesCount?: number;
  networkIsSynthetic?: boolean;
  networkFilters?: NetworkFilterState;
  onNetworkFiltersChange?: (filters: NetworkFilterState) => void;
  onToggleNetworkSites?: () => void;
  networkClusteringEnabled?: boolean;
  onToggleNetworkClustering?: (enabled: boolean) => void;
  networkCoverageVisible?: boolean;
  networkCoverageAvailable?: boolean;
  onToggleNetworkCoverage?: () => void;
  coverageMode?: CoverageMode;
  onChangeCoverageMode?: (mode: CoverageMode) => void;
  coverageOpacity?: number;
  onChangeCoverageOpacity?: (opacity: number) => void;
  availableSnapshotMonths?: string[];
  selectedSnapshotMonth?: string | null;
  onSelectSnapshotMonth?: (month: string | null) => void;
}

const INS_FAMILIES = [
  { id: "demographics", label: "Démographie & Population", match: (theme?: string) => !theme || theme.toLowerCase() === "demographics" },
  { id: "households_housing", label: "Ménages & Logements", match: (theme?: string) => theme?.toLowerCase() === "households" || theme?.toLowerCase() === "housing" },
  { id: "employment", label: "Emploi & Activité", match: (theme?: string) => theme?.toLowerCase() === "employment" },
  { id: "ict", label: "Technologies de l'information (TIC)", match: (theme?: string) => theme?.toLowerCase() === "ict" },
];

function insInterpretationNote(indicatorId?: string): string {
  switch (indicatorId) {
    case "population_total":
      return "Volume global de la population résidente dénombrée au RGPH 2024.";
    case "female_population":
    case "male_population":
      return "Répartition par sexe de la population résidente.";
    case "population_age_0_14":
      return "Part des enfants de moins de 15 ans, indicateur de jeunesse territoriale.";
    case "population_age_15_64":
      return "Bassin d'âge actif potentiel pour le dimensionnement des réseaux.";
    case "population_age_65_plus":
      return "Population senior (65 ans et plus) résidente.";
    case "households_total":
      return "Nombre de ménages ordinaires recensés.";
    case "household_size_avg":
      return "Taille moyenne des ménages au niveau du gouvernorat.";
    case "dwellings_total":
      return "Parc immobilier total (habité, vacant ou secondaire).";
    case "dwellings_occupied":
      return "Logements effectivement occupés à titre de résidence principale.";
    case "activity_rate":
      return "Part de la population active parmi les 15 ans et plus (norme BIT).";
    case "unemployment_rate":
      return "Taux de chômage au sens du BIT au niveau de la délégation.";
    case "internet_usage_rate":
      return "Taux d'accès et d'usage d'Internet par les ménages du gouvernorat.";
    default:
      return "Indicateur statistique officiel du Recensement Général de la Population et de l'Habitat 2024.";
  }
}

export function LayerExplorer({
  currentZoom,
  forecastVisible = false,
  forecastCount,
  forecastStatus = "loading",
  onToggleForecast,
  overlayStates,
  onToggleVisibility,
  onChangeOpacity,
  insIndicators = [],
  selectedIndicatorId,
  onSelectIndicator,
  onZoomToAdminLevel,
  rasterEvidenceState = "ready",
  rasterEvidenceList = [],
  insMetadataState = "ready",
  diagnosticsEnabled = false,
  compareMode = false,
  onCompareModeChange,
  savedViews = [],
  activeViewId,
  activeViewDirty = false,
  onSaveView,
  onApplyView,
  onRenameView,
  onToggleViewFavorite,
  onUpdateView,
  onDeleteView,
  onCollapsedChange,
  infrastructure,
  buildings,
  roads,
  populationDots,
  populationDotUnit = 500,
  onPopulationDotUnitChange,
  renderingProfile = "balanced",
  onRenderingProfileChange,
  relief3d = false,
  onRelief3dChange,
  gpuFilters,
  onGpuFiltersChange,
  onRunGpuBenchmark,
  mapFilters = [],
  onMapFiltersChange,
  onDisableAllFilters,
  onClearActiveFilters,
  onResetFilters,
  networkSitesVisible,
  networkSitesCount,
  networkIsSynthetic = false,
  networkFilters,
  onNetworkFiltersChange,
  onToggleNetworkSites,
  networkClusteringEnabled,
  onToggleNetworkClustering,
  networkCoverageVisible,
  networkCoverageAvailable = false,
  onToggleNetworkCoverage,
  coverageMode,
  onChangeCoverageMode,
  coverageOpacity,
  onChangeCoverageOpacity,
  availableSnapshotMonths,
  selectedSnapshotMonth,
  onSelectSnapshotMonth,
  radioContent,
  onActiveTabChange,
}: LayerExplorerProps) {
  const [isCollapsed, setIsCollapsed] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR_STORAGE_KEY) === "true";
    } catch {
      return false;
    }
  });
  const [activeTab, setActiveTab] = useState<ExplorerTab>("layers");
  useEffect(() => {
    onActiveTabChange?.(activeTab);
  }, [activeTab, onActiveTabChange]);
  const [infoOverlayId, setInfoOverlayId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [viewName, setViewName] = useState("");
  const [renamingViewId, setRenamingViewId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const activeNetworkFilters = networkFilters ?? DEFAULT_NETWORK_FILTERS;
  const updateNetworkFilters = (patch: Partial<NetworkFilterState>) => onNetworkFiltersChange?.({ ...activeNetworkFilters, ...patch });

  const handleToggleCollapse = (nextCollapsed: boolean) => {
    setIsCollapsed(nextCollapsed);
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, String(nextCollapsed));
    } catch {
      // Ignore storage errors
    }
  };

  useEffect(() => {
    onCollapsedChange?.(isCollapsed);
  }, [isCollapsed, onCollapsedChange]);

  const selectedInd = insIndicators.find((i) => i.id === selectedIndicatorId);
  const indLevel = selectedInd?.source_admin_level;

  const autoFamilyId = INS_FAMILIES.find((f) => f.match(selectedInd?.theme))?.id ?? "demographics";
  const [userSelectedFamily, setUserSelectedFamily] = useState<string | null>(null);

  const selectedInsFamily = userSelectedFamily && INS_FAMILIES.find((f) => f.id === userSelectedFamily)?.match(selectedInd?.theme)
    ? userSelectedFamily
    : autoFamilyId;

  const activeFamilyConfig = INS_FAMILIES.find((f) => f.id === selectedInsFamily) ?? INS_FAMILIES[0];
  const indicatorsInFamily = insIndicators.filter((i) => activeFamilyConfig.match(i.theme));

  const handleFamilySelect = (famId: string) => {
    setUserSelectedFamily(famId);
    const fam = INS_FAMILIES.find((f) => f.id === famId);
    if (fam) {
      const candidates = insIndicators.filter((i) => fam.match(i.theme));
      if (candidates.length > 0 && !candidates.some((c) => c.id === selectedIndicatorId)) {
        onSelectIndicator?.(candidates[0].id);
      }
    }
  };

  const phase2RasterIds = new Set([
    "ghsl-pop-2025",
    "ghsl-builts-2025",
    "ghsl-smod-2025",
    "esa-worldcover-2021",
    "copernicus-elevation",
    "copernicus-hillshade",
  ]);

  const sortedViews = useMemo(
    () => [...savedViews].sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.updatedAt.localeCompare(a.updatedAt)),
    [savedViews],
  );

  return (
    <aside
      className={`layer-explorer-dock ${isCollapsed ? "collapsed" : ""}`}
      aria-label="Explorateur de couches"
    >
      {/* Thin Vertical Rail (Always accessible, 48px width when collapsed) */}
      <div className="explorer-rail" role="tablist" aria-label="Navigation du volet latéral">
        <button
          type="button"
          className="rail-collapse-btn"
          aria-label={isCollapsed ? "Développer le volet latéral" : "Réduire le volet latéral"}
          aria-expanded={!isCollapsed}
          onClick={() => handleToggleCollapse(!isCollapsed)}
          title={isCollapsed ? "Développer le panneau (☰)" : "Réduire le panneau"}
        >
          {isCollapsed ? <IconChevronRight size={16} /> : <IconChevronLeft size={16} />}
        </button>

        <button
          type="button"
          className={`rail-tab-btn ${activeTab === "layers" && !isCollapsed ? "active" : ""}`}
          onClick={() => {
            setActiveTab("layers");
            handleToggleCollapse(false);
          }}
          title="Données territoriales (Couches)"
          aria-label="Couches territoriales"
          role="tab"
          aria-selected={activeTab === "layers" && !isCollapsed}
        >
          <IconLayers size={18} />
          <span className="rail-tab-label">Couches</span>
        </button>

        <button
          type="button"
          className={`rail-tab-btn ${activeTab === "views" && !isCollapsed ? "active" : ""}`}
          onClick={() => {
            setActiveTab("views");
            handleToggleCollapse(false);
          }}
          title="Vues enregistrées"
          aria-label="Vues enregistrées"
          role="tab"
          aria-selected={activeTab === "views" && !isCollapsed}
        >
          <IconSparkles size={18} />
          <span className="rail-tab-label">Vues</span>
        </button>

        <button
          type="button"
          className={`rail-tab-btn ${activeTab === "filters" && !isCollapsed ? "active" : ""}`}
          onClick={() => {
            setActiveTab("filters");
            handleToggleCollapse(false);
          }}
          title="Filtres & Comparaison"
          aria-label="Filtres & Comparaison"
          role="tab"
          aria-selected={activeTab === "filters" && !isCollapsed}
        >
          <IconSliders size={18} />
          <span className="rail-tab-label">Filtres</span>
        </button>

        <button
          type="button"
          className={`rail-tab-btn ${activeTab === "radio" && !isCollapsed ? "active" : ""}`}
          onClick={() => {
            setActiveTab("radio");
            handleToggleCollapse(false);
          }}
          title={radioContent ? "Espace Radio" : "Radio — espace futur"}
          aria-label={radioContent ? "Espace Radio" : "Radio — espace futur"}
          role="tab"
          aria-selected={activeTab === "radio" && !isCollapsed}
        >
          <IconRadio size={18} />
          <span className="rail-tab-label">Radio</span>
        </button>
      </div>

      {/* Main Drawer Body (Progressive Disclosure) */}
      {!isCollapsed && (
        <div className="explorer-body">
          <header className="layer-explorer-header">
            <div className="header-title-row">
              <h3>
                {activeTab === "layers" && "Données territoriales"}
                {activeTab === "views" && "Vues enregistrées"}
                {activeTab === "filters" && "Outils & Comparaison"}
                {activeTab === "radio" && "Radio"}
              </h3>
            </div>
            <div className="zoom-indicator-badge" title={`Échelle de zoom actuelle : ${currentZoom.toFixed(1)}`}>
              Échelle <strong>z{currentZoom.toFixed(1)}</strong>
            </div>
          </header>

          <div id="layer-explorer-content" className="layer-explorer-scroll">
            {/* TAB 1: LAYERS */}
            {activeTab === "layers" && (
              <>
                <div className="explorer-tools">
                  <div className="search-input-wrapper">
                    <IconSearch size={14} className="input-search-icon" />
                    <input
                      type="search"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Filtrer une couche…"
                      aria-label="Filtrer une couche"
                    />
                  </div>
                </div>

                {/* Network: provenance is explicit so the development fallback is not presented as live Orange data. */}
                {(query.trim() === "" || "réseau mobile sites couverture orange tunisie".includes(query.toLowerCase())) && (
                  <section className="overlay-group-section network-group-section">
                    <h4 className="overlay-group-title network-group-title">
                      <span className="network-group-heading">
                        <span className="network-group-mark" aria-hidden="true" />
                        <span>{networkIsSynthetic ? "RÉSEAU SYNTHÉTIQUE" : "RÉSEAU ORANGE TUNISIE"}</span>
                      </span>
                      <span className="provenance-tag">
                        {networkIsSynthetic ? "DÉVELOPPEMENT" : "CONFIDENTIEL"}
                      </span>
                    </h4>

                    <div className="network-control-box">
                      <label className="network-control-row network-primary-row">
                        <input
                          type="checkbox"
                          checked={networkSitesVisible ?? true}
                          onChange={onToggleNetworkSites ?? (() => {})}
                        />
                        <span className="network-control-label">{networkIsSynthetic ? "Sites synthétiques" : "Sites physiques Orange"}</span>
                        <span className="network-count">
                          {networkSitesCount !== undefined ? `${networkSitesCount} sites` : "Chargement…"}
                        </span>
                      </label>

                      {(networkSitesVisible ?? true) && (
                        <label className="network-control-row network-secondary-row">
                          <input
                            type="checkbox"
                            id="network-clustering-toggle"
                            data-testid="network-clustering-toggle"
                            checked={networkClusteringEnabled ?? true}
                            onChange={(e) => onToggleNetworkClustering?.(e.target.checked)}
                          />
                          <span>Regrouper les sites</span>
                        </label>
                      )}

                      {availableSnapshotMonths && availableSnapshotMonths.length > 1 && (
                        <label className="network-select-row network-inventory-period-row">
                          <span>Inventaire</span>
                          <select
                            aria-label="Période de l’inventaire"
                            data-testid="network-inventory-period-select"
                            value={selectedSnapshotMonth ?? ""}
                            onChange={(e) => onSelectSnapshotMonth?.(e.target.value || null)}
                          >
                            <option value="">Dernier disponible</option>
                            {availableSnapshotMonths.map((m) => (
                              <option key={m} value={m}>
                                {m}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}

                      {networkFilters && onNetworkFiltersChange && (
                        <fieldset className="network-filter-section network-theme-only">
                          <legend>Thème cartographique</legend>
                          <label className="network-select-row"><span>Thème</span><select aria-label="Thème du réseau" value={activeNetworkFilters.theme} onChange={(event) => updateNetworkFilters({ theme: event.target.value as NetworkFilterState["theme"] })}>
                            <option value="none">Neutre</option><option value="technology">Technologie — génération haute</option><option value="status">Statut normalisé</option><option value="transmission_type">Type de transmission</option><option value="vendor">Fabricant RAN</option>
                          </select></label>
                        </fieldset>
                      )}

                      {networkCoverageAvailable && <label className="network-control-row network-primary-row network-coverage-toggle">
                        <input type="checkbox" checked={networkCoverageVisible ?? true} onChange={onToggleNetworkCoverage ?? (() => {})} />
                        <span className="network-control-label">Couverture simulée</span>
                        <span className="network-count">données synthétiques</span>
                      </label>}

                      {networkCoverageAvailable && networkCoverageVisible && (
                        <div className="network-coverage-panel">
                          <div className="network-select-row">
                            <span>Mode</span>
                            <div className="network-segmented-control">
                              <button
                                type="button"
                                className={(coverageMode ?? "network") === "network" ? "network-mode-button is-active" : "network-mode-button"}
                                onClick={() => onChangeCoverageMode?.("network")}
                              >
                                Réseau
                              </button>
                              <button
                                type="button"
                                className={coverageMode === "sites" ? "network-mode-button is-active" : "network-mode-button"}
                                onClick={() => onChangeCoverageMode?.("sites")}
                              >
                                Sites
                              </button>
                            </div>
                          </div>

                          <div className="network-opacity-control">
                            <div className="network-field-meta">
                              <span>Opacité</span>
                              <span>{Math.round((coverageOpacity ?? 0.65) * 100)}%</span>
                            </div>
                            <input
                              type="range"
                              min="0.1"
                              max="1"
                              step="0.05"
                              value={coverageOpacity ?? 0.65}
                              onChange={(e) => onChangeCoverageOpacity?.(parseFloat(e.target.value))}
                            />
                          </div>

                          <div className="network-legend">
                            <span className="network-legend-title">
                              Intensité relative simulée
                            </span>
                            <div className="network-legend-ramp" />
                            <div className="network-legend-scale">
                              <span>Faible</span>
                              <span>Moyenne</span>
                              <span>Forte</span>
                            </div>
                            <span className="network-legend-note">
                              Distance et recouvrement des emprises simulées. Interférences et propagation non modélisées.
                            </span>
                          </div>
                        </div>
                      )}
                    </div>
                  </section>
                )}

                {OVERLAY_GROUPS.map((group) => {
                  const overlays = STAGE4_OVERLAYS.filter(
                    (o) =>
                      o.group === group.id &&
                      isOverlayAvailable(o, diagnosticsEnabled) &&
                      (query.trim() === "" ||
                        o.name.toLowerCase().includes(query.toLowerCase()) ||
                        o.group.toLowerCase().includes(query.toLowerCase())),
                  );

                  if (overlays.length === 0) return null;

                  return (
                    <section key={group.id} className="overlay-group-section">
                      <h4 className="overlay-group-title">{group.title}</h4>

                      {/* INS Indicator Selector if in Demographics Group */}
                      {group.id === "demographics" && (
                        <div className="ins-indicator-selector-box">
                          <div className="ins-family-select-row">
                            <label htmlFor="ins-family-select-card" className="ins-selector-label">
                              Famille d'indicateurs :
                            </label>
                            <select
                              id="ins-family-select-card"
                              className="ins-indicator-select"
                              aria-label="Famille d'indicateurs du recensement (RGPH 2024)"
                              value={selectedInsFamily}
                              onChange={(e) => handleFamilySelect(e.target.value)}
                              disabled={insMetadataState === "failed"}
                            >
                              {INS_FAMILIES.map((fam) => (
                                <option key={fam.id} value={fam.id}>
                                  {fam.label}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="ins-indicator-select-row">
                            <label htmlFor="ins-indicator-select-card" className="ins-selector-label">
                              Indicateur INS (RGPH 2024) :
                            </label>
                            <select
                              id="ins-indicator-select-card"
                              className="ins-indicator-select"
                              aria-label="Indicateur du recensement (RGPH 2024)"
                              value={selectedIndicatorId}
                              onChange={(e) => {
                                onSelectIndicator?.(e.target.value);
                                const ind = insIndicators.find((i) => i.id === e.target.value);
                                const fam = INS_FAMILIES.find((f) => f.match(ind?.theme));
                                if (fam) setUserSelectedFamily(fam.id);
                              }}
                              disabled={insMetadataState === "failed"}
                            >
                              <optgroup label={activeFamilyConfig.label}>
                                {indicatorsInFamily.map((ind) => (
                                  <option key={ind.id} value={ind.id}>
                                    {insLabelFr(ind.id, ind.label)}{ind.unit ? ` [${ind.unit}]` : ""} ({adminLevelFr(ind.source_admin_level)})
                                  </option>
                                ))}
                              </optgroup>
                              {INS_FAMILIES.filter((f) => f.id !== activeFamilyConfig.id).map((otherFam) => {
                                const otherInds = insIndicators.filter((i) => otherFam.match(i.theme));
                                if (otherInds.length === 0) return null;
                                return (
                                  <optgroup key={otherFam.id} label={otherFam.label}>
                                    {otherInds.map((ind) => (
                                      <option key={ind.id} value={ind.id}>
                                        {insLabelFr(ind.id, ind.label)}{ind.unit ? ` [${ind.unit}]` : ""} ({adminLevelFr(ind.source_admin_level)})
                                      </option>
                                    ))}
                                  </optgroup>
                                );
                              })}
                            </select>
                          </div>

                          <div className="ins-indicator-helper-card">
                            <div className="ins-helper-meta-row">
                              <span className="ins-helper-badge">Source : INS RGPH 2024</span>
                              <span className="ins-helper-badge">Maillage officiel : {adminLevelFr(selectedInd?.source_admin_level ?? "imada")}</span>
                            </div>
                            <p className="ins-helper-note-text">
                              {insInterpretationNote(selectedInd?.id)}
                            </p>
                          </div>

                          {indLevel && onZoomToAdminLevel && (
                            <button
                              type="button"
                              className="zoom-level-hint-btn"
                              onClick={() => onZoomToAdminLevel(indLevel)}
                            >
                              Centrer sur l'échelle {adminLevelFr(indLevel)}
                            </button>
                          )}
                        </div>
                      )}

                      <div className="overlay-items-list">
                        {overlays.map((overlay) => {
                          const state = overlayStates[overlay.id] ?? {
                            visible: overlay.defaultVisible,
                            opacity: overlay.defaultOpacity,
                            loadState: "idle",
                          };

                          const inRange = isZoomInRange(currentZoom, overlay);
                          const isPhase2Raster = phase2RasterIds.has(overlay.id);
                          const serverMeta = isPhase2Raster
                            ? rasterEvidenceList.find((r) => r.overlay_id === overlay.id)
                            : undefined;

                          const serverAvailable = serverMeta?.status === "available";
                          const isUnavailable =
                            (isPhase2Raster && rasterEvidenceState === "ready" && !serverAvailable) ||
                            (overlay.id === "ins-rgph2024" && insMetadataState === "failed") ||
                            (overlay.id === "operational-sites" && infrastructure?.status !== "available") ||
                            (overlay.id === "overture-buildings" && buildings?.status !== "available") ||
                            (overlay.id === "ghsl-pop-dots-2025" && populationDots?.status !== "available") ||
                            (overlay.id === "roads" && roads?.status !== "available");

                          return (
                            <div
                              key={overlay.id}
                              className={`overlay-card ${state.visible ? "active" : ""} ${
                                !inRange ? "out-of-range" : ""
                              } ${isUnavailable ? "is-unavailable" : ""}`}
                            >
                              {/* Clean First-Level Row */}
                              <div className="overlay-card-top">
                                <label className="overlay-checkbox-label">
                                  <input
                                    type="checkbox"
                                    checked={state.visible}
                                    onChange={() => onToggleVisibility(overlay.id)}
                                    disabled={isUnavailable}
                                  />
                                  <div className="overlay-label-block">
                                    <span className="overlay-name">{overlay.name}</span>
                                    <span className="overlay-source-sublabel">
                                      {overlay.provenance.source}
                                    </span>
                                  </div>
                                </label>

                                <button
                                  type="button"
                                  className={`info-btn ${infoOverlayId === overlay.id ? "active" : ""}`}
                                  onClick={() =>
                                    setInfoOverlayId(infoOverlayId === overlay.id ? null : overlay.id)
                                  }
                                  title="Informations et traçabilité"
                                  aria-label={`Informations sur ${overlay.name}`}
                                >
                                  <IconInfo size={13} />
                                </button>
                              </div>

                              {/* Active Controls: Only visible when layer is active */}
                              {((state.visible && !isUnavailable)
                                || state.loadState === "failed"
                                || (overlay.id.startsWith("admin-") && state.loadState === "ready")) ? (
                                <div className="overlay-controls">
                                  <div className="opacity-slider-row">
                                    <span className="control-label">Opacité</span>
                                    <input
                                      type="range"
                                      min="0"
                                      max="1"
                                      step="0.05"
                                      value={state.opacity}
                                      onChange={(e) =>
                                        onChangeOpacity(overlay.id, parseFloat(e.target.value))
                                      }
                                      aria-label={`Opacité de ${overlay.name}`}
                                    />
                                    <span className="opacity-val">{Math.round(state.opacity * 100)}%</span>
                                  </div>

                                  <div className="overlay-load-state">
                                    <span className="load-label">État :</span>
                                    <span className={`state-tag state-${state.loadState}`}>
                                      {loadStateFr(state.loadState)}
                                    </span>
                                  </div>
                                </div>
                              ) : null}

                              {overlay.id === "ghsl-pop-dots-2025" && !isUnavailable && state.visible && (
                                <div className="population-dot-control" role="group" aria-label="Population représentée par point">
                                  <label htmlFor="population-dot-unit">1 point = <strong>{populationDotUnit.toLocaleString("fr-FR")}</strong> hab.</label>
                                  <input
                                    id="population-dot-unit"
                                    type="range"
                                    min={POPULATION_DOT_MIN_UNIT}
                                    max={POPULATION_DOT_MAX_UNIT}
                                    step={POPULATION_DOT_STEP}
                                    value={populationDotUnit}
                                    aria-label="Habitants représentés par point"
                                    aria-valuetext={`${populationDotUnit.toLocaleString("fr-FR")} habitants par point`}
                                    onChange={(event) => onPopulationDotUnitChange?.(Number(event.target.value))}
                                  />
                                  <div className="population-dot-scale" aria-hidden="true">
                                    <span>100</span>
                                    <span>1 000</span>
                                    <span>10 000</span>
                                  </div>
                                  <small>Plus la valeur augmente, plus les points sont regroupés.</small>
                                </div>
                              )}

                              {/* Provenance & Technical Metadata Popover */}
                              {infoOverlayId === overlay.id && (
                                <div className="provenance-popover">
                                  <h5>{overlay.name}</h5>
                                  <div className="popover-row">
                                    <strong>Plage de zoom :</strong> z{overlay.minZoom}–z{overlay.maxZoom}
                                  </div>
                                  <div className="popover-row">
                                    <strong>Rendu :</strong> {overlay.renderer} ({overlay.geometryKind})
                                  </div>
                                  <div className="popover-row">
                                    <strong>Source :</strong> {overlay.provenance.source}
                                  </div>
                                  <div className="popover-row">
                                    <strong>Autorité :</strong> {overlay.provenance.authority}
                                  </div>
                                  {overlay.provenance.notes && (
                                    <div className="popover-notes">{overlay.provenance.notes}</div>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  );
                })}
              </>
            )}

            {activeTab === "radio" && radioContent && (
              <>
                {radioContent}
                <div className="network-control-box radio-forecast-toggle">
                  <label className="network-control-row network-primary-row">
                    <input type="checkbox" checked={forecastVisible} disabled={forecastStatus === "unavailable"} onChange={onToggleForecast ?? (() => undefined)} />
                    <span className="network-control-label">Prévision 5G</span>
                    <span className="network-count">{forecastStatus === "unavailable" ? "indisponible" : forecastCount === undefined ? "Chargement…" : `${forecastCount} sites`}</span>
                  </label>
                </div>
              </>
            )}
            {activeTab === "radio" && !radioContent && (
              <section className="radio-placeholder" data-testid="radio-placeholder" aria-labelledby="radio-placeholder-title">
                <div className="radio-placeholder-icon" aria-hidden="true"><IconRadio size={24} /></div>
                <h4 id="radio-placeholder-title">Analyse radio</h4>
                <p>La fondation de données radio 4G/5G est disponible.</p>
                <p className="radio-placeholder-muted">L’analyse avancée des données radio sera introduite dans un espace Radio dédié.</p>
                <div className="network-control-box">
                  <label className="network-control-row network-primary-row">
                    <input type="checkbox" checked={forecastVisible} disabled={forecastStatus === "unavailable"} onChange={onToggleForecast ?? (() => undefined)} />
                    <span className="network-control-label">Prévision 5G</span>
                    <span className="network-count">{forecastStatus === "unavailable" ? "indisponible" : forecastCount === undefined ? "Chargement…" : `${forecastCount} sites`}</span>
                  </label>
                </div>
              </section>
            )}

            {/* TAB 2: USER-SAVED VIEWS */}
            {activeTab === "views" && (
              <div className="saved-views-panel">
                <p className="saved-views-intro">
                  Enregistrez la configuration actuelle de la carte pour la retrouver ou la comparer rapidement.
                </p>
                <div className="saved-view-create">
                  <input
                    type="text"
                    value={viewName}
                    maxLength={80}
                    onChange={(event) => setViewName(event.target.value)}
                    placeholder="Nom de la vue…"
                    aria-label="Nom de la nouvelle vue"
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && viewName.trim()) {
                        onSaveView?.(viewName.trim());
                        setViewName("");
                      }
                    }}
                  />
                  <button
                    type="button"
                    disabled={!viewName.trim()}
                    onClick={() => {
                      onSaveView?.(viewName.trim());
                      setViewName("");
                    }}
                  >
                    Enregistrer
                  </button>
                </div>

                {sortedViews.length === 0 ? (
                  <p className="saved-views-empty">Aucune vue enregistrée.</p>
                ) : (
                  <ul className="saved-views-list" aria-label="Liste des vues enregistrées">
                    {sortedViews.map((view) => {
                      const isActive = view.id === activeViewId;
                      const isRenaming = view.id === renamingViewId;
                      return (
                        <li key={view.id} className={`saved-view-row ${isActive ? "active" : ""}`}>
                          {isRenaming ? (
                            <input
                              className="saved-view-rename-input"
                              value={renameValue}
                              maxLength={80}
                              aria-label={`Nouveau nom de ${view.name}`}
                              onChange={(event) => setRenameValue(event.target.value)}
                              onKeyDown={(event) => {
                                if (event.key === "Enter" && renameValue.trim()) {
                                  onRenameView?.(view.id, renameValue.trim());
                                  setRenamingViewId(null);
                                }
                                if (event.key === "Escape") setRenamingViewId(null);
                              }}
                              autoFocus
                            />
                          ) : (
                            <button
                              type="button"
                              className="view-name-btn"
                              aria-current={isActive ? "true" : undefined}
                              onClick={() => onApplyView?.(view)}
                            >
                              {view.name}{isActive && activeViewDirty ? " · modifiée" : ""}
                            </button>
                          )}
                          <button
                            type="button"
                            className="view-action-icon-btn"
                            aria-label={`${view.favorite ? "Retirer des favoris" : "Ajouter aux favoris"} ${view.name}`}
                            onClick={() => onToggleViewFavorite?.(view.id)}
                          >
                            {view.favorite ? "★" : "☆"}
                          </button>
                          <button
                            type="button"
                            className="view-action-icon-btn"
                            aria-label={`Renommer ${view.name}`}
                            onClick={() => {
                              setRenamingViewId(view.id);
                              setRenameValue(view.name);
                            }}
                          >
                            ✎
                          </button>
                          <button
                            type="button"
                            className="view-action-icon-btn"
                            aria-label={`Mettre à jour ${view.name}`}
                            onClick={() => onUpdateView?.(view.id)}
                          >
                            ↻
                          </button>
                          <button
                            type="button"
                            className="view-action-icon-btn"
                            aria-label={`Supprimer ${view.name}`}
                            onClick={() => onDeleteView?.(view.id)}
                          >
                            ×
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}

            {/* TAB 3: FILTERS & COMPARE */}
            {activeTab === "filters" && (
              <div className="filters-tools-container">
                <div className="filter-card">
                  <div className="filter-card-header">
                    <h4>Comparaison multi-couches</h4>
                  </div>
                  <p className="filter-card-text">
                    Activez le mode comparaison pour analyser deux sources territoriales simultanément.
                  </p>
                  <label className="compare-mode-toggle">
                    <input
                      type="checkbox"
                      checked={compareMode}
                      onChange={(e) => onCompareModeChange?.(e.target.checked)}
                    />
                    <span>Activer le mode comparaison</span>
                  </label>
                </div>

                <GenericFilterPanel
                  filters={mapFilters}
                  roadsAvailable={roads?.status === "available"}
                  activeLayerIds={new Set(Object.entries(overlayStates).filter(([, state]) => state.visible).map(([id]) => id))}
                  onActivateLayer={(layerId) => onToggleVisibility(layerId)}
                  onChange={(filters) => onMapFiltersChange?.(filters)}
                  onDisableAll={() => onDisableAllFilters?.()}
                  onClearActive={() => onClearActiveFilters?.()}
                  onReset={() => onResetFilters?.()}
                />

                {diagnosticsEnabled && (
                  <div className="filter-card">
                    <div className="filter-card-header"><h4>Rendu GPU</h4></div>
                    <label className="ins-selector-label" htmlFor="rendering-profile">Profil de qualité</label>
                    <select
                      id="rendering-profile"
                      className="ins-indicator-select"
                      value={renderingProfile}
                      onChange={(event) => onRenderingProfileChange?.(event.target.value as RenderingQualityProfile)}
                    >
                      <option value="performance">Performance</option>
                      <option value="balanced">Équilibré</option>
                      <option value="quality">Qualité</option>
                    </select>
                    <label className="compare-mode-toggle">
                      <input type="checkbox" checked={relief3d} onChange={(event) => onRelief3dChange?.(event.target.checked)} />
                      <span>Perspective relief 3D</span>
                    </label>
                    <button type="button" className="zoom-level-hint-btn" onClick={onRunGpuBenchmark}>
                      Mesurer le rendu GPU
                    </button>
                  </div>
                )}

                {diagnosticsEnabled && (
                  <div className="filter-card">
                    <div className="filter-card-header"><h4>Filtres des sites</h4></div>
                    {infrastructure?.status !== "available" ? (
                      <div className="filter-placeholder-msg" role="status">
                        {infrastructure?.deferred_reason ?? "Chargement des métadonnées…"}
                      </div>
                    ) : gpuFilters ? (
                      <>
                        <label className="ins-selector-label">Technologie</label>
                        <select
                          className="ins-indicator-select"
                          value={gpuFilters.technologyRange[0] === gpuFilters.technologyRange[1] ? String(gpuFilters.technologyRange[0]) : "all"}
                          onChange={(event) =>
                            onGpuFiltersChange?.({
                              ...gpuFilters,
                              technologyRange: event.target.value === "all" ? [0, 31] : [Number(event.target.value), Number(event.target.value)],
                            })
                          }
                        >
                          <option value="all">Toutes</option>
                          <option value="2">2G</option>
                          <option value="3">3G</option>
                          <option value="4">4G</option>
                          <option value="5">5G</option>
                        </select>
                        <label className="ins-selector-label">Statut</label>
                        <select
                          className="ins-indicator-select"
                          value={gpuFilters.statusRange[0] === gpuFilters.statusRange[1] ? String(gpuFilters.statusRange[0]) : "all"}
                          onChange={(event) =>
                            onGpuFiltersChange?.({
                              ...gpuFilters,
                              statusRange: event.target.value === "all" ? [0, 15] : [Number(event.target.value), Number(event.target.value)],
                            })
                          }
                        >
                          <option value="all">Tous</option>
                          <option value="0">Opérationnel</option>
                          <option value="1">Planifié</option>
                          <option value="2">Dégradé</option>
                        </select>
                        <label className="ins-selector-label">Utilisation minimale : {gpuFilters.utilizationRange[0]} %</label>
                        <input
                          type="range"
                          min="0"
                          max="100"
                          value={gpuFilters.utilizationRange[0]}
                          onChange={(event) =>
                            onGpuFiltersChange?.({ ...gpuFilters, utilizationRange: [Number(event.target.value), 100] })
                          }
                        />
                        <label className="ins-selector-label">Capacité minimale : {gpuFilters.capacityRange[0]}</label>
                        <input
                          type="range"
                          min="0"
                          max="100000"
                          step="1000"
                          value={gpuFilters.capacityRange[0]}
                          onChange={(event) =>
                            onGpuFiltersChange?.({ ...gpuFilters, capacityRange: [Number(event.target.value), 1_000_000] })
                          }
                        />
                        <label className="ins-selector-label">Priorité minimale : {gpuFilters.priorityRange[0]}</label>
                        <input
                          type="range"
                          min="0"
                          max="5"
                          value={gpuFilters.priorityRange[0]}
                          onChange={(event) =>
                            onGpuFiltersChange?.({ ...gpuFilters, priorityRange: [Number(event.target.value), 5] })
                          }
                        />
                      </>
                    ) : null}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
