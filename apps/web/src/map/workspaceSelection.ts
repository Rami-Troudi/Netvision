import type { Map } from "maplibre-gl";
import type { WorkspaceGeometry } from "../components/SpatialToolRail";
import type { MapSelectionResult, SelectionGeometry } from "../components/SelectionResultsDrawer";
import { canonicalRoadName, renderedRoadLineLayers } from "./roads";
import { geometryBounds, type Position } from "./tunisiaGeometry";

/**
 * Rendered buildings, roads and territories inside a committed selection
 * geometry's screen bounding box, de-duplicated by type and source id.
 */
export function collectSelectionResults(map: Map, geometry: WorkspaceGeometry): globalThis.Map<string, MapSelectionResult> {
  const coordinates = geometry.type === "Point" ? [geometry.coordinates as Position]
    : geometry.type === "LineString" ? geometry.coordinates as Position[]
      : (geometry.coordinates as Position[][])[0];
  const pixels = coordinates.map((coordinate) => map.project(coordinate));
  const west = Math.min(...pixels.map((point) => point.x));
  const east = Math.max(...pixels.map((point) => point.x));
  const north = Math.min(...pixels.map((point) => point.y));
  const south = Math.max(...pixels.map((point) => point.y));
  const candidateLayers = [
    "overture-buildings-fill", ...renderedRoadLineLayers(map),
    "governorate-fill", "delegation-fill", "imada-fill",
  ].filter((layerId) => map.getLayer(layerId));
  const features = candidateLayers.length ? map.queryRenderedFeatures([[west, north], [east, south]], { layers: candidateLayers }) : [];
  const unique = new globalThis.Map<string, MapSelectionResult>();
  for (const feature of features) {
    const properties = feature.properties ?? {};
    const id = String(properties.source_feature_id ?? properties.code ?? feature.id ?? `${feature.layer.id}:${unique.size}`);
    const type = feature.layer.id.includes("road") ? "Route" : feature.layer.id.includes("building") ? "Bâtiment approximatif" : "Territoire";
    const key = `${type}:${id}`;
    const pointCoordinates = feature.geometry.type === "Point" ? feature.geometry.coordinates : null;
    if (!unique.has(key)) unique.set(key, {
      id, type,
      name: type === "Route" ? canonicalRoadName(properties) : String(properties.name_fr ?? type),
      source: String(properties.source_dataset ?? (type === "Territoire" ? "Découpage provisoire 2022" : "Overture Maps")),
      properties,
      geometry: feature.geometry as unknown as SelectionGeometry,
      bbox: geometryBounds(feature.geometry),
      longitude: pointCoordinates?.[0],
      latitude: pointCoordinates?.[1],
    });
  }
  return unique;
}
