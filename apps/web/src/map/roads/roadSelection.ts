import type {
  ExpressionSpecification,
  FilterSpecification,
  Map,
  VectorTileSource,
} from "maplibre-gl";
import {
  ROAD_LINE_LAYER_IDS,
  ROAD_CASING_LAYER_IDS,
  ROAD_LABEL_LAYER_IDS,
  ROAD_SELECTION_CASING_ID,
  ROAD_SELECTION_LINE_ID,
  ROAD_BASE_COLORS,
  ROAD_BASE_CASING_COLOR,
  ROAD_SELECTED_COLOR,
  ROAD_SELECTED_CASING_COLOR,
} from "./roadConstants";

export function roadSelectionExpression(
  base: string | number | ExpressionSpecification,
  selectedRouteKey: string | null,
  selectedRoadId: string | null,
  selectedValue: string | number,
  nonSelectedValue: string | number | ExpressionSpecification = base,
): string | number | ExpressionSpecification {
  if (!selectedRouteKey && !selectedRoadId) return base;
  if (selectedRouteKey) {
    return [
      "case",
      ["==", ["get", "route_key"], selectedRouteKey],
      selectedValue,
      nonSelectedValue,
    ] as unknown as ExpressionSpecification;
  }
  return [
    "case",
    ["==", ["coalesce", ["get", "id"], ["get", "source_feature_id"]], selectedRoadId],
    selectedValue,
    nonSelectedValue,
  ] as unknown as ExpressionSpecification;
}

export function applyRoadSelectionStyles(
  map: Map,
  selectedRouteKey: string | null,
  selectedRoadId: string | null,
  layerOpacity = 0.95,
  martinBaseUrl = "/tiles/vector",
  datasetRevision = "unknown",
): void {
  const hasRouteSelection = Boolean(selectedRouteKey);
  const hasIdSelection = Boolean(selectedRoadId);
  const hasSelection = hasRouteSelection || hasIdSelection;

  // 1. Update Dedicated Route Selection Layers
  if (map.getLayer(ROAD_SELECTION_CASING_ID) && map.getLayer(ROAD_SELECTION_LINE_ID)) {
    if (hasRouteSelection) {
      const filterExpr = [
        "==",
        ["get", "route_key"],
        selectedRouteKey,
      ] as unknown as FilterSpecification;
      const selectionSource = map.getSource("roads-selection-source") as VectorTileSource | undefined;
      selectionSource?.setTiles([
        `${martinBaseUrl}/road_route_selection_v2/{z}/{x}/{y}?route_key=${encodeURIComponent(selectedRouteKey ?? "")}&revision=${encodeURIComponent(datasetRevision)}`,
      ]);
      map.setFilter(ROAD_SELECTION_CASING_ID, filterExpr);
      map.setFilter(ROAD_SELECTION_LINE_ID, filterExpr);
      map.setLayoutProperty(ROAD_SELECTION_CASING_ID, "visibility", "visible");
      map.setLayoutProperty(ROAD_SELECTION_LINE_ID, "visibility", "visible");
    } else {
      map.setLayoutProperty(ROAD_SELECTION_CASING_ID, "visibility", "none");
      map.setLayoutProperty(ROAD_SELECTION_LINE_ID, "visibility", "none");
    }
  }

  // 2. Base road lines & casings opacity
  const baseLineOpacity = layerOpacity;
  const dimLineOpacity = layerOpacity * 0.15;
  const baseCasingOpacity = layerOpacity * 0.85;
  const dimCasingOpacity = layerOpacity * 0.05;
  const baseLabelOpacity = layerOpacity * 0.85;
  const dimLabelOpacity = layerOpacity * 0.2;

  for (const layerId of ROAD_LINE_LAYER_IDS) {
    if (!map.getLayer(layerId)) continue;
    map.setPaintProperty(
      layerId,
      "line-color",
      roadSelectionExpression(ROAD_BASE_COLORS, selectedRouteKey, selectedRoadId, ROAD_SELECTED_COLOR),
    );
    map.setPaintProperty(
      layerId,
      "line-opacity",
      hasSelection
        ? roadSelectionExpression(baseLineOpacity, selectedRouteKey, selectedRoadId, baseLineOpacity, dimLineOpacity)
        : baseLineOpacity,
    );
  }

  for (const layerId of ROAD_CASING_LAYER_IDS) {
    if (!map.getLayer(layerId)) continue;
    map.setPaintProperty(
      layerId,
      "line-color",
      roadSelectionExpression(ROAD_BASE_CASING_COLOR, selectedRouteKey, selectedRoadId, ROAD_SELECTED_CASING_COLOR),
    );
    map.setPaintProperty(
      layerId,
      "line-opacity",
      hasSelection
        ? roadSelectionExpression(baseCasingOpacity, selectedRouteKey, selectedRoadId, baseCasingOpacity, dimCasingOpacity)
        : baseCasingOpacity,
    );
  }

  for (const layerId of ROAD_LABEL_LAYER_IDS) {
    if (!map.getLayer(layerId)) continue;
    map.setPaintProperty(
      layerId,
      "text-color",
      roadSelectionExpression("#9a3412", selectedRouteKey, selectedRoadId, "#ea580c"),
    );
    map.setPaintProperty(
      layerId,
      "text-opacity",
      hasSelection
        ? roadSelectionExpression(baseLabelOpacity, selectedRouteKey, selectedRoadId, baseLabelOpacity, dimLabelOpacity)
        : baseLabelOpacity,
    );
  }
}
