import type { ExpressionSpecification, Map } from "maplibre-gl";
import type { InsValuesData, OverlayState, RasterEvidenceSummary } from "../types/overlay";
import type { MapFilterDescriptor } from "../workspace/filters";
import { ROAD_CASING_LAYER_IDS, ROAD_LABEL_LAYER_IDS, ROAD_LINE_LAYER_IDS } from "./roads";
import { filteredCategoricalColormapJson, rasterSourceId } from "./rasterLayers";

export interface MapFilterContext {
  mapFilters: MapFilterDescriptor[];
  overlayStates: Record<string, OverlayState>;
  rasterEvidenceList: RasterEvidenceSummary[];
  rasterUrl: string;
  activeInsData: InsValuesData | null;
}

/** Apply the configured workspace filters (roads, categorical rasters, INS range) to MapLibre. */
export function applyMapFilters(map: Map, { mapFilters, overlayStates, rasterEvidenceList, rasterUrl, activeInsData }: MapFilterContext): void {
  const roadFilter = mapFilters.find((filter) => filter.id === "roads-class");
  const roadExpression = roadFilter?.enabled
    ? ["in", ["get", "road_class"], ["literal", roadFilter.configuredValue]] as unknown as ExpressionSpecification
    : null;
  for (const layerId of [...ROAD_LINE_LAYER_IDS, ...ROAD_CASING_LAYER_IDS, ...ROAD_LABEL_LAYER_IDS]) {
    if (map.getLayer(layerId)) map.setFilter(layerId, roadExpression);
  }
  const insFilter = mapFilters.find((filter) => filter.id === "ins-range");
  for (const filter of mapFilters.filter((candidate) => candidate.id === "worldcover-class" || candidate.id === "smod-class")) {
    const layerId = filter.layerId;
    if (!map.getLayer(layerId)) continue;
    map.setPaintProperty(layerId, "raster-opacity", overlayStates[layerId]?.opacity ?? 0.8);
    const metadata = rasterEvidenceList.find((item) => item.overlay_id === layerId);
    const colormap = metadata?.render_metadata?.colormap;
    if (!metadata?.artifact_id || !colormap || Array.isArray(colormap)) continue;
    const selectedValues = Array.isArray(filter.configuredValue)
      ? filter.configuredValue.map(String)
      : [];
    const colormapJson = filteredCategoricalColormapJson(colormap, selectedValues, filter.enabled);
    const source = map.getSource(rasterSourceId(layerId)) as { setTiles?: (tiles: string[]) => void } | undefined;
    source?.setTiles?.([
      `${rasterUrl}/cog/tiles/WebMercatorQuad/{z}/{x}/{y}.png?artifact=${metadata.artifact_id}&resampling=nearest&colormap=${encodeURIComponent(colormapJson)}`,
    ]);
  }
  const insLayer = activeInsData ? `ins-${activeInsData.source_admin_level}-fill` : null;
  if (activeInsData && insLayer && map.getLayer(insLayer)) {
    if (insFilter?.enabled) {
      const [minimum, maximum] = insFilter.configuredValue as [number, number];
      const codes = Object.entries(activeInsData.values).filter(([, value]) => value >= minimum && value <= maximum).flatMap(([code]) => code.startsWith("TN") ? [code, code.slice(2)] : [code, `TN${code}`]);
      map.setFilter(insLayer, ["in", ["get", "code"], ["literal", codes]] as unknown as ExpressionSpecification);
    } else map.setFilter(insLayer, null);
  }
}
