import type { RasterEvidenceSummary } from "../types/overlay";

export interface RasterPointResponse {
  coordinates: number[];
  values: Array<number | null>;
  band_names?: string[];
  band_descriptions?: string[] | null;
}

export interface RasterInspectionValue {
  overlayId: string;
  label: string;
  value: number | null;
  displayValue: string;
  nodata: boolean;
  source: string;
  revision: string;
  resolution: string;
}

const SMOD_CLASSES: Record<number, string> = {
  10: "Eau", 11: "Zone rurale très peu dense", 12: "Zone rurale peu dense", 13: "Zone rurale",
  21: "Zone suburbaine", 22: "Agglomération semi-dense", 23: "Agglomération dense", 30: "Centre urbain",
};
const WORLD_COVER_CLASSES: Record<number, string> = {
  10: "Couvert arboré", 20: "Arbustes", 30: "Prairie", 40: "Terres cultivées", 50: "Bâti",
  60: "Sol nu / végétation clairsemée", 70: "Neige et glace", 80: "Eau permanente", 90: "Zone humide herbacée",
  95: "Mangrove", 100: "Mousse et lichen",
};

function finiteValue(response: RasterPointResponse): number | null {
  const value = response.values?.[0];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function interpretRasterPoint(metadata: RasterEvidenceSummary, response: RasterPointResponse): RasterInspectionValue {
  const value = finiteValue(response);
  const configuredNodata = metadata.render_metadata.nodata;
  const nodata = value === null || (configuredNodata !== undefined && value === configuredNodata);
  let displayValue = "Pas de donnée";
  if (!nodata && value !== null) {
    if (metadata.overlay_id === "ghsl-pop-2025") displayValue = `${value.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} habitants / cellule source`;
    else if (metadata.overlay_id === "ghsl-builts-2025") displayValue = `${value.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} m² bâtis / cellule source`;
    else if (metadata.overlay_id === "ghsl-smod-2025") displayValue = SMOD_CLASSES[Math.round(value)] ?? `Classe ${Math.round(value)}`;
    else if (metadata.overlay_id === "esa-worldcover-2021") displayValue = WORLD_COVER_CLASSES[Math.round(value)] ?? `Classe ${Math.round(value)}`;
    else if (metadata.overlay_id === "copernicus-elevation") displayValue = `${value.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} m`;
    else displayValue = value.toLocaleString("fr-FR", { maximumFractionDigits: 2 });
  }
  return {
    overlayId: metadata.overlay_id,
    label: metadata.name,
    value,
    displayValue,
    nodata,
    source: metadata.dataset_id,
    revision: metadata.cache_identity ?? metadata.version_epoch,
    resolution: metadata.resolution,
  };
}

export function inspectableRaster(metadata: RasterEvidenceSummary): boolean {
  return metadata.status === "available" && metadata.overlay_id !== "copernicus-hillshade" && metadata.overlay_id !== "copernicus-terrain-rgb";
}
