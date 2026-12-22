import type { Map, MapGeoJSONFeature, MapMouseEvent } from "maplibre-gl";
import type { InspectedFeature } from "../types/overlay";
import { formatRoadTitle, renderedRoadLineLayers, roadRouteKey } from "./roads";
import { buildingInspection, roadInspection, technicalAreaInspection } from "./featureInspection";

export interface FeatureInteractionContext {
  diagnosticsEnabled: boolean;
  /** INS thematic and admin fill layers that also receive clicks. */
  insAndAdminLayers: string[];
  /** True while the navigate/inspect tool is active (drawing tools own clicks otherwise). */
  isInteractive: () => boolean;
  /** Record that a feature (not the territory fallback) consumed the click. */
  markFeatureInteraction: () => void;
  onInspect: (feature: InspectedFeature | null) => void;
  getRoadSelection: () => { routeKey: string | null; roadId: string | null };
  setRoadSelection: (routeKey: string | null, roadId: string | null) => void;
  setMessage: (message: string) => void;
}

/**
 * Click and hover handlers for inspectable MapLibre features: technical
 * fixtures (diagnostics), building footprints and governed road routes.
 */
export function registerFeatureInteractions(map: Map, ctx: FeatureInteractionContext): void {
  if (ctx.diagnosticsEnabled) map.on("click", ["technical-vector-fill"], (event: MapMouseEvent) => {
    if (!ctx.isInteractive()) return;
    const feature = (event as MapMouseEvent & { features?: MapGeoJSONFeature[] }).features?.[0];
    if (!feature) return;
    ctx.markFeatureInteraction();
    const props = feature.properties ?? {};
    ctx.onInspect(technicalAreaInspection(props));
  });

  if (map.getLayer("overture-buildings-fill")) map.on("click", ["overture-buildings-fill"], (event: MapMouseEvent) => {
    if (!ctx.isInteractive()) return;
    const feature = (event as MapMouseEvent & { features?: MapGeoJSONFeature[] }).features?.[0];
    if (!feature) return;
    const props = feature.properties ?? {};
    ctx.onInspect(buildingInspection(props, feature.id));
  });

  map.on("click", (event: MapMouseEvent) => {
    if (!ctx.isInteractive()) return;
    const roadLayers = renderedRoadLineLayers(map);
    const roadFeatures = map.queryRenderedFeatures(event.point, { layers: roadLayers });
    // Overture can expose coincident physical features at an interchange.
    // Prefer explicit governed route evidence over an unassigned coincident
    // feature so a precise click still selects the route the user can see.
    const feature = roadFeatures.find((candidate) => roadRouteKey(candidate.properties ?? {}) !== null)
      ?? roadFeatures[0];
    if (!feature) {
      const otherInteractiveLayers = [
        "overture-buildings-fill",
        "network-site-points",
        "network-site-clusters",
        "network-site-raw-points",
        ...ctx.insAndAdminLayers,
        ...(ctx.diagnosticsEnabled ? ["technical-vector-fill"] : []),
      ].filter((layerId) => map.getLayer(layerId));
      const clickedOtherFeature = otherInteractiveLayers.length > 0
        && map.queryRenderedFeatures(event.point, { layers: otherInteractiveLayers }).length > 0;
      if (!clickedOtherFeature) {
        const { routeKey, roadId } = ctx.getRoadSelection();
        ctx.setRoadSelection(null, null);
        ctx.onInspect(null);
        if (routeKey || roadId) ctx.setMessage("Sélection routière réinitialisée");
      }
      return;
    }
    const props = feature.properties ?? {};
    const roadId = String(props.id ?? props.source_feature_id ?? feature.id ?? "road");
    const rKey = roadRouteKey(props);
    const roadTitle = formatRoadTitle(props);

    let nextRouteKey: string | null = null;
    let nextRoadId: string | null = null;

    if (rKey) {
      nextRouteKey = ctx.getRoadSelection().routeKey === rKey ? null : rKey;
    } else {
      nextRoadId = ctx.getRoadSelection().roadId === roadId ? null : roadId;
    }

    ctx.setRoadSelection(nextRouteKey, nextRoadId);

    const hasSelection = Boolean(nextRouteKey || nextRoadId);
    ctx.setMessage(hasSelection ? `Route sélectionnée : ${roadTitle}` : "Sélection routière réinitialisée");

    if (!hasSelection) {
      ctx.onInspect(null);
      return;
    }

    ctx.onInspect(roadInspection(props, roadId, roadTitle));
  });

  const clickableLayers = ctx.diagnosticsEnabled ? [...ctx.insAndAdminLayers, "technical-vector-fill"] : [...ctx.insAndAdminLayers];
  if (map.getLayer("overture-buildings-fill")) clickableLayers.push("overture-buildings-fill");
  clickableLayers.push(...renderedRoadLineLayers(map));
  map.on("mouseenter", clickableLayers, () => {
    if (ctx.isInteractive()) {
      map.getCanvas().style.cursor = "pointer";
    }
  });

  map.on("mouseleave", clickableLayers, () => {
    if (ctx.isInteractive()) {
      map.getCanvas().style.cursor = "";
    }
  });
}
