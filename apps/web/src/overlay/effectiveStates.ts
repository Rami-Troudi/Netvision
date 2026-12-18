import type { AdminLevel } from "../types/admin";
import type {
  BuildingEvidenceMetadata,
  EvidenceMetadataState,
  InfrastructureTileMetadata,
  LoadState,
  OverlayState,
  PopulationDotMetadata,
  RasterEvidenceSummary,
  RoadEvidenceMetadata,
} from "../types/overlay";
import { STAGE4_OVERLAYS } from "./registry";

export interface EffectiveOverlayInputs {
  overlayStates: Record<string, OverlayState>;
  adminStates: Record<AdminLevel, LoadState>;
  rasterEvidenceState: EvidenceMetadataState;
  rasterEvidenceList: RasterEvidenceSummary[];
  infrastructure: InfrastructureTileMetadata | null;
  buildings: BuildingEvidenceMetadata | null;
  roads: RoadEvidenceMetadata | null;
  populationDots: PopulationDotMetadata | null;
}

/**
 * Combine user overlay settings with live source states and server publication
 * status. Unpublished products are never reported visible, and unknown
 * availability stays "pending" rather than being inferred.
 */
export function deriveEffectiveOverlayStates({
  overlayStates,
  adminStates,
  rasterEvidenceState,
  rasterEvidenceList,
  infrastructure,
  buildings,
  roads,
  populationDots,
}: EffectiveOverlayInputs): Record<string, OverlayState> {
  const states: Record<string, OverlayState> = {
    ...overlayStates,
    "admin-governorates": {
      ...(overlayStates["admin-governorates"] ?? { visible: true, opacity: 1, loadState: "pending" }),
      loadState: adminStates.governorate,
    },
    "admin-delegations": {
      ...(overlayStates["admin-delegations"] ?? { visible: false, opacity: 1, loadState: "pending" }),
      loadState: adminStates.delegation,
    },
    "admin-imadas": {
      ...(overlayStates["admin-imadas"] ?? { visible: false, opacity: 1, loadState: "pending" }),
      loadState: adminStates.imada,
    },
  };

  // Phase 2 real scientific rasters lifecycle derivation
  for (const overlay of STAGE4_OVERLAYS) {
    if (overlay.renderer === "maplibre-raster" && (overlay.id.startsWith("ghsl-") || overlay.id.startsWith("esa-") || overlay.id.startsWith("copernicus-"))) {
      const cur = overlayStates[overlay.id] ?? {
        visible: overlay.defaultVisible,
        opacity: overlay.defaultOpacity,
        loadState: "idle",
      };

      if (rasterEvidenceState === "pending") {
        states[overlay.id] = { ...cur, loadState: "pending" };
      } else if (rasterEvidenceState === "failed") {
        states[overlay.id] = { ...cur, loadState: "failed" };
      } else {
        const serverMeta = rasterEvidenceList.find((r) => r.overlay_id === overlay.id);
        if (!serverMeta || serverMeta.status !== "available") {
          states[overlay.id] = { ...cur, loadState: "unavailable" };
        } else {
          // Available raster: preserve actual runtime overlayStates[overlay.id].loadState ("idle" | "loading" | "ready" | "failed")
          states[overlay.id] = { ...cur, loadState: cur.loadState ?? "idle" };
        }
      }
    }
  }
  const siteCurrent = overlayStates["operational-sites"] ?? { visible: false, opacity: 0.95, loadState: "idle" as LoadState };
  const populationCurrent = overlayStates["ghsl-pop-dots-2025"] ?? { visible: false, opacity: 0.82, loadState: "idle" as LoadState };
  states["ghsl-pop-dots-2025"] = populationDots?.status === "available"
    ? populationCurrent
    : { ...populationCurrent, visible: false, loadState: populationDots ? "unavailable" : "pending" };
  states["operational-sites"] = infrastructure?.status === "available"
    ? siteCurrent
    : { ...siteCurrent, visible: false, loadState: infrastructure ? "unavailable" : "pending" };
  const buildingCurrent = overlayStates["overture-buildings"] ?? { visible: false, opacity: 0.72, loadState: "idle" as LoadState };
  states["overture-buildings"] = buildings?.status === "available"
    ? buildingCurrent
    : { ...buildingCurrent, visible: false, loadState: buildings ? "unavailable" : "pending" };
  const roadCurrent = overlayStates.roads ?? { visible: false, opacity: 0.86, loadState: "idle" as LoadState };
  states.roads = roads?.status === "available"
    ? roadCurrent
    : { ...roadCurrent, visible: false, loadState: roads ? "unavailable" : "pending" };

  return states;
}
