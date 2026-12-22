import type { Map } from "maplibre-gl";
import type { NetworkSiteFeature } from "../types/network";

export interface MapExportMetadata {
  title: string;
  activeLayers: string[];
  filters: string[];
  provenance: string;
  /** True when confidential Orange data is visible in the captured canvas. */
  confidential?: boolean;
}

export const CONFIDENTIAL_EXPORT_LABEL = "ORANGE — CONFIDENTIEL · diffusion interne uniquement";

/** Fixed texts of the image; the French ones are the default. */
export interface MapExportLabels {
  product: string;
  locale: string;
  layers: string;
  noLayer: string;
  filters: string;
  noFilter: string;
  confidential: string;
  watermark: string;
}

const FRENCH_EXPORT_LABELS: MapExportLabels = {
  product: "Smart CapEx Tunisie",
  locale: "fr-TN",
  layers: "Couches",
  noLayer: "Plan",
  filters: "Filtres",
  noFilter: "Aucun",
  confidential: CONFIDENTIAL_EXPORT_LABEL,
  watermark: "ORANGE — CONFIDENTIEL",
};

export const ENGLISH_EXPORT_LABELS: MapExportLabels = {
  product: "NetVision",
  locale: "en-GB",
  layers: "Layers",
  noLayer: "Plan",
  filters: "Filters",
  noFilter: "None",
  confidential: "ORANGE CONFIDENTIAL, internal use only",
  watermark: "ORANGE CONFIDENTIAL",
};

/**
 * Mirrors the inspector rule: a site is treated as Orange inventory unless it is
 * explicitly flagged synthetic. Unknown provenance is handled as confidential.
 */
export function hasConfidentialOrangeSites(sites: readonly NetworkSiteFeature[] | undefined | null): boolean {
  return (sites ?? []).some((site) => site.properties.source_type === "ORANGE_INVENTORY" || site.properties.is_synthetic !== true);
}

export function exportFilename(confidential: boolean): string {
  return confidential ? "smart-capex-carte-CONFIDENTIEL-ORANGE.png" : "smart-capex-carte.png";
}

export async function captureMapPng(map: Map, metadata: MapExportMetadata, labels: MapExportLabels = FRENCH_EXPORT_LABELS): Promise<Blob> {
  await new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => reject(new Error("Le rendu d’export a expiré")), 3000);
    map.once("render", () => { window.clearTimeout(timeout); resolve(); });
    map.triggerRepaint();
  });
  const source = map.getCanvas();
  const scale = Math.min(2, window.devicePixelRatio || 1);
  const header = 88 * scale;
  const footer = 82 * scale;
  const output = document.createElement("canvas");
  output.width = source.width;
  output.height = source.height + header + footer;
  const context = output.getContext("2d");
  if (!context) throw new Error("Canvas d’export indisponible");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, output.width, output.height);
  context.drawImage(source, 0, header);
  context.fillStyle = "#f16e00";
  context.fillRect(0, 0, 8 * scale, header);
  context.fillStyle = "#0f172a";
  context.font = `700 ${22 * scale}px system-ui, sans-serif`;
  context.fillText(metadata.title, 26 * scale, 36 * scale);
  context.fillStyle = "#64748b";
  context.font = `${11 * scale}px system-ui, sans-serif`;
  context.fillText(`${labels.product} · ${new Date().toLocaleDateString(labels.locale)}`, 26 * scale, 60 * scale);
  if (metadata.confidential) {
    context.font = `700 ${12 * scale}px system-ui, sans-serif`;
    const label = labels.confidential;
    const paddingX = 12 * scale;
    const badgeWidth = context.measureText(label).width + paddingX * 2;
    const badgeHeight = 28 * scale;
    const badgeX = Math.max(26 * scale, output.width - badgeWidth - 18 * scale);
    const badgeY = 18 * scale;
    context.fillStyle = "#f16e00";
    context.fillRect(badgeX, badgeY, badgeWidth, badgeHeight);
    context.fillStyle = "#000000";
    context.fillText(label, badgeX + paddingX, badgeY + 19 * scale);
    // Repeat the mark over the map itself so a cropped image stays labelled.
    context.save();
    context.globalAlpha = 0.14;
    context.fillStyle = "#0f172a";
    context.font = `700 ${18 * scale}px system-ui, sans-serif`;
    const step = 260 * scale;
    context.translate(0, header);
    context.rotate(-Math.PI / 8);
    for (let y = -source.height; y < source.height * 2; y += step / 2) {
      for (let x = -source.width; x < source.width * 2; x += step * 1.6) {
        context.fillText(labels.watermark, x, y);
      }
    }
    context.restore();
  }
  const footerY = source.height + header;
  context.fillStyle = "#ffffff";
  context.fillRect(0, footerY, output.width, footer);
  context.fillStyle = "#334155";
  context.font = `600 ${10 * scale}px system-ui, sans-serif`;
  context.fillText(`${labels.layers} : ${metadata.activeLayers.join(" · ") || labels.noLayer}`, 18 * scale, footerY + 24 * scale);
  context.font = `${9 * scale}px system-ui, sans-serif`;
  context.fillStyle = "#64748b";
  context.fillText(`${labels.filters} : ${metadata.filters.join(" · ") || labels.noFilter}`, 18 * scale, footerY + 43 * scale);
  context.fillText(
    metadata.confidential ? `${metadata.provenance} · ${labels.confidential}` : metadata.provenance,
    18 * scale,
    footerY + 62 * scale,
  );
  const blob = await new Promise<Blob | null>((resolve) => output.toBlob(resolve, "image/png"));
  if (!blob || blob.size < 1000) throw new Error("Le rendu PNG produit est vide");
  return blob;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
