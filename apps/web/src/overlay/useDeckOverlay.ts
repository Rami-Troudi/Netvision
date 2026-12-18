import { useEffect, useRef, type RefObject } from "react";
import type { Map as MapLibreMap, IControl } from "maplibre-gl";
import type { Layer } from "@deck.gl/core";
import { MVTLoader } from "@loaders.gl/mvt";
import mvtWorkerUrl from "@loaders.gl/mvt/mvt-worker.js?url";
import { TECHNICAL_POINT_FIXTURE, type TechnicalPoint } from "./fixtures";
import { generateTunisiaBenchmark, requestedBenchmarkSize } from "./benchmarkFixture";
import type { GpuFilterState, InfrastructureTileMetadata, InspectedFeature, PopulationDotMetadata, PopulationDotUnit, RenderingQualityProfile } from "../types/overlay";
import { classifyTileWeight } from "../tileGuardrails";

export interface TechnicalPointLayerOptions { visible: boolean; opacity: number; onInspect: (feature: InspectedFeature) => void; }

export function buildTechnicalPointLayer({ visible, opacity, onInspect }: TechnicalPointLayerOptions, ScatterplotLayer: typeof import("@deck.gl/layers").ScatterplotLayer): Layer {
  return new ScatterplotLayer<TechnicalPoint, { beforeId?: string }>({
    id: "deck-technical-points", beforeId: "anchor-selection",
    data: TECHNICAL_POINT_FIXTURE as TechnicalPoint[], getPosition: (d) => d.coordinates,
    getFillColor: (d) => d.color, getLineColor: [255, 255, 255, 220], lineWidthMinPixels: 1.5,
    stroked: true, filled: true, radiusUnits: "meters",
    getRadius: (d) => d.nodeClass === "Class A" ? 240 : d.nodeClass === "Class B" ? 180 : 120,
    radiusMinPixels: 4, radiusMaxPixels: 16, opacity: Math.max(0.05, Math.min(1, opacity)),
    pickable: visible, visible, autoHighlight: true, highlightColor: [255, 255, 255, 140],
    onClick: (info) => {
      if (!info.object) return;
      const pt = info.object as TechnicalPoint;
      onInspect({ id: pt.id, title: pt.name, featureType: "Point technique", dataset: "Fixture technique Stage 4",
        source: "deck.gl WebGL ScatterplotLayer", versionDate: "2026-08", authority: "Smart CapEx synthétique",
        geometryStatus: "synthetic", coordinates: pt.coordinates,
        properties: { Classe: pt.nodeClass, Catégorie: pt.category, Altitude: `${pt.elevationM} m`, Synthétique: true } });
    },
  });
}

export interface UseDeckOverlayOptions {
  mapRef: RefObject<MapLibreMap | null>; mapReady: boolean; enabled: boolean;
  diagnosticsVisible: boolean; diagnosticsOpacity: number;
  operationalVisible: boolean; operationalOpacity: number;
  infrastructure?: InfrastructureTileMetadata | null; martinUrl: string;
  populationDots?: PopulationDotMetadata | null; populationDotsVisible?: boolean;
  populationDotsOpacity?: number; populationDotUnit?: PopulationDotUnit;
  filters: GpuFilterState; profile: RenderingQualityProfile;
  onInspect: (feature: InspectedFeature) => void; onReady?: () => void; onFirstRender?: () => void;
  onOperationalTileLoad?: (count: number) => void; onOperationalError?: (message: string) => void;
  onPopulationLoad?: () => void; onPopulationError?: (message: string) => void;
  networkFootprints?: {
    sites: import("../types/network").NetworkSiteFeature[];
    visible: boolean;
    opacity: number;
    selectedSite: import("../types/network").NetworkSiteFeature | null;
    zoom?: number;
  } | null;
}

export type DeckModules = {
  MapboxOverlay: typeof import("@deck.gl/mapbox").MapboxOverlay;
  ScatterplotLayer: typeof import("@deck.gl/layers").ScatterplotLayer;
  MVTLayer?: typeof import("@deck.gl/geo-layers").MVTLayer;
  DataFilterExtension?: typeof import("@deck.gl/extensions").DataFilterExtension;
  ScreenGridLayer?: typeof import("@deck.gl/aggregation-layers").ScreenGridLayer;
};
export const OPERATIONAL_DETAIL_ZOOM = 9;

export function operationalDetailZoom(metadata: InfrastructureTileMetadata): number {
  return Math.max(OPERATIONAL_DETAIL_ZOOM, metadata.raw_zoom_range[0]);
}

export function isOperationalAggregateVisible(zoom: number, metadata: InfrastructureTileMetadata): boolean {
  return zoom < operationalDetailZoom(metadata);
}

export function isOperationalDetailVisible(zoom: number, metadata: InfrastructureTileMetadata): boolean {
  return zoom >= operationalDetailZoom(metadata);
}

export function benchmarkLayerId(zoom: number): "deck-benchmark-grid" | "deck-benchmark-points" {
  return zoom < OPERATIONAL_DETAIL_ZOOM ? "deck-benchmark-grid" : "deck-benchmark-points";
}

let benchmarkData: ReturnType<typeof generateTunisiaBenchmark> | null = null;
const statusColor = (status: number): [number, number, number, number] => status === 0 ? [22, 163, 74, 235] : status === 1 ? [255, 121, 0, 235] : [220, 38, 38, 235];
const integerCategories = ([minimum, maximum]: [number, number]) => Array.from({ length: maximum - minimum + 1 }, (_, index) => minimum + index);

function revisionAddressedTileUrl(template: string, revision: string | null | undefined): string {
  if (!revision || template.includes("?rev=")) return template;
  return `${template}?rev=${encodeURIComponent(revision)}`;
}

function publishDeckDiagnostics(state: import("../types/overlay").DeckDiagnosticsState): void {
  if (typeof window !== "undefined") window.__SMART_CAPEX_DECK_DIAGNOSTICS__ = state;
}

export function buildLayers(options: UseDeckOverlayOptions, modules: DeckModules): Layer[] {
  const result: Layer[] = [];
  const syntheticCoverage = options.networkFootprints?.sites?.filter(
    (site) => site.properties.is_synthetic !== false && site.properties.coverage_range_m != null,
  ) ?? [];
  if (options.networkFootprints?.visible && syntheticCoverage.length) {
    const fp = options.networkFootprints;
    const baseOpacity = Math.max(0.05, Math.min(1, fp.opacity));
    const isLowZoom = fp.zoom !== undefined && fp.zoom < 9.5;

    // At low zoom (< 9.5) render a single outer ring for clean national overview.
    // At high zoom (>= 9.5) render 4 concentric rings (100%, 75%, 50%, 25%).
    const rings = isLowZoom
      ? [
          {
            id: "deck-network-site-footprints",
            scale: 1.0,
            color: [37, 99, 235, 30] as [number, number, number, number],
            selColor: [255, 121, 0, 70] as [number, number, number, number],
            dimColor: [37, 99, 235, 12] as [number, number, number, number],
          },
        ]
      : [
          {
            id: "deck-network-site-footprints",
            scale: 1.0,
            color: [37, 99, 235, 25] as [number, number, number, number],
            selColor: [255, 121, 0, 50] as [number, number, number, number],
            dimColor: [37, 99, 235, 10] as [number, number, number, number],
          },
          {
            id: "deck-network-footprint-ring-3",
            scale: 0.75,
            color: [16, 185, 129, 35] as [number, number, number, number],
            selColor: [255, 158, 11, 65] as [number, number, number, number],
            dimColor: [16, 185, 129, 14] as [number, number, number, number],
          },
          {
            id: "deck-network-footprint-ring-2",
            scale: 0.5,
            color: [245, 158, 11, 45] as [number, number, number, number],
            selColor: [245, 158, 11, 85] as [number, number, number, number],
            dimColor: [245, 158, 11, 18] as [number, number, number, number],
          },
          {
            id: "deck-network-footprint-ring-1",
            scale: 0.25,
            color: [239, 68, 68, 55] as [number, number, number, number],
            selColor: [239, 68, 68, 110] as [number, number, number, number],
            dimColor: [239, 68, 68, 22] as [number, number, number, number],
          },
        ];

    for (const ring of rings) {
      result.push(new modules.ScatterplotLayer<import("../types/network").NetworkSiteFeature, { beforeId?: string }>({
        id: ring.id,
        beforeId: "anchor-deck-points",
        data: syntheticCoverage,
        getPosition: (d) => d.geometry.coordinates,
        getRadius: (d) => (d.properties.coverage_range_m ?? 0) * ring.scale,
        radiusUnits: "meters",
        stroked: false,
        filled: true,
        getFillColor: ring.color,
        opacity: baseOpacity,
        visible: true,
        pickable: false,
      }) as Layer);
    }

    if (fp.selectedSite) {
      const selectedSites = [fp.selectedSite].filter(
        (site) => site.properties.is_synthetic !== false && site.properties.coverage_range_m != null,
      );
      if (selectedSites.length) {
        result.push(new modules.ScatterplotLayer<import("../types/network").NetworkSiteFeature, { beforeId?: string }>({
          id: "deck-network-footprint-selection-ring",
          beforeId: "anchor-deck-points",
          data: selectedSites,
          getPosition: (d) => d.geometry.coordinates,
          getRadius: (d) => d.properties.coverage_range_m ?? 0,
          radiusUnits: "meters",
          stroked: true,
          filled: false,
          lineWidthMinPixels: 2.5,
          getLineColor: [255, 121, 0, 240],
          opacity: baseOpacity,
          visible: true,
          pickable: false,
        }) as Layer);
      }
    }
  }
  if (options.enabled) result.push(buildTechnicalPointLayer({ visible: options.diagnosticsVisible, opacity: options.diagnosticsOpacity, onInspect: options.onInspect }, modules.ScatterplotLayer));
  const benchmarkSize = options.enabled ? requestedBenchmarkSize() : 0;
  if (benchmarkSize && modules.ScreenGridLayer) {
    if (!benchmarkData || benchmarkData.length !== benchmarkSize) benchmarkData = generateTunisiaBenchmark(benchmarkSize);
    result.push(new modules.ScreenGridLayer({ id: "deck-benchmark-grid", data: benchmarkData, cellSizePixels: 28, colorRange: [[255, 237, 213], [255, 121, 0], [196, 58, 0]], gpuAggregation: true, pickable: false }) as Layer);
    result.push(new modules.ScatterplotLayer({ id: "deck-benchmark-points", data: benchmarkData, getFillColor: [255, 121, 0, 170], getRadius: 2, radiusUnits: "pixels", pickable: false }) as Layer);
  }
  const meta = options.infrastructure;
  const population = options.populationDots;
  if (population?.status === "available" && options.populationDotsVisible && modules.MVTLayer && modules.DataFilterExtension) {
    const populationDotUnit = options.populationDotUnit ?? 1_000;
    const thinningFactor = Math.max(1, Math.round(populationDotUnit / 100));
    result.push(new modules.MVTLayer({
      id: "deck-ghsl-population-dots", beforeId: "anchor-selection",
      loaders: [MVTLoader],
      loadOptions: { mvt: { workerUrl: mvtWorkerUrl } },
      data: revisionAddressedTileUrl(population.tile_url, population.cache_identity ?? population.dataset_revision),
      onViewportLoad: () => options.onPopulationLoad?.(),
      onTileError: (error: Error) => options.onPopulationError?.(error.message),
      minZoom: population.min_zoom, maxZoom: population.max_zoom,
      visible: options.populationDotsVisible ?? false, opacity: options.populationDotsOpacity ?? 0.82,
      uniqueIdProperty: "id", pointType: "circle", pointRadiusUnits: "pixels",
      getPointRadius: 2.2, radiusMinPixels: 1.5, radiusMaxPixels: 3,
      getFillColor: [194, 65, 12, 205], getLineColor: [255, 247, 237, 180], getLineWidth: 0.5,
      pickable: options.populationDotsVisible ?? false, autoHighlight: true,
      getFilterValue: (feature: { properties?: Record<string, unknown> }) => Number(feature.properties?.ordinal ?? -1) % thinningFactor,
      filterRange: [0, 0],
      extensions: [new modules.DataFilterExtension({ filterSize: 1, categorySize: 0 })],
      onClick: (rawInfo) => {
        const info = rawInfo as unknown as { object?: { id?: string | number; properties?: Record<string, unknown> }; coordinate?: number[] };
        if (!info.object) return;
        const p = info.object.properties ?? {};
        options.onInspect({
          id: String(info.object.id ?? p.id ?? "population-dot"), title: `1 point = ${populationDotUnit.toLocaleString("fr-FR")} habitants modélisés`,
          featureType: "Symbole statistique de population", dataset: population.source_dataset,
          source: "JRC GHS-POP 2025 → génération déterministe → Martin MVT → deck.gl",
          versionDate: population.source_revision ?? population.dataset_revision ?? "inconnue", authority: "modelled_global", geometryStatus: "modelled",
          coordinates: info.coordinate?.length === 2 ? [info.coordinate[0], info.coordinate[1]] : undefined,
          properties: {
            "Unité de représentation": `${populationDotUnit.toLocaleString("fr-FR")} habitants modélisés`,
            "Valeur de la cellule source": String(p.source_cell_value ?? "Non exposée"),
            "Révision source": String(p.source_revision ?? population.source_revision ?? "Inconnue"),
            "Méthode": population.method_version,
            "Interprétation": "Position statistique; ne localise aucune personne ni aucun ménage réel",
          },
        });
      },
      updateTriggers: { getFilterValue: populationDotUnit },
    }) as Layer);
  }
  if (meta?.status === "available" && options.operationalVisible && modules.MVTLayer && modules.DataFilterExtension) {
    const revision = meta.cache_identity ?? meta.dataset_revision;
    const aggregateTemplate = meta.aggregate_tile_url || `${options.martinUrl}/operational-site-aggregates-v1/{z}/{x}/{y}`;
    const rawTemplate = meta.raw_tile_url || meta.tile_url || `${options.martinUrl}/operational-sites-v1/{z}/{x}/{y}`;
    result.push(new modules.MVTLayer({
      id: "deck-operational-aggregates", beforeId: "anchor-selection",
      loaders: [MVTLoader],
      loadOptions: { mvt: { workerUrl: mvtWorkerUrl } },
      data: revisionAddressedTileUrl(aggregateTemplate, revision),
      minZoom: meta.aggregate_zoom_range[0], maxZoom: meta.aggregate_zoom_range[1],
      visible: options.operationalVisible, opacity: options.operationalOpacity,
      pointType: "circle", pointRadiusUnits: "pixels", getPointRadius: (f: { properties?: Record<string, unknown> }) => Math.min(26, 5 + Math.sqrt(Number(f.properties?.site_count ?? 1))),
      getFillColor: [255, 121, 0, 180], getLineColor: [255, 255, 255, 220], getLineWidth: 1,
      pickable: options.operationalVisible,
      onViewportLoad: (tiles: unknown[]) => options.onOperationalTileLoad?.(tiles.length),
    }) as Layer);
    result.push(new modules.MVTLayer({
      id: "deck-operational-sites", beforeId: "anchor-selection",
      loaders: [MVTLoader],
      loadOptions: { mvt: { workerUrl: mvtWorkerUrl } },
      data: revisionAddressedTileUrl(rawTemplate, revision),
      minZoom: meta.raw_zoom_range[0], maxZoom: meta.raw_zoom_range[1], visible: options.operationalVisible,
      opacity: options.operationalOpacity, pickable: options.operationalVisible, autoHighlight: true,
      uniqueIdProperty: "id", pointType: "circle", pointRadiusUnits: "pixels",
      getPointRadius: options.profile === "performance" ? 3 : options.profile === "quality" ? 7 : 5,
      getFillColor: (f: { properties?: Record<string, unknown> }) => statusColor(Number(f.properties?.operational_status_code ?? 0)),
      getLineColor: [255, 255, 255, 210], getLineWidth: 1,
      getFilterCategory: (f: { properties?: Record<string, unknown> }) => [Number(f.properties?.technology_code ?? 0), Number(f.properties?.operational_status_code ?? 0)],
      filterCategories: [integerCategories(options.filters.technologyRange), integerCategories(options.filters.statusRange)],
      getFilterValue: (f: { properties?: Record<string, unknown> }) => { const p = f.properties ?? {}; return [Number(p.capacity ?? 0), Number(p.utilization_pct ?? 0), Number(p.investment_priority ?? 0)]; },
      filterRange: [options.filters.capacityRange, options.filters.utilizationRange, options.filters.priorityRange],
      extensions: [new modules.DataFilterExtension({ filterSize: 3, categorySize: 2 })],
      onViewportLoad: (tiles: unknown[]) => options.onOperationalTileLoad?.(tiles.length),
      onTileError: (error: Error) => options.onOperationalError?.(error.message),
      onClick: (rawInfo) => {
        const info = rawInfo as unknown as { object?: { id?: string | number; properties?: Record<string, unknown> }; coordinate?: number[] };
        const object = info.object; if (!object) return; const p = object.properties ?? {};
        const siteId = String(p.site_id ?? object.id ?? p.id ?? "site");
        options.onInspect({ id: siteId, title: `Site ${siteId}`,
          featureType: "Site opérationnel", dataset: "Infrastructure opérationnelle", source: "PostGIS → Martin MVT → deck.gl",
          versionDate: meta.dataset_revision ?? "inconnue", authority: "source opérationnelle autorisée", geometryStatus: "authoritative",
          coordinates: info.coordinate?.length === 2 ? [info.coordinate[0], info.coordinate[1]] : undefined, properties: { "Type d’infrastructure": String(p.infrastructure_type ?? "inconnu"), Technologie: Number(p.technology_code ?? 0), Statut: Number(p.operational_status_code ?? 0), Capacité: Number(p.capacity ?? 0), "Utilisation (%)": Number(p.utilization_pct ?? 0), Priorité: Number(p.investment_priority ?? 0) } });
      },
      updateTriggers: { getPointRadius: options.profile, getFilterValue: options.filters, getFilterCategory: options.filters },
    }) as Layer);
  }
  publishDeckDiagnostics({
    benchmarkSize,
    benchmarkFeatureCount: benchmarkSize && benchmarkData ? benchmarkData.length : 0,
    benchmarkLayerIds: result.filter((layer) => layer.id.startsWith("deck-benchmark-")).map((layer) => layer.id),
    layerIds: result.map((layer) => layer.id),
  });
  return result;
}

export function useDeckOverlay(options: UseDeckOverlayOptions) {
  const overlayRef = useRef<InstanceType<typeof import("@deck.gl/mapbox").MapboxOverlay> | null>(null);
  const modulesRef = useRef<DeckModules | null>(null);
  const optionsRef = useRef(options);
  const optionalLoadRef = useRef<Promise<void> | null>(null);
  const onReadyRef = useRef(options.onReady);
  const onFirstRenderRef = useRef(options.onFirstRender);
  const { mapRef, mapReady } = options;

  useEffect(() => {
    onReadyRef.current = options.onReady;
    onFirstRenderRef.current = options.onFirstRender;
  }, [options.onFirstRender, options.onReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    let cancelled = false;
    let createdOverlay: InstanceType<typeof import("@deck.gl/mapbox").MapboxOverlay> | null = null;
    let tileObserver: PerformanceObserver | null = null;

    try {
      tileObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const resource = entry as PerformanceResourceTiming;
          if (!/(?:population-dots-v1|operational-(?:sites|site-aggregates)-v1)/.test(resource.name)) continue;
          if (!resource.transferSize) continue;
          const status = classifyTileWeight({ compressedBytes: resource.transferSize });
          if (typeof window !== "undefined") {
            const current = window.__SMART_CAPEX_TILE_DIAGNOSTICS__ ?? { observed: 0, heavy: 0 };
            window.__SMART_CAPEX_TILE_DIAGNOSTICS__ = {
              observed: current.observed + 1,
              heavy: current.heavy + (status === "HEAVY" ? 1 : 0),
              last: { path: new URL(resource.name).pathname, compressedBytes: resource.transferSize, status: status === "UNKNOWN" ? "OK" : status },
            };
          }
        }
      });
      tileObserver.observe({ type: "resource", buffered: true });
    } catch {
      tileObserver = null;
    }

    // Load every module in one deterministic promise. This removes the race
    // between base overlay creation and optional MVT/aggregation layers.
    const loadModules = async () => {
      try {
        const [mapbox, layers] = await Promise.all([
          import("@deck.gl/mapbox"),
          import("@deck.gl/layers"),
        ]);
        if (cancelled) return;

        modulesRef.current = {
          MapboxOverlay: mapbox.MapboxOverlay,
          ScatterplotLayer: layers.ScatterplotLayer,
        };
        let firstRenderRecorded = false;
        createdOverlay = new modulesRef.current.MapboxOverlay({
          interleaved: true,
          onAfterRender: () => {
            if (firstRenderRecorded) return;
            firstRenderRecorded = true;
            onFirstRenderRef.current?.();
          },
          layerFilter: ({ layer, viewport }) => {
            if (layer.id === "deck-benchmark-grid") return viewport.zoom < OPERATIONAL_DETAIL_ZOOM;
            if (layer.id === "deck-benchmark-points") return viewport.zoom >= OPERATIONAL_DETAIL_ZOOM;
            const metadata = optionsRef.current.infrastructure;
            if (metadata?.status === "available" && layer.id === "deck-operational-aggregates") return isOperationalAggregateVisible(viewport.zoom, metadata);
            if (metadata?.status === "available" && layer.id === "deck-operational-sites") return isOperationalDetailVisible(viewport.zoom, metadata);
            return true;
          },
          layers: [],
        });

        if (cancelled) return;
        overlayRef.current = createdOverlay;
        if (typeof window !== "undefined") {
          window.__SMART_CAPEX_DECK_OVERLAY__ = createdOverlay;
        }
        map.addControl(createdOverlay as unknown as IControl);
        onReadyRef.current?.();

        // Initial layer render
        createdOverlay.setProps({ layers: buildLayers(optionsRef.current, modulesRef.current) });
        const needsMvt = optionsRef.current.infrastructure?.status === "available" || optionsRef.current.populationDots?.status === "available";
        const needsAggregation = optionsRef.current.enabled && requestedBenchmarkSize() > 0;
        if (needsMvt || needsAggregation) {
          optionalLoadRef.current = (async () => {
            if (needsMvt && modulesRef.current && !modulesRef.current.MVTLayer) {
              const [geo, extensions] = await Promise.all([import("@deck.gl/geo-layers"), import("@deck.gl/extensions")]);
              if (modulesRef.current) { modulesRef.current.MVTLayer = geo.MVTLayer; modulesRef.current.DataFilterExtension = extensions.DataFilterExtension; }
            }
            if (needsAggregation && modulesRef.current && !modulesRef.current.ScreenGridLayer) {
              const aggregation = await import("@deck.gl/aggregation-layers");
              if (modulesRef.current) modulesRef.current.ScreenGridLayer = aggregation.ScreenGridLayer;
            }
            if (!cancelled && overlayRef.current && modulesRef.current) overlayRef.current.setProps({ layers: buildLayers(optionsRef.current, modulesRef.current) });
          })().finally(() => { optionalLoadRef.current = null; });
          await optionalLoadRef.current;
        }
      } catch (err) {
        console.error("Failed to initialize deck.gl modules", err);
      }
    };

    void loadModules();

    return () => {
      cancelled = true;
      if (typeof window !== "undefined" && window.__SMART_CAPEX_DECK_OVERLAY__ === overlayRef.current) {
        delete window.__SMART_CAPEX_DECK_OVERLAY__;
      }
      try {
        createdOverlay?.finalize();
      } catch {
        /* best effort */
      }
      overlayRef.current = null;
      modulesRef.current = null;
      optionalLoadRef.current = null;
      tileObserver?.disconnect();
    };
  }, [mapRef, mapReady]);

  // Option changes only update the existing overlay; they never recreate it.
  useEffect(() => {
    optionsRef.current = options;
    if (!overlayRef.current || !modulesRef.current) return;
    const update = async () => {
      const needsMvt = options.infrastructure?.status === "available" || options.populationDots?.status === "available";
      const needsAggregation = options.enabled && requestedBenchmarkSize() > 0;
      if ((needsMvt && !modulesRef.current?.MVTLayer) || (needsAggregation && !modulesRef.current?.ScreenGridLayer)) {
        if (!optionalLoadRef.current) optionalLoadRef.current = (async () => {
          if (needsMvt && modulesRef.current && !modulesRef.current.MVTLayer) {
            const [geo, extensions] = await Promise.all([import("@deck.gl/geo-layers"), import("@deck.gl/extensions")]);
            if (modulesRef.current) { modulesRef.current.MVTLayer = geo.MVTLayer; modulesRef.current.DataFilterExtension = extensions.DataFilterExtension; }
          }
          if (needsAggregation && modulesRef.current && !modulesRef.current.ScreenGridLayer) {
            const aggregation = await import("@deck.gl/aggregation-layers");
            if (modulesRef.current) modulesRef.current.ScreenGridLayer = aggregation.ScreenGridLayer;
          }
        })().finally(() => { optionalLoadRef.current = null; });
        await optionalLoadRef.current;
      }
      if (needsMvt && modulesRef.current && !modulesRef.current.MVTLayer) {
        const [geo, extensions] = await Promise.all([import("@deck.gl/geo-layers"), import("@deck.gl/extensions")]);
        if (modulesRef.current) { modulesRef.current.MVTLayer = geo.MVTLayer; modulesRef.current.DataFilterExtension = extensions.DataFilterExtension; }
      }
      if (needsAggregation && modulesRef.current && !modulesRef.current.ScreenGridLayer) {
        const aggregation = await import("@deck.gl/aggregation-layers");
        if (modulesRef.current) modulesRef.current.ScreenGridLayer = aggregation.ScreenGridLayer;
      }
      if (overlayRef.current && modulesRef.current) overlayRef.current.setProps({ layers: buildLayers(optionsRef.current, modulesRef.current) });
    };
    void update();
  }, [options]);
}
