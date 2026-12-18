import type { Map } from "maplibre-gl";

export interface MapExportMetadata {
  title: string;
  activeLayers: string[];
  filters: string[];
  provenance: string;
}

export async function captureMapPng(map: Map, metadata: MapExportMetadata): Promise<Blob> {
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
  context.fillText(`Smart CapEx Tunisie · ${new Date().toLocaleDateString("fr-TN")}`, 26 * scale, 60 * scale);
  const footerY = source.height + header;
  context.fillStyle = "#ffffff";
  context.fillRect(0, footerY, output.width, footer);
  context.fillStyle = "#334155";
  context.font = `600 ${10 * scale}px system-ui, sans-serif`;
  context.fillText(`Couches : ${metadata.activeLayers.join(" · ") || "Plan"}`, 18 * scale, footerY + 24 * scale);
  context.font = `${9 * scale}px system-ui, sans-serif`;
  context.fillStyle = "#64748b";
  context.fillText(`Filtres : ${metadata.filters.join(" · ") || "Aucun"}`, 18 * scale, footerY + 43 * scale);
  context.fillText(metadata.provenance, 18 * scale, footerY + 62 * scale);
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
