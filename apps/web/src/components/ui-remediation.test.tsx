import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AdminUnit } from "../types/admin";
import { AdminSearch } from "./AdminSearch";
import { Inspector } from "./Inspector";
import { LegendPanel } from "./LegendPanel";
import { StartupLoader, type BootstrapStatus } from "./StartupLoader";
import { BasemapControl } from "./BasemapControl";
import { MapOverflowMenu } from "./MapOverflowMenu";
import { SpatialToolRail } from "./SpatialToolRail";
import { LayerExplorer } from "./LayerExplorer";
import { ENTRY_TRANSITION_MS } from "../launch/launchState";
import { BLOCKING_READINESS_TASKS, createInitialReadiness, updateReadinessTask, type ClientReadiness } from "../launch/readiness";
import type { SavedMapView } from "../workspace/persistence";
import { DEFAULT_NETWORK_FILTERS } from "../overlay/networkFilters";

const reactTestEnvironment = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT: boolean;
};
reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function jsonResponse(payload: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => payload } as Response;
}

function readyClientReadiness(): ClientReadiness {
  let current = createInitialReadiness();
  for (const task of BLOCKING_READINESS_TASKS) current = updateReadinessTask(current, task, "READY");
  return current;
}

async function render(element: React.ReactNode) {
  await act(async () => {
    root.render(element);
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("StartupLoader readiness semantics", () => {
  const failedStatus: BootstrapStatus = {
    state: "FAILED",
    ready: false,
    overall_progress: 1,
    current_stage: "Raster Preparation",
    stage_progress: 1,
    completed: 12,
    total: 12,
    message: "Raster preparation failed",
    stages: [
      { name: "raster", label: "Raster Preparation", status: "failed", progress: 1 },
    ],
  };

  it("keeps a failed preparation visible and prevents entry", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(failedStatus)));
    const onComplete = vi.fn();

    await render(
      <StartupLoader apiUrl="/api" readiness={readyClientReadiness()} onBootstrapComplete={onComplete} />,
    );

    const overlay = container.querySelector<HTMLElement>("[data-bootstrap-state='failed']");
    expect(overlay).not.toBeNull();
    expect(container.textContent).toContain("Préparation interrompue");
    expect(container.querySelector(".launch-enter-button")).toBeNull();
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("automatically reveals the app when authoritative readiness is reached", async () => {
    vi.useFakeTimers();
    const readyStatus: BootstrapStatus = {
      ...failedStatus,
      state: "READY",
      ready: true,
      message: "Workspace ready",
      stages: [{ name: "raster", label: "Raster Preparation", status: "completed", progress: 1 }],
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(readyStatus)));
    const onComplete = vi.fn();

    await render(
      <StartupLoader apiUrl="/api" readiness={readyClientReadiness()} onBootstrapComplete={onComplete} />,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ENTRY_TRANSITION_MS + 50);
    });

    expect(onComplete).toHaveBeenCalledOnce();
    expect(container.querySelector(".launch-enter-button")).toBeNull();
    expect(container.querySelector(".startup-loader-overlay")).toBeNull();
  });

  it("uses an indeterminate, non-fabricated state before bootstrap status exists", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));

    await render(
      <StartupLoader apiUrl="/api" readiness={createInitialReadiness()} onBootstrapComplete={vi.fn()} />,
    );

    const progress = container.querySelector<HTMLElement>("[role='progressbar']");
    expect(progress).not.toBeNull();
    expect(progress?.hasAttribute("aria-valuenow")).toBe(false);
    expect(container.textContent).toContain("Préparation en cours");
    expect(container.textContent).not.toMatch(/INS|Copernicus|WebGL/);
  });

  it("presents one focused visual retry and keeps technical details collapsed", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
    const retryVisual = vi.fn();

    await render(
      <StartupLoader
        apiUrl="/api"
        readiness={createInitialReadiness()}
        visualError="Provider response 503"
        onRetryVisual={retryVisual}
        onBootstrapComplete={vi.fn()}
      />,
    );

    const retry = container.querySelector<HTMLButtonElement>(".launch-retry-btn");
    const details = container.querySelector<HTMLDetailsElement>(".launch-error-details");
    expect(retry?.textContent).toContain("fond de carte Plan");
    expect(container.querySelectorAll(".launch-retry-btn")).toHaveLength(1);
    expect(document.activeElement).toBe(retry);
    expect(details?.open).toBe(false);
    expect(container.textContent).toContain("Provider response 503");
  });
});

describe("AdminSearch authoritative coordinate handling", () => {
  it("rejects bbox-inside coordinates when no Tunisian unit contains the point", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ results: [] })));
    const onCoordinateFly = vi.fn();
    const onMessage = vi.fn();

    await render(
      <AdminSearch
        apiUrl="/api"
        onSelectUnit={vi.fn()}
        onCoordinateFly={onCoordinateFly}
        onMessage={onMessage}
      />,
    );

    const input = container.querySelector<HTMLInputElement>("#admin-search")!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "36.9,7.1");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      container.querySelector<HTMLFormElement>(".search-form")?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onCoordinateFly).not.toHaveBeenCalled();
    expect(onMessage).toHaveBeenLastCalledWith(
      "Les coordonnées sont en dehors de la zone Smart CapEx Tunisie.",
    );
  });

  it("clears stale administrative results when switching search modes", async () => {
    const result: AdminUnit = {
      code: "11",
      name_fr: "Tunis",
      name_ar: null,
      admin_level: "governorate",
      parent_code: null,
      geometry_status: "provisional_derived",
      bbox: [10, 36, 11, 37],
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ results: [result] })));

    await render(
      <AdminSearch
        apiUrl="/api"
        onSelectUnit={vi.fn()}
        onCoordinateFly={vi.fn()}
        onMessage={vi.fn()}
      />,
    );
    const input = container.querySelector<HTMLInputElement>("#admin-search")!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "Tunis");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      container.querySelector<HTMLFormElement>("#admin-search-panel")?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.textContent).toContain("Tunis");

    await act(async () => container.querySelector<HTMLButtonElement>(".clear-results-btn")?.click());
    expect(container.querySelector(".search-results-container")).toBeNull();
  });
});

describe("LegendPanel progressive disclosure", () => {
  it("starts collapsed by default and expands on click", async () => {
    await render(
      <LegendPanel
        overlayStates={{
          "ghsl-pop-2025": { visible: true, opacity: 0.7, loadState: "rendered" },
        }}
      />,
    );
    const dock = container.querySelector(".legend-dock");
    expect(dock).not.toBeNull();
    expect(dock?.classList.contains("collapsed")).toBe(true);
    expect(container.querySelector("#map-legend-content")).toBeNull();

    // Click collapse button to expand
    const btn = container.querySelector<HTMLButtonElement>(".legend-collapse-btn");
    await act(async () => btn?.click());
    expect(container.querySelector(".legend-dock")?.classList.contains("collapsed")).toBe(false);
    expect(container.querySelector("#map-legend-content")).not.toBeNull();
  });
});

describe("Inspector keyboard behavior", () => {
  it("closes on Escape and exposes source and reference provenance", async () => {
    const onClose = vi.fn();
    await render(
      <Inspector
        onClose={onClose}
        feature={{
          id: "11",
          title: "Tunis",
          featureType: "Governorate",
          dataset: "Provisional administration",
          source: "Supplied 2022 geometry",
          versionDate: "2022",
          authority: "provisional_derived",
          geometryStatus: "provisional_derived",
          properties: { Code: "11" },
        }}
      />,
    );
    expect(container.textContent).toContain("Source : Supplied 2022 geometry");
    expect(container.textContent).toContain("Référence : 2022");

    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("Remediated Map UI Hierarchy", () => {
  it("B. sidebar expands and collapses via rail toggle", async () => {
    const onCollapsedChange = vi.fn();
    await render(
      <LayerExplorer
        currentZoom={6}
        overlayStates={{}}
        onToggleVisibility={vi.fn()}
        onChangeOpacity={vi.fn()}
        onCollapsedChange={onCollapsedChange}
      />,
    );
    const aside = container.querySelector("aside.layer-explorer-dock");
    expect(aside).not.toBeNull();

    const collapseBtn = container.querySelector<HTMLButtonElement>(".rail-collapse-btn");
    expect(collapseBtn).not.toBeNull();
    await act(async () => collapseBtn?.click());
    expect(container.querySelector("aside.layer-explorer-dock")?.classList.contains("collapsed")).toBe(true);
  });

  it("exposes a quiet Radio placeholder without experimental KPI controls", async () => {
    localStorage.clear();
    await render(
      <LayerExplorer
        currentZoom={6}
        overlayStates={{}}
        onToggleVisibility={vi.fn()}
        onChangeOpacity={vi.fn()}
      />,
    );
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Radio — espace futur"]')?.click());
    expect(container.querySelector('[data-testid="radio-placeholder"]')).not.toBeNull();
    expect(container.textContent).toContain("Analyse radio");
    expect(container.textContent).not.toContain("Performance");
    expect(container.textContent).not.toContain("KPI");
    expect(container.textContent).not.toContain("Cellules");
  });

  it("renders the Radio workspace body when one is provided", async () => {
    localStorage.clear();
    const onTab = vi.fn();
    await render(
      <LayerExplorer
        currentZoom={6}
        overlayStates={{}}
        onToggleVisibility={vi.fn()}
        onChangeOpacity={vi.fn()}
        onActiveTabChange={onTab}
        radioContent={<div data-testid="radio-body">Espace radio</div>}
      />,
    );
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Espace Radio"]')?.click());
    expect(container.querySelector('[data-testid="radio-body"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="radio-placeholder"]')).toBeNull();
    expect(onTab).toHaveBeenLastCalledWith("radio");
  });

  it("keeps only the cartographic theme in the physical-site panel", async () => {
    await render(
      <LayerExplorer
        currentZoom={6}
        overlayStates={{}}
        onToggleVisibility={vi.fn()}
        onChangeOpacity={vi.fn()}
        networkFilters={{ ...DEFAULT_NETWORK_FILTERS }}
        onNetworkFiltersChange={vi.fn()}
      />,
    );
    expect(container.textContent).toContain("Thème cartographique");
    expect(container.textContent).not.toContain("Filtres et affichage");
    expect(container.querySelector('[aria-label="Thème du réseau"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Mois de l’inventaire réseau"]')).toBeNull();
    expect(container.querySelector('[aria-label="Fabricant RAN"]')).toBeNull();
    expect(container.querySelector('[aria-label="Statut normalisé"]')).toBeNull();
  });

  it("D & E. spatial tool launcher opens menu and activates tool", async () => {
    const onModeChange = vi.fn();
    await render(
      <SpatialToolRail
        map={null}
        mode="navigate"
        onModeChange={onModeChange}
        isOpen={true}
      />,
    );
    expect(container.querySelector(".spatial-tool-dropdown")).not.toBeNull();
    expect(container.textContent).toContain("Sélection");
    expect(container.textContent).toContain("Mesurer");
    expect(container.textContent).toContain("Annotation");
    expect(container.textContent).toContain("Inspecter les données");

    // Click distance measurement
    const distanceBtn = [...container.querySelectorAll<HTMLButtonElement>(".tool-dropdown-item")].find((button) => button.textContent?.includes("Distance"));
    await act(async () => distanceBtn?.click());
    expect(onModeChange).toHaveBeenCalledWith("distance");
    await act(async () => {
      container.querySelector<HTMLButtonElement>(".spatial-launcher-btn")?.click();
      container.querySelector<HTMLButtonElement>(".tool-inspect-item")?.click();
    });
    expect(onModeChange).toHaveBeenCalledWith("inspect");

  });

  it("G. undo/redo and clear are absent when no drawing session exists", async () => {
    await render(
      <SpatialToolRail
        map={null}
        mode="distance"
        onModeChange={vi.fn()}
        canUndo={false}
        canRedo={false}
        geometries={[]}
      />,
    );
    expect(container.querySelector(".spatial-active-toolbar")).not.toBeNull();
    expect(container.querySelector("button[title='Annuler']")).toBeNull();
    expect(container.querySelector("button[title='Rétablir']")).toBeNull();
    expect(container.querySelector("button[title='Effacer']")).toBeNull();
  });

  it("H & I. overflow menu keeps only PNG export, fullscreen, and diagnostics", async () => {
    await render(
      <MapOverflowMenu
        onMessage={vi.fn()}
        onExportPng={vi.fn()}
        onOpenDiagnostics={vi.fn()}
        isOpen={true}
        onToggle={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const menu = container.querySelector(".map-overflow-menu");
    expect(menu).not.toBeNull();
    expect(container.textContent).toContain("Exporter la carte en PNG");
    expect(container.textContent).toContain("Plein écran");
    expect(container.textContent).toContain("Diagnostic d’exécution");
    expect(container.textContent).not.toContain("Vues enregistrées");

    // Ensure Partager and Présentation are not in the menu
    expect(container.textContent).not.toContain("Partager");
    expect(container.textContent).not.toContain("Présentation");
  });

  it("J & K. basemap selector exposes Plan, neutral Territoire, and Satellite", async () => {
    const onModeChange = vi.fn();
    await render(
      <BasemapControl
        mode="plan"
        contextState="ready"
        satelliteState="idle"
        onModeChange={onModeChange}
        isOpen={true}
      />,
    );
    const menu = container.querySelector(".basemap-dropdown-menu");
    expect(menu).not.toBeNull();
    expect(container.textContent).toContain("Plan (Vectoriel)");
    expect(container.textContent).toContain("Satellite (Esri)");
    expect(container.textContent).toContain("Territoire");
    expect(container.textContent).toContain("Fond neutre");
    const territoryOption = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'),
    ).find((button) => button.textContent?.includes("Territoire"));
    expect(territoryOption).toBeDefined();
    await act(async () => territoryOption?.click());
    expect(onModeChange).toHaveBeenCalledWith("territory");
  });

  it("L. Escape closes overflow menu", async () => {
    const onClose = vi.fn();
    await render(
      <MapOverflowMenu
        onMessage={vi.fn()}
        onExportPng={vi.fn()}
        isOpen={true}
        onToggle={vi.fn()}
        onClose={onClose}
      />,
    );
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("M. LayerExplorer supports user-controlled site clustering toggle", async () => {
    localStorage.clear();
    const onToggleClustering = vi.fn();
    await render(
      <LayerExplorer
        currentZoom={6}
        overlayStates={{}}
        onToggleVisibility={vi.fn()}
        onChangeOpacity={vi.fn()}
        networkSitesVisible={true}
        networkSitesCount={2884}
        networkClusteringEnabled={true}
        onToggleNetworkClustering={onToggleClustering}
      />,
    );

    const toggle = container.querySelector<HTMLInputElement>("#network-clustering-toggle");
    expect(toggle).not.toBeNull();
    expect(toggle?.checked).toBe(true);
    expect(container.textContent).toContain("Regrouper les sites");

    await act(async () => {
      toggle?.click();
    });
    expect(onToggleClustering).toHaveBeenCalledWith(false);
  });

  it("renders the Vues tab and delegates saved-view actions", async () => {
    const view = {
      id: "view-a",
      name: "Vue A",
      favorite: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      camera: { longitude: 10, latitude: 36, zoom: 8, bearing: 0, pitch: 0 },
      basemap: "plan",
      mapMode: "plan",
      viewMode3D: "2d",
      compareMode: false,
      taskMode: "visualiser",
      filters: [],
      visibleLayers: [],
      opacities: {},
      enabledFilterIds: [],
      populationDotUnit: 1000,
      networkSitesVisible: true,
      networkClusteringEnabled: true,
      networkCoverageVisible: true,
      coverageMode: "network",
      coverageOpacity: 0.65,
      renderingProfile: "balanced",
      relief3d: false,
    } satisfies SavedMapView;
    const onApply = vi.fn();
    const onFavorite = vi.fn();
    await render(
      <LayerExplorer
        currentZoom={6}
        overlayStates={{}}
        onToggleVisibility={vi.fn()}
        onChangeOpacity={vi.fn()}
        savedViews={[view]}
        activeViewId={view.id}
        activeViewDirty
        onApplyView={onApply}
        onToggleViewFavorite={onFavorite}
      />,
    );
    const viewsTab = container.querySelector<HTMLButtonElement>('[aria-label="Vues enregistrées"]');
    await act(async () => viewsTab?.click());
    expect(container.textContent).toContain("Vues enregistrées");
    expect(container.textContent).toContain("Vue A · modifiée");
    expect(container.textContent).not.toContain("Démographie & Population");
    await act(async () => container.querySelector<HTMLButtonElement>('.view-name-btn')?.click());
    expect(onApply).toHaveBeenCalledWith(view);
    const favorite = container.querySelector<HTMLButtonElement>('[aria-label="Ajouter aux favoris Vue A"]');
    await act(async () => favorite?.click());
    expect(onFavorite).toHaveBeenCalledWith(view.id);
  });
});
