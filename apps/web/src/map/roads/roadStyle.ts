import type { Map } from "maplibre-gl";
import type { RoadEvidenceMetadata } from "../../types/overlay";
import {
  ROAD_MAJOR_SOURCE_ID,
  ROAD_REGIONAL_SOURCE_ID,
  ROAD_DETAIL_SOURCE_ID,
  ROAD_SELECTION_SOURCE_ID,
  ROAD_MAJOR_LAYER_ID,
  ROAD_MAJOR_CASING_ID,
  ROAD_MAJOR_LABEL_ID,
  ROAD_REGIONAL_LAYER_ID,
  ROAD_REGIONAL_CASING_ID,
  ROAD_REGIONAL_LABEL_ID,
  ROAD_DETAIL_LAYER_ID,
  ROAD_DETAIL_CASING_ID,
  ROAD_DETAIL_LABEL_ID,
  ROAD_SELECTION_CASING_ID,
  ROAD_SELECTION_LINE_ID,
  ROAD_LINE_LAYER_IDS,
  ROAD_CASING_LAYER_IDS,
  ROAD_LABEL_LAYER_IDS,
  ROAD_BASE_COLORS,
  ROAD_BASE_CASING_COLOR,
  ROAD_SELECTED_COLOR,
  ROAD_SELECTED_CASING_COLOR,
  ROAD_LABEL_TEXT_FIELD,
} from "./roadConstants";

interface RoadLodItem {
  id?: string;
  source_layer?: string;
  min_zoom?: number;
  max_zoom?: number;
}

export function installRoadLayers(map: Map, metadata: RoadEvidenceMetadata | null, martinBaseUrl?: string): void {
  const baseUrl = (martinBaseUrl && martinBaseUrl.trim().length > 0) ? martinBaseUrl : "/tiles/vector";
  const lodsList = (Array.isArray(metadata?.lods) ? metadata.lods : []) as RoadLodItem[];
  const majorLod = lodsList.find((l) => l.id === "major" || l.id?.includes("major")) ?? {
    source_layer: "roads-major-v1",
    min_zoom: 4,
    max_zoom: 7,
  };
  const regionalLod = lodsList.find((l) => l.id === "regional" || l.id?.includes("regional")) ?? {
    source_layer: "roads-regional-v1",
    min_zoom: 8,
    max_zoom: 12,
  };
  const detailLod = lodsList.find((l) => l.id === "detail" || l.id?.includes("detail")) ?? {
    source_layer: "roads-detail-v1",
    min_zoom: 13,
    max_zoom: 22,
  };

  const lodConfigs = [
    {
      sourceId: ROAD_MAJOR_SOURCE_ID,
      casingId: ROAD_MAJOR_CASING_ID,
      lineId: ROAD_MAJOR_LAYER_ID,
      labelId: ROAD_MAJOR_LABEL_ID,
      sourceLayer: majorLod.source_layer ?? "roads-major-v1",
      minZoom: majorLod.min_zoom ?? 4,
      maxZoom: majorLod.max_zoom ?? 7,
      isDetail: false,
    },
    {
      sourceId: ROAD_REGIONAL_SOURCE_ID,
      casingId: ROAD_REGIONAL_CASING_ID,
      lineId: ROAD_REGIONAL_LAYER_ID,
      labelId: ROAD_REGIONAL_LABEL_ID,
      sourceLayer: regionalLod.source_layer ?? "roads-regional-v1",
      minZoom: regionalLod.min_zoom ?? 8,
      maxZoom: regionalLod.max_zoom ?? 12,
      isDetail: false,
    },
    {
      sourceId: ROAD_DETAIL_SOURCE_ID,
      casingId: ROAD_DETAIL_CASING_ID,
      lineId: ROAD_DETAIL_LAYER_ID,
      labelId: ROAD_DETAIL_LABEL_ID,
      sourceLayer: detailLod.source_layer ?? "roads-detail-v1",
      minZoom: detailLod.min_zoom ?? 13,
      maxZoom: detailLod.max_zoom ?? 22,
      isDetail: true,
    },
  ];

  for (const config of lodConfigs) {
    const { sourceId, casingId, lineId, labelId, sourceLayer, minZoom, maxZoom, isDetail } = config;
    const tileUrl = `${baseUrl}/${sourceLayer}/{z}/{x}/{y}`;

    if (!map.getSource(sourceId)) {
      map.addSource(sourceId, {
        type: "vector",
        tiles: [tileUrl],
        minzoom: minZoom,
        maxzoom: maxZoom,
      });
    }

    const layerMaxZoom = isDetail ? 24 : maxZoom + 1;

    // 1. Casing layer
    if (!map.getLayer(casingId)) {
      map.addLayer(
        {
          id: casingId,
          type: "line",
          source: sourceId,
          "source-layer": sourceLayer,
          minzoom: minZoom,
          maxzoom: layerMaxZoom,
          layout: {
            visibility: "visible",
            "line-cap": "round",
            "line-join": "round",
          },
          paint: {
            "line-color": ROAD_BASE_CASING_COLOR,
            "line-width": [
              "interpolate",
              ["linear"],
              ["zoom"],
              minZoom,
              1.2,
              Math.min(19, minZoom + 5),
              3.5,
              19,
              6.5,
            ],
            "line-opacity": 0.85,
          },
        },
        "anchor-admin",
      );
    }

    // 2. Line layer
    if (!map.getLayer(lineId)) {
      map.addLayer(
        {
          id: lineId,
          type: "line",
          source: sourceId,
          "source-layer": sourceLayer,
          minzoom: minZoom,
          maxzoom: layerMaxZoom,
          layout: {
            visibility: "visible",
            "line-cap": "round",
            "line-join": "round",
          },
          paint: {
            "line-color": ROAD_BASE_COLORS,
            "line-width": [
              "interpolate",
              ["linear"],
              ["zoom"],
              minZoom,
              0.8,
              Math.min(19, minZoom + 5),
              2.2,
              19,
              4.5,
            ],
            "line-opacity": 0.95,
          },
        },
        "anchor-admin",
      );
    }

    // 3. Label layer
    if (!map.getLayer(labelId)) {
      map.addLayer(
        {
          id: labelId,
          type: "symbol",
          source: sourceId,
          "source-layer": sourceLayer,
          minzoom: Math.max(minZoom, isDetail ? 13 : minZoom),
          maxzoom: layerMaxZoom,
          layout: {
            visibility: "visible",
            "symbol-placement": "line",
            "text-field": ROAD_LABEL_TEXT_FIELD,
            "text-size": [
              "interpolate",
              ["linear"],
              ["zoom"],
              minZoom,
              9,
              Math.min(19, minZoom + 5),
              12,
            ],
            "text-font": ["Noto Sans Regular"],
            "text-max-angle": 30,
            "text-keep-upright": true,
            "text-padding": 6,
            "text-allow-overlap": false,
            "text-ignore-placement": false,
            "text-rotation-alignment": "map",
            "symbol-spacing": 250,
          },
          paint: {
            "text-color": "#9a3412",
            "text-halo-color": "#fff7ed",
            "text-halo-width": 1.2,
            "text-opacity": 0.85,
          },
        },
        "anchor-admin",
      );
    }
  }

  // 4. Dedicated Route Selection Layers (from roads-selection-v1 source)
  const selectionTileUrl = `${baseUrl}/road_route_selection_v2/{z}/{x}/{y}?route_key=__none__&revision=${encodeURIComponent(metadata?.dataset_revision ?? "unknown")}`;
  if (!map.getSource(ROAD_SELECTION_SOURCE_ID)) {
    map.addSource(ROAD_SELECTION_SOURCE_ID, {
      type: "vector",
      tiles: [selectionTileUrl],
      minzoom: 4,
      maxzoom: 22,
    });
  }

  if (!map.getLayer(ROAD_SELECTION_CASING_ID)) {
    map.addLayer(
      {
        id: ROAD_SELECTION_CASING_ID,
        type: "line",
        source: ROAD_SELECTION_SOURCE_ID,
        "source-layer": "road_route_selection_v2",
        minzoom: 4,
        maxzoom: 24,
        layout: {
          visibility: "none",
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": ROAD_SELECTED_CASING_COLOR,
          "line-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            4,
            3.0,
            10,
            5.0,
            19,
            8.5,
          ],
          "line-opacity": 0.95,
        },
      },
      "anchor-admin",
    );
  }

  if (!map.getLayer(ROAD_SELECTION_LINE_ID)) {
    map.addLayer(
      {
        id: ROAD_SELECTION_LINE_ID,
        type: "line",
        source: ROAD_SELECTION_SOURCE_ID,
        "source-layer": "road_route_selection_v2",
        minzoom: 4,
        maxzoom: 24,
        layout: {
          visibility: "none",
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": ROAD_SELECTED_COLOR,
          "line-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            4,
            1.8,
            10,
            3.2,
            19,
            6.0,
          ],
          "line-opacity": 1.0,
        },
      },
      "anchor-admin",
    );
  }
}

/** Toggle visibility without altering canonical text expressions */
export function setRoadVisibility(map: Map, visible: boolean): void {
  for (const layerId of [...ROAD_CASING_LAYER_IDS, ...ROAD_LINE_LAYER_IDS, ...ROAD_LABEL_LAYER_IDS]) {
    if (map.getLayer(layerId)) {
      map.setLayoutProperty(layerId, "visibility", visible ? "visible" : "none");
    }
  }
}

export function renderedRoadLineLayers(map: Map): string[] {
  return ROAD_LINE_LAYER_IDS.filter((layerId) => Boolean(map.getLayer(layerId)));
}
