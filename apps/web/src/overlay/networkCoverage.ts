import type { CoverageMode, NetworkSiteFeature } from "../types/network";

export interface GeoBounds {
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
}

export const DEFAULT_NETWORK_BOUNDS: GeoBounds = {
  minLon: 7.4,
  maxLon: 11.7,
  minLat: 30.1,
  maxLat: 37.6,
};

export function getBoundsCoordinates(
  bounds: GeoBounds
): [[number, number], [number, number], [number, number], [number, number]] {
  return [
    [bounds.minLon, bounds.maxLat], // Top-Left
    [bounds.maxLon, bounds.maxLat], // Top-Right
    [bounds.maxLon, bounds.minLat], // Bottom-Right
    [bounds.minLon, bounds.minLat], // Bottom-Left
  ];
}

export function computeCoverageBounds(
  sites: NetworkSiteFeature[],
  customBounds?: GeoBounds | null
): GeoBounds {
  if (customBounds) return customBounds;
  if (!sites.length) return DEFAULT_NETWORK_BOUNDS;

  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let maxRangeM = 0;

  for (const s of sites) {
    const [lon, lat] = s.geometry.coordinates;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    const range = s.properties.coverage_range_m ?? 0;
    if (range > maxRangeM) {
      maxRangeM = range;
    }
  }

  const padDegLat = (maxRangeM / 111320) * 1.1;
  const midLat = (minLat + maxLat) / 2;
  const padDegLon = (maxRangeM / (111320 * Math.cos((midLat * Math.PI) / 180))) * 1.1;

  return {
    minLon: minLon - padDegLon,
    maxLon: maxLon + padDegLon,
    minLat: minLat - padDegLat,
    maxLat: maxLat + padDegLat,
  };
}

export interface ColorStop {
  pos: number;
  r: number;
  g: number;
  b: number;
}

// Bounded RF palette: Blue -> Cyan -> Green -> Amber -> Orange -> Red
export const RF_COLOR_RAMP: ColorStop[] = [
  { pos: 0.00, r: 37,  g: 99,  b: 235 }, // #2563EB - Blue (Edge)
  { pos: 0.20, r: 6,   g: 182, b: 212 }, // #06B6D4 - Cyan
  { pos: 0.40, r: 34,  g: 197, b: 94  }, // #22C55E - Green
  { pos: 0.60, r: 234, g: 179, b: 8   }, // #EAB308 - Amber
  { pos: 0.80, r: 249, g: 115, b: 22  }, // #F97316 - Orange
  { pos: 1.00, r: 220, g: 38,  b: 38  }, // #DC2626 - Coral / Red (High Core / Multi-Overlap)
];

export function sampleColor(t: number): [number, number, number] {
  const clamped = Math.max(0, Math.min(1, t));
  for (let i = 0; i < RF_COLOR_RAMP.length - 1; i++) {
    const c0 = RF_COLOR_RAMP[i];
    const c1 = RF_COLOR_RAMP[i + 1];
    if (clamped >= c0.pos && clamped <= c1.pos) {
      const frac = (clamped - c0.pos) / (c1.pos - c0.pos);
      return [
        Math.round(c0.r + (c1.r - c0.r) * frac),
        Math.round(c0.g + (c1.g - c0.g) * frac),
        Math.round(c0.b + (c1.b - c0.b) * frac),
      ];
    }
  }
  const last = RF_COLOR_RAMP[RF_COLOR_RAMP.length - 1];
  return [last.r, last.g, last.b];
}

export interface CoverageRenderStats {
  totalSites: number;
  candidateSites: number;
  pixelsUpdated: number;
  durationMs: number;
}

export function renderCoverageToCanvas(
  canvas: HTMLCanvasElement,
  sites: NetworkSiteFeature[],
  mode: CoverageMode,
  selectedSiteId: string | null = null,
  bounds: GeoBounds = DEFAULT_NETWORK_BOUNDS,
  outStats?: CoverageRenderStats
): boolean {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;

  const width = canvas.width;
  const height = canvas.height;

  const centerLat = (bounds.minLat + bounds.maxLat) / 2;
  const centerLon = (bounds.minLon + bounds.maxLon) / 2;
  const metersPerDegLat = 111320;
  const metersPerDegLon = 111320 * Math.cos((centerLat * Math.PI) / 180);

  const xMin = (bounds.minLon - centerLon) * metersPerDegLon;
  const xMax = (bounds.maxLon - centerLon) * metersPerDegLon;
  const yMin = (bounds.minLat - centerLat) * metersPerDegLat;
  const yMax = (bounds.maxLat - centerLat) * metersPerDegLat;

  const spanX = xMax - xMin;
  const spanY = yMax - yMin;
  if (spanX <= 0 || spanY <= 0) return false;

  // Spatial pruning: filter candidate sites intersecting bounds
  const candidateSites = [];
  for (let s = 0; s < sites.length; s++) {
    const site = sites[s];
    const [lon, lat] = site.geometry.coordinates;
    const r = site.properties.coverage_range_m ?? 0;
    const degR_lat = r / metersPerDegLat;
    const degR_lon = r / metersPerDegLon;

    if (
      lon + degR_lon >= bounds.minLon &&
      lon - degR_lon <= bounds.maxLon &&
      lat + degR_lat >= bounds.minLat &&
      lat - degR_lat <= bounds.maxLat
    ) {
      const sx = (lon - centerLon) * metersPerDegLon;
      const sy = (lat - centerLat) * metersPerDegLat;
      const pixelX = ((sx - xMin) / spanX) * width;
      const pixelY = ((yMax - sy) / spanY) * height;
      const pixelRadiusX = (r / spanX) * width;
      const pixelRadiusY = (r / spanY) * height;

      candidateSites.push({
        id: site.properties.site_id,
        sx,
        sy,
        r,
        r2: r * r,
        pixelX,
        pixelY,
        pixelRadiusX,
        pixelRadiusY,
        selected: site.properties.site_id === selectedSiteId,
      });
    }
  }

  const strengthGrid = new Float32Array(width * height);
  let pixelsTouched = 0;

  if (mode === "network") {
    // Mode Réseau: Continuous Network Strength
    // Bounded site splatting: iterate only within each candidate site's pixel bounding box
    for (let s = 0; s < candidateSites.length; s++) {
      const site = candidateSites[s];
      const minI = Math.max(0, Math.floor(site.pixelX - site.pixelRadiusX));
      const maxI = Math.min(width - 1, Math.ceil(site.pixelX + site.pixelRadiusX));
      const minJ = Math.max(0, Math.floor(site.pixelY - site.pixelRadiusY));
      const maxJ = Math.min(height - 1, Math.ceil(site.pixelY + site.pixelRadiusY));

      for (let j = minJ; j <= maxJ; j++) {
        const py = yMax - (j / height) * spanY;
        const dy = py - site.sy;
        const dy2 = dy * dy;
        if (dy2 >= site.r2) continue;
        const rowOffset = j * width;

        for (let i = minI; i <= maxI; i++) {
          const px = xMin + (i / width) * spanX;
          const dx = px - site.sx;
          const dist2 = dx * dx + dy2;

          if (dist2 < site.r2) {
            const u = Math.sqrt(dist2) / site.r;
            const decay = (1.0 - u * u) * (1.0 - u * u);
            strengthGrid[rowOffset + i] += decay;
            pixelsTouched++;
          }
        }
      }
    }

    const imgData = ctx.createImageData(width, height);
    const data = imgData.data;

    for (let p = 0; p < width * height; p++) {
      const rawStrength = strengthGrid[p];
      if (rawStrength > 0.005) {
        const normStrength = 1.0 - Math.exp(-0.75 * rawStrength);
        const [r, g, b] = sampleColor(normStrength);
        const alpha = Math.min(1.0, normStrength * 2.8);
        const pixelIdx = p * 4;
        data[pixelIdx] = r;
        data[pixelIdx + 1] = g;
        data[pixelIdx + 2] = b;
        data[pixelIdx + 3] = Math.round(alpha * 225);
      }
    }
    ctx.putImageData(imgData, 0, 0);
  } else {
    // Mode Sites: Individual site footprint canvas fallback
    for (let s = 0; s < candidateSites.length; s++) {
      const site = candidateSites[s];
      const minI = Math.max(0, Math.floor(site.pixelX - site.pixelRadiusX));
      const maxI = Math.min(width - 1, Math.ceil(site.pixelX + site.pixelRadiusX));
      const minJ = Math.max(0, Math.floor(site.pixelY - site.pixelRadiusY));
      const maxJ = Math.min(height - 1, Math.ceil(site.pixelY + site.pixelRadiusY));

      for (let j = minJ; j <= maxJ; j++) {
        const py = yMax - (j / height) * spanY;
        const dy = py - site.sy;
        const dy2 = dy * dy;
        if (dy2 >= site.r2) continue;
        const rowOffset = j * width;

        for (let i = minI; i <= maxI; i++) {
          const px = xMin + (i / width) * spanX;
          const dx = px - site.sx;
          const dist2 = dx * dx + dy2;

          if (dist2 < site.r2) {
            const u = Math.sqrt(dist2) / site.r;
            const val = 1.0 - u;
            const cur = strengthGrid[rowOffset + i];
            if (val > cur) {
              strengthGrid[rowOffset + i] = val;
            }
            pixelsTouched++;
          }
        }
      }
    }

    const imgData = ctx.createImageData(width, height);
    const data = imgData.data;

    for (let p = 0; p < width * height; p++) {
      const maxSiteVal = strengthGrid[p];
      if (maxSiteVal > 0.01) {
        const [r, g, b] = sampleColor(maxSiteVal);
        const baseAlpha = 180;
        const pixelIdx = p * 4;
        data[pixelIdx] = r;
        data[pixelIdx + 1] = g;
        data[pixelIdx + 2] = b;
        data[pixelIdx + 3] = Math.round(maxSiteVal * baseAlpha);
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }

  const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
  if (outStats) {
    outStats.totalSites = sites.length;
    outStats.candidateSites = candidateSites.length;
    outStats.pixelsUpdated = pixelsTouched;
    outStats.durationMs = t1 - t0;
  }
  return true;
}

export function generateCoverageCanvas(
  sites: NetworkSiteFeature[],
  mode: CoverageMode,
  selectedSiteId: string | null = null,
  bounds: GeoBounds = DEFAULT_NETWORK_BOUNDS,
  width = 512,
  height = 512
): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ok = renderCoverageToCanvas(canvas, sites, mode, selectedSiteId, bounds);
  return ok ? canvas : null;
}
