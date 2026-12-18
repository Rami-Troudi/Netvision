import { describe, it, expect, vi } from "vitest";
import type maplibregl from "maplibre-gl";
import {
  getTerrainTileUrl,
  installTerrainSource,
  enableTerrain,
  disableTerrain,
  isTerrainActive,
  TERRAIN_SOURCE_ID,
  TERRAIN_BOUNDS,
  DEFAULT_TERRAIN_ARTIFACT_ID,
} from "./terrain";
import {
  installBuildingExtrusionLayer,
  syncBuildingLayersForMode,
  BUILDING_EXTRUSION_LAYER_ID,
  BUILDING_FILL_LAYER_ID,
  BUILDING_LINE_LAYER_ID,
} from "./buildings3d";
import { transitionTo3D, transitionTo2D } from "./camera3d";
import {
  encodeMapLink,
  decodeMapLink,
  recoverWorkspace,
  WORKSPACE_SCHEMA_VERSION,
} from "../../workspace/persistence";

describe("3D Terrain Module", () => {
  it("generates correct Terrain-RGB tile URL", () => {
    const defaultUrl = getTerrainTileUrl();
    expect(defaultUrl).toContain(`/tiles/raster/cog/tiles/WebMercatorQuad/{z}/{x}/{y}.png?artifact=${DEFAULT_TERRAIN_ARTIFACT_ID}`);
    expect(defaultUrl).toContain("resampling=nearest");

    const customUrl = getTerrainTileUrl("http://custom-raster:8001");
    expect(customUrl).toBe(`http://custom-raster:8001/cog/tiles/WebMercatorQuad/{z}/{x}/{y}.png?artifact=${DEFAULT_TERRAIN_ARTIFACT_ID}&resampling=nearest`);
  });

  it("installs and enables terrain on MapLibre map", () => {
    const sources: Record<string, unknown> = {};
    let currentTerrain: unknown = null;

    const mockMap = {
      getSource: vi.fn((id: string) => sources[id]),
      addSource: vi.fn((id: string, def: unknown) => {
        sources[id] = def;
      }),
      setTerrain: vi.fn((terr: unknown) => {
        currentTerrain = terr;
      }),
      getTerrain: vi.fn(() => currentTerrain),
    } as unknown as maplibregl.Map;

    installTerrainSource(mockMap, "/tiles/raster");
    expect(mockMap.addSource).toHaveBeenCalledWith(TERRAIN_SOURCE_ID, expect.objectContaining({
      type: "raster-dem",
      encoding: "mapbox",
      tileSize: 256,
      bounds: TERRAIN_BOUNDS,
    }));

    enableTerrain(mockMap, "/tiles/raster", 1.2);
    expect(mockMap.setTerrain).toHaveBeenCalledWith({
      source: TERRAIN_SOURCE_ID,
      exaggeration: 1.2,
    });
    expect(isTerrainActive(mockMap)).toBe(true);

    disableTerrain(mockMap);
    expect(mockMap.setTerrain).toHaveBeenCalledWith(null);
  });
});

describe("3D Buildings Module", () => {
  it("installs building fill-extrusion layer", () => {
    const sources: Record<string, unknown> = {};
    const layers: Record<string, unknown> = {};

    const mockMap = {
      getSource: vi.fn((id: string) => sources[id]),
      addSource: vi.fn((id: string, def: unknown) => {
        sources[id] = def;
      }),
      getLayer: vi.fn((id: string) => layers[id]),
      addLayer: vi.fn((layer: { id: string }) => {
        layers[layer.id] = layer;
      }),
    } as unknown as maplibregl.Map;

    installBuildingExtrusionLayer(mockMap, "/tiles/vector");
    expect(mockMap.addLayer).toHaveBeenCalledWith(
      expect.objectContaining({
        id: BUILDING_EXTRUSION_LAYER_ID,
        type: "fill-extrusion",
        minzoom: 15,
      }),
      undefined
    );
  });

  it("synchronizes building layers for 2D vs 3D mode", () => {
    const layerVisibility: Record<string, string> = {
      [BUILDING_FILL_LAYER_ID]: "visible",
      [BUILDING_LINE_LAYER_ID]: "visible",
      [BUILDING_EXTRUSION_LAYER_ID]: "none",
    };

    const mockMap = {
      getLayer: vi.fn((id: string) => Boolean(layerVisibility[id])),
      setLayoutProperty: vi.fn((id: string, prop: string, val: string) => {
        if (prop === "visibility") layerVisibility[id] = val;
      }),
      setPaintProperty: vi.fn(),
    } as unknown as maplibregl.Map;

    // Mode 3D with buildings overlay enabled
    syncBuildingLayersForMode(mockMap, true, true, 0.8);
    expect(layerVisibility[BUILDING_FILL_LAYER_ID]).toBe("none");
    expect(layerVisibility[BUILDING_LINE_LAYER_ID]).toBe("none");
    expect(layerVisibility[BUILDING_EXTRUSION_LAYER_ID]).toBe("visible");
    expect(mockMap.setPaintProperty).toHaveBeenCalledWith(BUILDING_EXTRUSION_LAYER_ID, "fill-extrusion-opacity", 0.8);

    // Mode 2D with buildings overlay enabled
    syncBuildingLayersForMode(mockMap, false, true, 0.8);
    expect(layerVisibility[BUILDING_FILL_LAYER_ID]).toBe("visible");
    expect(layerVisibility[BUILDING_LINE_LAYER_ID]).toBe("visible");
    expect(layerVisibility[BUILDING_EXTRUSION_LAYER_ID]).toBe("none");

    // Buildings overlay disabled
    syncBuildingLayersForMode(mockMap, true, false);
    expect(layerVisibility[BUILDING_FILL_LAYER_ID]).toBe("none");
    expect(layerVisibility[BUILDING_LINE_LAYER_ID]).toBe("none");
    expect(layerVisibility[BUILDING_EXTRUSION_LAYER_ID]).toBe("none");
  });
});

describe("3D Camera Controller", () => {
  it("transitions camera smoothly to 3D and 2D", () => {
    const mockMap = {
      setMaxPitch: vi.fn(),
      getBearing: vi.fn(() => 0),
      easeTo: vi.fn(),
      dragRotate: { enable: vi.fn() },
      touchPitch: { enable: vi.fn() },
      keyboard: { enable: vi.fn() },
    } as unknown as maplibregl.Map;

    transitionTo3D(mockMap, { pitch: 55, bearing: 15, duration: 900 });
    expect(mockMap.easeTo).toHaveBeenCalledWith({
      pitch: 55,
      bearing: 15,
      duration: 900,
      essential: true,
    });

    transitionTo2D(mockMap, { duration: 500 });
    expect(mockMap.easeTo).toHaveBeenCalledWith({
      pitch: 0,
      bearing: 0,
      duration: 500,
      essential: true,
    });
  });
});

describe("3D Workspace & Saved Views Persistence", () => {
  it("encodes and decodes 3D map links", () => {
    const camera = { longitude: 10.1815, latitude: 36.8065, zoom: 14.5, bearing: -12.5, pitch: 48.0 };
    const link = encodeMapLink(camera, {
      basemap: "satellite",
      taskMode: "visualiser",
      viewMode3D: "3d",
      territory: "TN11",
    });

    expect(link).toContain("mode3d=1");
    expect(link).toContain("bearing=-12.5");
    expect(link).toContain("pitch=48.0");
    expect(link).toContain("fond=satellite");

    const decoded = decodeMapLink(link);
    expect(decoded).not.toBeNull();
    expect(decoded?.viewMode3D).toBe("3d");
    expect(decoded?.camera.pitch).toBe(48.0);
    expect(decoded?.camera.bearing).toBe(-12.5);
    expect(decoded?.basemap).toBe("satellite");
  });

  it("recovers saved views with 3D exploration properties", () => {
    const rawWorkspace = JSON.stringify({
      version: WORKSPACE_SCHEMA_VERSION,
      views: [
        {
          id: "view-3d-1",
          name: "Vue 3D Tunis",
          camera: { longitude: 10.18, latitude: 36.8, zoom: 14, bearing: -8, pitch: 50 },
          basemap: "satellite",
          viewMode3D: "3d",
          taskMode: "visualiser",
          visibleLayers: ["roads", "overture-buildings"],
        },
      ],
    });

    const workspace = recoverWorkspace(rawWorkspace);
    expect(workspace.views).toHaveLength(1);
    expect(workspace.views[0].viewMode3D).toBe("3d");
    expect(workspace.views[0].camera.pitch).toBe(50);
    expect(workspace.views[0].camera.bearing).toBe(-8);
  });
});
