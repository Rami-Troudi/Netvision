import type { ExpressionSpecification, Map } from "maplibre-gl";
import type { AdminDetail, AdminLevel } from "../types/admin";
import { adminProbeTiles, levelLabel } from "../types/admin";
import type { InsValuesData, InspectedFeature, LoadState, OverlayState } from "../types/overlay";
import { adminLevelFr, formatInsValue, insLabelFr } from "../i18n";
import { ADMIN_SELECTION_OVERLAYS, resolveActiveAdminSelectionLevel, selectionLevelAtZoom } from "../territorialSelection";

// Administrative MapLibre layers, source probes and inspection builders.

export const activeAdminLevelAtZoom = selectionLevelAtZoom;

/** Compatibility helper for callers that only have persisted overlay state. */
export function activeAdminLevelFromVisibility(states: Record<string, OverlayState>, zoom: number): AdminLevel | null {
  const resolved = Object.fromEntries(ADMIN_SELECTION_OVERLAYS.map((candidate) => [candidate.id, {
    overlay: states[candidate.id] ?? { visible: false, opacity: 1, loadState: "idle" as LoadState },
    adminLoadState: states[candidate.id]?.loadState ?? "idle",
    layerVisible: true,
  }]));
  return resolveActiveAdminSelectionLevel(resolved, zoom);
}

export function addNormalAdminLevel(
  map: Map,
  martinUrl: string,
  level: AdminLevel,
  minzoom: number,
  maxzoom: number,
  color: string,
  width: number | ExpressionSpecification,
  opacity: number,
  beforeId: string,
  visible: boolean,
  sourceMaxzoom: number = 14,
  dasharray?: number[],
) {
  const source = `stage2-${level}`;
  const sourceLayer = `stage2-${level === "governorate" ? "governorates" : level === "delegation" ? "delegations" : "imadas"}`;

  map.addSource(source, {
    type: "vector",
    tiles: [`${martinUrl}/${sourceLayer}/{z}/{x}/{y}`],
    promoteId: "code",
    minzoom: level === "imada" || level === "delegation" ? 5 : minzoom,
    maxzoom: sourceMaxzoom,
  });


  map.addLayer(
    {
      id: `${level}-fill`,
      type: "fill",
      source,
      "source-layer": sourceLayer,
      minzoom,
      maxzoom,
      layout: { visibility: visible ? "visible" : "none" },
      paint: {
        "fill-color": color,
        "fill-opacity": level === "governorate" ? 0.06 : level === "delegation" ? 0.05 : 0.04,
      },
    },
    beforeId,
  );

  map.addLayer(
    {
      id: `${level}-line`,
      type: "line",
      source,
      "source-layer": sourceLayer,
      minzoom,
      maxzoom,
      layout: { visibility: visible ? "visible" : "none" },
      paint: {
        "line-color": color,
        "line-width": width,
        "line-opacity": opacity,
        ...(dasharray ? { "line-dasharray": dasharray } : {}),
      },
    },
    beforeId,
  );

}

export function addAdminLabelLevel(map: Map, apiUrl: string, level: AdminLevel, minzoom: number, maxzoom: number, beforeId: string) {
  const source = `stage2-${level}-labels`;
  map.addSource(source, { type: "geojson", data: `${apiUrl}/v1/evidence/admin-labels?level=${level}` });
  map.addLayer({
    id: `${level}-label`,
    type: "symbol",
    source,
    minzoom,
    maxzoom,
    layout: {
      visibility: "none",
      "text-field": ["get", "name_fr"],
      "text-size": ["interpolate", ["linear"], ["zoom"], minzoom, 10, maxzoom, 13],
      "text-font": ["Noto Sans Regular"],
      "text-max-width": 9,
      "symbol-placement": "point",
    },
    paint: {
      "text-color": "#263238",
      "text-halo-color": "#ffffff",
      "text-halo-width": 1.5,
      "text-halo-blur": 0.4,
    },
  }, beforeId);
}

export function addInsThematicAdminLevel(
  map: Map,
  level: AdminLevel,
  minzoom: number,
  maxzoom: number,
  beforeId: string,
) {
  const source = `stage2-${level}`;
  const sourceLayer = `stage2-${level === "governorate" ? "governorates" : level === "delegation" ? "delegations" : "imadas"}`;

  map.addLayer(
    {
      id: `ins-${level}-fill`,
      type: "fill",
      source,
      "source-layer": sourceLayer,
      minzoom,
      maxzoom,
      layout: { visibility: "none" },
      paint: {
        "fill-color": "transparent",
        "fill-opacity": 0.8,
        "fill-outline-color": "rgba(30, 64, 175, 0.5)",
      },
    },
    beforeId,
  );
}

export function addSelectionAdminLevel(map: Map, level: AdminLevel) {

  const source = `stage2-${level}`;
  const sourceLayer = `stage2-${level === "governorate" ? "governorates" : level === "delegation" ? "delegations" : "imadas"}`;

  map.addLayer({
    id: `${level}-selected`,
    type: "line",
    source,
    "source-layer": sourceLayer,
    paint: {
      "line-color": "#9a3412",
      "line-width": 4,
    },
    filter: ["==", ["get", "code"], ""],
  });
}

export function deriveAdminState(states: Record<AdminLevel, LoadState>): LoadState {
  const values = Object.values(states);
  if (values.includes("failed")) return "failed";
  if (values.includes("unavailable")) return "unavailable";
  if (values.every((state) => state === "ready")) return "ready";
  return "pending";
}

export function buildAdminInspection(detail: AdminDetail, insData: InsValuesData | null): InspectedFeature {
  const compatibleEvidence = insData?.source_admin_level === detail.admin_level ? insData : null;
  const statistic = compatibleEvidence?.values[detail.code];
  const hasStatistic = compatibleEvidence !== null && statistic !== undefined;
  const properties: InspectedFeature["properties"] = {
    "Code administratif": detail.code,
    "Niveau": adminLevelFr(detail.admin_level),
    "Nom français": detail.name_fr,
    "Nom arabe": detail.name_ar ?? "—",
    "Unité parente": detail.parent?.name_fr ?? "Aucune (niveau national)",
    "Sous-unités directes": `${detail.children.length}`,
    "État de la géométrie": detail.geometry_status,
    "Source géométrique": "Jeu de données 2022 fourni",
    "Autorité géométrique": "Dérivée provisoire",
  };

  if (hasStatistic) {
    properties[insLabelFr(compatibleEvidence.indicator.id, compatibleEvidence.indicator.label)] = formatInsValue(statistic, compatibleEvidence.unit);
    properties["Source statistique"] = "INS RGPH 2024";
    properties["Autorité statistique"] = "Officielle — Tunisie";
    properties["Année de référence"] = compatibleEvidence.reference_year;
    properties["Granularité statistique"] = adminLevelFr(compatibleEvidence.source_admin_level);
  } else if (insData) {
    properties["Donnée active"] = `Non disponible au niveau ${adminLevelFr(detail.admin_level)}`;
    properties["Granularité disponible"] = adminLevelFr(insData.source_admin_level);
  }

  return {
    id: detail.code,
    title: detail.name_fr,
    featureType: levelLabel(detail.admin_level),
    dataset: hasStatistic ? `${insLabelFr(compatibleEvidence.indicator.id, compatibleEvidence.indicator.label)} (INS RGPH 2024)` : "Limites administratives provisoires",
    source: hasStatistic ? "INS RGPH 2024" : "Jeu de données 2022 fourni",
    versionDate: hasStatistic ? `${compatibleEvidence.reference_year}` : "2022",
    authority: hasStatistic ? "official_tunisia" : "provisional_derived",
    geometryStatus: detail.geometry_status,
    parentCode: detail.parent?.code ?? null,
    children: detail.children.map((child) => ({
      code: child.code,
      name: child.name_fr,
      level: levelLabel(child.admin_level),
    })),
    properties,
  };
}

export async function probeAdminSource(martinUrl: string, level: AdminLevel): Promise<LoadState> {
  try {
    const response = await fetch(`${martinUrl}/${adminProbeTiles[level]}`);
    if (!response.ok) return "failed";
    // An empty tile means that no boundaries were loaded, not that the service is broken.
    return (await response.arrayBuffer()).byteLength > 20 ? "ready" : "unavailable";
  } catch {
    return "failed";
  }
}
