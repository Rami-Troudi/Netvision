import type {
  BuildingEvidenceMetadata,
  InfrastructureTileMetadata,
  InsIndicator,
  PopulationDotMetadata,
  RasterEvidenceSummary,
  RoadEvidenceMetadata,
} from "../types/overlay";

/** Server-side publication state that decides which overlays can be offered. */
export interface OverlayAvailabilityInput {
  rasterEvidenceState: "pending" | "ready" | "failed";
  rasterEvidenceList: RasterEvidenceSummary[];
  insMetadataState: "pending" | "ready" | "failed";
  insIndicators: InsIndicator[];
  infrastructure?: InfrastructureTileMetadata | null;
  buildings?: BuildingEvidenceMetadata | null;
  roads?: RoadEvidenceMetadata | null;
  populationDots?: PopulationDotMetadata | null;
}

const RASTER_OVERLAY_IDS = new Set([
  "ghsl-pop-2025",
  "ghsl-builts-2025",
  "ghsl-smod-2025",
  "esa-worldcover-2021",
  "copernicus-elevation",
  "copernicus-hillshade",
]);

/**
 * True when an overlay's data is not published on this server. Such overlays
 * are hidden from the interface rather than shown as disabled rows.
 */
export function isOverlayUnavailable(overlayId: string, input: OverlayAvailabilityInput): boolean {
  if (RASTER_OVERLAY_IDS.has(overlayId)) {
    const meta = input.rasterEvidenceList.find((raster) => raster.overlay_id === overlayId);
    return input.rasterEvidenceState !== "ready" || meta?.status !== "available";
  }
  switch (overlayId) {
    case "ins-rgph2024":
      return input.insMetadataState === "failed" || input.insIndicators.length === 0;
    case "operational-sites":
      return input.infrastructure?.status !== "available";
    case "overture-buildings":
      return input.buildings?.status !== "available";
    case "ghsl-pop-dots-2025":
      return input.populationDots?.status !== "available";
    case "roads":
      return input.roads?.status !== "available";
    default:
      return false;
  }
}
