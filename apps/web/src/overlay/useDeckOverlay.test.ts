import { describe, expect, it, vi } from "vitest";
import { ScreenGridLayer } from "@deck.gl/aggregation-layers";
import { DataFilterExtension } from "@deck.gl/extensions";
import { MVTLayer } from "@deck.gl/geo-layers";
import { ScatterplotLayer } from "@deck.gl/layers";
import { MapboxOverlay } from "@deck.gl/mapbox";
import { buildLayers, buildTechnicalPointLayer, isOperationalAggregateVisible, isOperationalDetailVisible, OPERATIONAL_DETAIL_ZOOM, operationalDetailZoom } from "./useDeckOverlay";

describe("useDeckOverlay layer building and LOD transitions", () => {
  it("builds technical point layer with expected attributes", () => {
    const onInspect = vi.fn();
    const layer = buildTechnicalPointLayer(
      { visible: true, opacity: 0.9, onInspect },
      ScatterplotLayer,
    );

    expect(layer.id).toBe("deck-technical-points");
    expect(layer.props.visible).toBe(true);
    expect(layer.props.opacity).toBe(0.9);
  });

  it("verifies explicit LOD rule has non-overlapping transitions", () => {
    const metadata = {
      status: "available" as const,
      dataset_id: "synthetic-test",
      dataset_revision: "rev-1",
      tile_schema_version: "v1",
      cache_identity: "cache-1",
      feature_count: 2,
      raw_zoom_range: [11, 18] as [number, number],
      aggregate_zoom_range: [5, 13] as [number, number],
      tile_url: "/tiles/vector/sites/{z}/{x}/{y}?rev=cache-1",
      supported_filters: [],
    };
    const layerFilter = (layerId: string, zoom: number): boolean => {
      if (layerId === "deck-benchmark-grid") return zoom < OPERATIONAL_DETAIL_ZOOM;
      if (layerId === "deck-benchmark-points") return zoom >= OPERATIONAL_DETAIL_ZOOM;
      if (layerId === "deck-operational-aggregates") return isOperationalAggregateVisible(zoom, metadata);
      if (layerId === "deck-operational-sites") return isOperationalDetailVisible(zoom, metadata);
      return true;
    };

    expect(operationalDetailZoom(metadata)).toBe(11);

    // Below transition (zoom 6, 8, 10.9)
    expect(layerFilter("deck-operational-aggregates", 6)).toBe(true);
    expect(layerFilter("deck-operational-sites", 6)).toBe(false);

    expect(layerFilter("deck-operational-aggregates", 10.9)).toBe(true);
    expect(layerFilter("deck-operational-sites", 10.9)).toBe(false);

    // At transition (zoom 11)
    expect(layerFilter("deck-operational-aggregates", 11)).toBe(false);
    expect(layerFilter("deck-operational-sites", 11)).toBe(true);

    // Above transition (zoom 14, 18)
    expect(layerFilter("deck-operational-aggregates", 14)).toBe(false);
    expect(layerFilter("deck-operational-sites", 14)).toBe(true);

    // Benchmark LOD below and above z9
    expect(layerFilter("deck-benchmark-grid", 8.9)).toBe(true);
    expect(layerFilter("deck-benchmark-points", 8.9)).toBe(false);
    expect(layerFilter("deck-benchmark-grid", 9.0)).toBe(false);
    expect(layerFilter("deck-benchmark-points", 9.0)).toBe(true);
  });

  it("builds both operational layers from revision-addressed metadata", () => {
    const layers = buildLayers({
      mapRef: { current: null },
      mapReady: true,
      enabled: false,
      diagnosticsVisible: false,
      diagnosticsOpacity: 0.9,
      operationalVisible: true,
      operationalOpacity: 0.9,
      infrastructure: {
        status: "available",
        dataset_id: "synthetic-test",
        dataset_revision: "revision-a",
        cache_identity: "cache-a",
        tile_schema_version: "v1",
        feature_count: 2,
        raw_zoom_range: [9, 22],
        aggregate_zoom_range: [4, 13],
        tile_url: "/tiles/vector/raw/{z}/{x}/{y}",
        raw_tile_url: "/tiles/vector/raw/{z}/{x}/{y}?rev=cache-a",
        aggregate_tile_url: "/tiles/vector/aggregate/{z}/{x}/{y}?rev=cache-a",
        supported_filters: [],
      },
      martinUrl: "/tiles/vector",
      filters: {
        technologyRange: [0, 31], statusRange: [0, 15], utilizationRange: [0, 100], capacityRange: [0, 1_000_000], priorityRange: [0, 5],
      },
      profile: "balanced",
      onInspect: vi.fn(),
    }, { MapboxOverlay, ScatterplotLayer, MVTLayer, DataFilterExtension, ScreenGridLayer });

    expect(layers.map((layer) => layer.id)).toEqual(["deck-operational-aggregates", "deck-operational-sites"]);
    expect((layers[0].props.data as string)).toContain("rev=cache-a");
    expect((layers[1].props.data as string)).toContain("rev=cache-a");
    expect(window.__SMART_CAPEX_DECK_DIAGNOSTICS__).toMatchObject({ benchmarkSize: 0, layerIds: ["deck-operational-aggregates", "deck-operational-sites"] });
  });

  it("uses the ordinal stream to thin population dots at any slider value", () => {
    const layers = buildLayers({
      mapRef: { current: null },
      mapReady: true,
      enabled: false,
      diagnosticsVisible: false,
      diagnosticsOpacity: 0.9,
      operationalVisible: false,
      operationalOpacity: 0.9,
      populationDotsVisible: true,
      populationDotUnit: 10_000,
      populationDots: {
        status: "available",
        dataset_id: "stage4.ghsl.population-dots",
        source_dataset: "JRC GHS-POP R2023A epoch 2025",
        tile_schema_version: "v1",
        tile_url: "/tiles/vector/population-dots-v1/{z}/{x}/{y}",
        min_zoom: 6,
        max_zoom: 22,
        base_unit: 100,
        supported_units: [100, 10_000],
        base_dot_count: 100,
        method_version: "ghs-pop-systematic-v1",
      },
      martinUrl: "/tiles/vector",
      filters: {
        technologyRange: [0, 31], statusRange: [0, 15], utilizationRange: [0, 100], capacityRange: [0, 1_000_000], priorityRange: [0, 5],
      },
      profile: "balanced",
      onInspect: vi.fn(),
    }, { MapboxOverlay, ScatterplotLayer, MVTLayer, DataFilterExtension, ScreenGridLayer });

    const populationLayer = layers.find((layer) => layer.id === "deck-ghsl-population-dots") as unknown as { props: {
      filterRange: number[];
      getFilterValue: (feature: { properties: { ordinal: number } }) => number;
    } };
    expect(populationLayer.props.filterRange).toEqual([0, 0]);
    expect(populationLayer.props.getFilterValue({ properties: { ordinal: 100 } })).toBe(0);
    expect(populationLayer.props.getFilterValue({ properties: { ordinal: 101 } })).toBe(1);
  });

  it("adapts network footprints: 1 outer ring at low zoom (< 9.5), 4 concentric rings at high zoom (>= 9.5)", () => {
    const mockSites: import("../types/network").NetworkSiteFeature[] = [
      {
        type: "Feature",
        id: "TN-MOCK-00001",
        geometry: { type: "Point", coordinates: [10.18, 36.81] },
        properties: {
          site_id: "TN-MOCK-00001",
          site_name: "Mock Site 1",
          coverage_range_m: 2000,
          urban_class: "URBAN",
          is_mock: true,
          technology_profile: "2G/3G/4G",
        },
      },
    ];

    const baseOptions = {
      mapRef: { current: null },
      mapReady: true,
      enabled: false,
      diagnosticsVisible: false,
      diagnosticsOpacity: 0.9,
      operationalVisible: false,
      operationalOpacity: 0.9,
      martinUrl: "/tiles/vector",
      filters: {
        technologyRange: [0, 31] as [number, number],
        statusRange: [0, 15] as [number, number],
        utilizationRange: [0, 100] as [number, number],
        capacityRange: [0, 1_000_000] as [number, number],
        priorityRange: [0, 5] as [number, number],
      },
      profile: "balanced" as const,
      onInspect: vi.fn(),
    };

    // Low zoom (z = 6.4 < 9.5) -> Only 1 outer ring
    const lowZoomLayers = buildLayers({
      ...baseOptions,
      networkFootprints: {
        sites: mockSites,
        visible: true,
        opacity: 0.7,
        selectedSite: mockSites[0],
        zoom: 6.4,
      },
    }, { MapboxOverlay, ScatterplotLayer, MVTLayer, DataFilterExtension, ScreenGridLayer });

    const lowZoomIds = lowZoomLayers.map((l) => l.id);
    expect(lowZoomIds).toContain("deck-network-site-footprints");
    expect(lowZoomIds).not.toContain("deck-network-footprint-ring-3");
    expect(lowZoomIds).not.toContain("deck-network-footprint-ring-2");
    expect(lowZoomIds).not.toContain("deck-network-footprint-ring-1");
    expect(lowZoomIds).toContain("deck-network-footprint-selection-ring");

    // High zoom (z = 11.3 >= 9.5) -> All 4 concentric rings
    const highZoomLayers = buildLayers({
      ...baseOptions,
      networkFootprints: {
        sites: mockSites,
        visible: true,
        opacity: 0.7,
        selectedSite: mockSites[0],
        zoom: 11.3,
      },
    }, { MapboxOverlay, ScatterplotLayer, MVTLayer, DataFilterExtension, ScreenGridLayer });

    const highZoomIds = highZoomLayers.map((l) => l.id);
    expect(highZoomIds).toContain("deck-network-site-footprints");
    expect(highZoomIds).toContain("deck-network-footprint-ring-3");
    expect(highZoomIds).toContain("deck-network-footprint-ring-2");
    expect(highZoomIds).toContain("deck-network-footprint-ring-1");
    expect(highZoomIds).toContain("deck-network-footprint-selection-ring");

    // Verify meter-based radius configuration
    const footprintLayer = highZoomLayers.find((l) => l.id === "deck-network-site-footprints") as unknown as {
      props: { radiusUnits: string; getRadius: (d: import("../types/network").NetworkSiteFeature) => number };
    };
    expect(footprintLayer.props.radiusUnits).toBe("meters");
    expect(footprintLayer.props.getRadius(mockSites[0])).toBe(2000);
  });

  it("keeps the base footprint layer data and colors independent of selection", () => {
    const site = {
      type: "Feature" as const,
      id: "TN-MOCK-00001",
      geometry: { type: "Point" as const, coordinates: [10.18, 36.81] as [number, number] },
      properties: {
        site_id: "TN-MOCK-00001",
        site_name: "Mock Site 1",
        coverage_range_m: 2_000,
        urban_class: "URBAN",
        is_mock: true,
        technology_profile: "2G/3G/4G",
      },
    };
    const options = {
      mapRef: { current: null },
      mapReady: true,
      enabled: false,
      diagnosticsVisible: false,
      diagnosticsOpacity: 0.9,
      operationalVisible: false,
      operationalOpacity: 0.9,
      martinUrl: "/tiles/vector",
      filters: {
        technologyRange: [0, 31] as [number, number],
        statusRange: [0, 15] as [number, number],
        utilizationRange: [0, 100] as [number, number],
        capacityRange: [0, 1_000_000] as [number, number],
        priorityRange: [0, 5] as [number, number],
      },
      profile: "balanced" as const,
      onInspect: vi.fn(),
    };
    const base = buildLayers({
      ...options,
      networkFootprints: { sites: [site], visible: true, opacity: 0.7, selectedSite: null, zoom: 11 },
    }, { MapboxOverlay, ScatterplotLayer, MVTLayer, DataFilterExtension, ScreenGridLayer });
    const selected = buildLayers({
      ...options,
      networkFootprints: { sites: [site], visible: true, opacity: 0.7, selectedSite: site, zoom: 11 },
    }, { MapboxOverlay, ScatterplotLayer, MVTLayer, DataFilterExtension, ScreenGridLayer });

    const baseLayer = base.find((layer) => layer.id === "deck-network-site-footprints");
    const selectedBaseLayer = selected.find((layer) => layer.id === "deck-network-site-footprints");
    const baseProps = baseLayer?.props as unknown as { data?: unknown; getFillColor?: unknown };
    const selectedBaseProps = selectedBaseLayer?.props as unknown as { data?: unknown; getFillColor?: unknown };
    expect(baseProps.data).toEqual(selectedBaseProps.data);
    expect(baseProps.getFillColor).toEqual(selectedBaseProps.getFillColor);
    expect(selected.filter((layer) => layer.id === "deck-network-footprint-selection-ring")).toHaveLength(1);
    expect(selected.find((layer) => layer.id === "deck-network-footprint-selection-ring")?.props.data).toHaveLength(1);
  });
});
