// Raster source naming, TiTiler colormap encoding and stack configuration.

export function rasterSourceId(overlayId: string): string {
  return `${overlayId}--source`;
}

export function rasterOverlayId(sourceId: string): string | null {
  const marker = "--source";
  return sourceId.endsWith(marker) ? sourceId.slice(0, -marker.length) : null;
}

function toRgba(color: string | number[]): number[] | null {
  if (Array.isArray(color)) {
    return color.length === 3 ? [...color, 255] : color;
  }
  if (color.startsWith("#") && color.length === 7) {
    const hex = color.slice(1);
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
      255,
    ];
  }
  return null;
}

export function toTitilerColormapJson(
  cmap:
    | Record<string, string | number[]>
    | Array<[[number, number], string | number[]]>
    | undefined,
): string {
  if (!cmap) return "{}";

  if (Array.isArray(cmap)) {
    return JSON.stringify(
      cmap.flatMap(([interval, color]) => {
        const rgba = toRgba(color);
        return rgba ? [[interval, rgba]] : [];
      }),
    );
  }

  const formatted: Record<string, number[]> = {};
  for (const [k, v] of Object.entries(cmap)) {
    const rgba = toRgba(v);
    if (rgba) formatted[k] = rgba;
  }
  return JSON.stringify(formatted);
}

export function filteredCategoricalColormapJson(
  cmap: Record<string, string | number[]>,
  selectedValues: string[],
  enabled: boolean,
): string {
  const selected = new Set(selectedValues);
  const formatted: Record<string, number[]> = {};
  for (const [value, color] of Object.entries(cmap)) {
    const rgba = toRgba(color);
    if (!rgba) continue;
    formatted[value] = enabled && !selected.has(value)
      ? [rgba[0], rgba[1], rgba[2], 0]
      : rgba;
  }
  return JSON.stringify(formatted);
}

// Raster presentation/stack configuration (stack order and zoom bounds only)
export const RASTER_STACK_CONFIG: Record<
  string,
  { staticArtifact?: string; minzoom: number; maxzoom: number; defaultOpacity: number; beforeId: string }
> = {
  "ghsl-pop-2025": { minzoom: 0, maxzoom: 14, defaultOpacity: 0.7, beforeId: "anchor-mask" },
  "ghsl-builts-2025": { minzoom: 4, maxzoom: 16, defaultOpacity: 0.75, beforeId: "anchor-mask" },
  "ghsl-smod-2025": { minzoom: 0, maxzoom: 12, defaultOpacity: 0.75, beforeId: "anchor-mask" },
  "esa-worldcover-2021": { minzoom: 6, maxzoom: 18, defaultOpacity: 0.8, beforeId: "anchor-mask" },
  "copernicus-elevation": { minzoom: 5, maxzoom: 16, defaultOpacity: 0.65, beforeId: "anchor-mask" },
  "copernicus-hillshade": { minzoom: 5, maxzoom: 16, defaultOpacity: 0.5, beforeId: "anchor-mask" },
  "technical-raster-fixture": {
    staticArtifact: "stage1-quadrants-cog-v1",
    minzoom: 0,
    maxzoom: 18,
    defaultOpacity: 0.65,
    beforeId: "anchor-mask",
  },
};

export type RasterStackConfig = (typeof RASTER_STACK_CONFIG)[string];

interface RasterOverlayDefinition {
  name: string;
  legend?: { kind: string };
}

interface RasterServerMetadata {
  artifact_id?: string;
  prepared_zoom_range?: [number, number] | number[] | null;
  render_metadata?: {
    colormap?: Record<string, string | number[]> | Array<[[number, number], string | number[]]> | null;
    colormap_name?: string | null;
    rescale?: number[] | null;
    resampling?: string | null;
    nodata?: number | null;
  } | null;
}

export type RasterTileRequest =
  | { ok: true; artifactId: string | undefined; queryParams: string; preparedMaxZoom: number }
  | { ok: false; message: string };

/**
 * Resolve the TiTiler artifact and rendering query for a raster overlay from
 * its governed server metadata. Invalid metadata yields a user-facing message
 * and no request, so nothing is fetched for a misconfigured product.
 */
export function resolveRasterTileRequest(
  id: string,
  overlayDef: RasterOverlayDefinition,
  stackConfig: RasterStackConfig,
  serverMeta: RasterServerMetadata | undefined,
  governed: boolean,
): RasterTileRequest {
  if (!governed) return { ok: true, artifactId: stackConfig.staticArtifact, queryParams: "", preparedMaxZoom: stackConfig.maxzoom };
  if (!serverMeta || !serverMeta.artifact_id) {
    return { ok: false, message: `Identifiant d’artefact invalide pour ${overlayDef.name}` };
  }
  const preparedMaxZoom = serverMeta.prepared_zoom_range?.[1] ?? stackConfig.maxzoom;
  const rm = serverMeta.render_metadata;
  if (overlayDef.legend?.kind === "categorical") {
    if (!rm?.colormap || Array.isArray(rm.colormap) || Object.keys(rm.colormap).length === 0) {
      return { ok: false, message: `Palette catégorielle invalide pour ${overlayDef.name}` };
    }
    const cmapJson = toTitilerColormapJson(rm.colormap);
    return { ok: true, artifactId: serverMeta.artifact_id, queryParams: `&resampling=nearest&colormap=${encodeURIComponent(cmapJson)}`, preparedMaxZoom };
  }
  // Continuous
  const resampling = rm?.resampling ?? "bilinear";
  const nodataParam = rm?.nodata !== null && rm?.nodata !== undefined ? `&nodata=${rm.nodata}` : "";
  if (rm?.colormap && Array.isArray(rm.colormap) && rm.colormap.length > 0) {
    const cmapJson = toTitilerColormapJson(rm.colormap);
    return { ok: true, artifactId: serverMeta.artifact_id, queryParams: `&colormap=${encodeURIComponent(cmapJson)}&resampling=${resampling}${nodataParam}`, preparedMaxZoom };
  }
  if (!rm?.rescale || rm.rescale.length !== 2) {
    return { ok: false, message: `Plage de valeurs invalide pour ${overlayDef.name}` };
  }
  const [rMin, rMax] = rm.rescale;
  const cmName = rm.colormap_name ?? (id === "ghsl-builts-2025" ? "oranges" : "blues");
  return { ok: true, artifactId: serverMeta.artifact_id, queryParams: `&rescale=${rMin},${rMax}&colormap_name=${cmName}&resampling=${resampling}${nodataParam}`, preparedMaxZoom };
}

export interface RasterOverlayInstall {
  id: string;
  sourceId: string;
  tileUrl: string;
  stackConfig: RasterStackConfig;
  preparedMaxZoom: number;
  opacity: number;
}

/** Idempotently add a raster source/layer into its anchored stack position, or re-show it. */
export function addRasterOverlay(
  map: Pick<import("maplibre-gl").Map, "getSource" | "addSource" | "getLayer" | "addLayer" | "setLayoutProperty">,
  { id, sourceId, tileUrl, stackConfig, preparedMaxZoom, opacity }: RasterOverlayInstall,
): void {
  if (!map.getSource(sourceId)) {
    map.addSource(sourceId, {
      type: "raster",
      tiles: [tileUrl],
      tileSize: 256,
      bounds: [7.4, 30.1, 11.7, 37.6],
      minzoom: stackConfig.minzoom,
      maxzoom: preparedMaxZoom,
    });
  }
  if (!map.getLayer(id)) {
    map.addLayer(
      {
        id,
        type: "raster",
        source: sourceId,
        minzoom: stackConfig.minzoom,
        maxzoom: stackConfig.maxzoom,
        paint: { "raster-opacity": opacity, "raster-fade-duration": 0 },
      },
      stackConfig.beforeId,
    );
  } else {
    map.setLayoutProperty(id, "visibility", "visible");
  }
}
