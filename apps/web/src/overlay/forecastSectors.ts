// Dormant sector-wedge builder (pure, unit-tested).
//
// Renders a cell's radio footprint as a map polygon ONLY when a real
// azimuth_deg flows through. Unknown direction -> no polygon, the cell
// keeps its point. Nothing here infers, interpolates, or evenly spaces
// orientations: absence of data is absence of wedges.
//
// Geometry is an honest approximation (flat-earth circle sector, 16
// segments, SECTOR_BEAM_DEG default 65°, SECTOR_RADIUS_DEG ~= 1 km at
// Tunisian latitudes) — presentation constants, not radio planning.

export const SECTOR_BEAM_DEG = 65;
export const SECTOR_RADIUS_DEG = 0.009;
export const SECTOR_SEGMENTS = 16;

export interface OrientedCell {
  cell_id: string;
  site_id?: string | null;
  lat: number;
  lon: number;
  azimuth_deg?: number | null;
}

export function toSectorPolygons(cells: OrientedCell[]): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];
  for (const cell of cells) {
    const az = cell.azimuth_deg;
    if (az === null || az === undefined || !Number.isFinite(az)) continue;
    if (az < 0 || az > 360) continue; // ingest rejects these; builder stays silent too.
    if (!Number.isFinite(cell.lat) || !Number.isFinite(cell.lon)) continue;
    const half = (SECTOR_BEAM_DEG / 2) * (Math.PI / 180);
    const center = (Number(az) * Math.PI) / 180;
    const ring: GeoJSON.Position[] = [[cell.lon, cell.lat]];
    for (let i = 0; i <= SECTOR_SEGMENTS; i += 1) {
      const a = center - half + (2 * half * i) / SECTOR_SEGMENTS;
      // 0° = north, clockwise: x = sin, y = cos.
      ring.push([
        cell.lon + SECTOR_RADIUS_DEG * Math.sin(a),
        cell.lat + SECTOR_RADIUS_DEG * Math.cos(a),
      ]);
    }
    ring.push([cell.lon, cell.lat]);
    features.push({
      type: "Feature",
      id: cell.cell_id,
      geometry: { type: "Polygon", coordinates: [ring] },
      properties: {
        cell_id: cell.cell_id,
        site_id: cell.site_id ?? null,
        azimuth_deg: Number(az),
      },
    });
  }
  return { type: "FeatureCollection", features };
}
