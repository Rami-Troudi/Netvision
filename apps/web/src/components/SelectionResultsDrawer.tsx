import { useMemo, useState } from "react";

export interface SelectionGeometry {
  type: string;
  coordinates: unknown;
}

export interface MapSelectionResult {
  id: string;
  type: string;
  name: string;
  source: string;
  properties: Record<string, unknown>;
  longitude?: number;
  latitude?: number;
  geometry?: SelectionGeometry;
  bbox?: [number, number, number, number];
}

interface SelectionResultsDrawerProps {
  results: MapSelectionResult[];
  onClose: () => void;
  onZoom: (result: MapSelectionResult) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
}

function download(name: string, type: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}

function computeRepresentativePointAndBbox(result: MapSelectionResult): {
  geometryType: string;
  representativeLon: string;
  representativeLat: string;
  bboxWest: string;
  bboxSouth: string;
  bboxEast: string;
  bboxNorth: string;
} {
  const geom = result.geometry;
  const geomType = geom?.type || (result.longitude !== undefined ? "Point" : "Unknown");

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let sumX = 0;
  let sumY = 0;
  let pointCount = 0;

  function traverseCoordinates(coords: unknown): void {
    if (!Array.isArray(coords)) return;
    if (coords.length >= 2 && typeof coords[0] === "number" && typeof coords[1] === "number") {
      const lon = coords[0] as number;
      const lat = coords[1] as number;
      minX = Math.min(minX, lon);
      maxX = Math.max(maxX, lon);
      minY = Math.min(minY, lat);
      maxY = Math.max(maxY, lat);
      sumX += lon;
      sumY += lat;
      pointCount += 1;
    } else {
      for (const child of coords) {
        traverseCoordinates(child);
      }
    }
  }

  if (geom?.coordinates) {
    traverseCoordinates(geom.coordinates);
  } else if (result.longitude !== undefined && result.latitude !== undefined) {
    minX = result.longitude;
    maxX = result.longitude;
    minY = result.latitude;
    maxY = result.latitude;
    sumX = result.longitude;
    sumY = result.latitude;
    pointCount = 1;
  }

  if (result.bbox && result.bbox.length === 4) {
    minX = result.bbox[0];
    minY = result.bbox[1];
    maxX = result.bbox[2];
    maxY = result.bbox[3];
  }

  const validPoints = pointCount > 0;
  const centroidLon = validPoints ? (sumX / pointCount).toFixed(6) : "";
  const centroidLat = validPoints ? (sumY / pointCount).toFixed(6) : "";
  const bboxWest = Number.isFinite(minX) ? minX.toFixed(6) : "";
  const bboxSouth = Number.isFinite(minY) ? minY.toFixed(6) : "";
  const bboxEast = Number.isFinite(maxX) ? maxX.toFixed(6) : "";
  const bboxNorth = Number.isFinite(maxY) ? maxY.toFixed(6) : "";

  return {
    geometryType: geomType,
    representativeLon: centroidLon,
    representativeLat: centroidLat,
    bboxWest,
    bboxSouth,
    bboxEast,
    bboxNorth,
  };
}

export function SelectionResultsDrawer({ results, onClose, onZoom, onRemove, onClear }: SelectionResultsDrawerProps) {
  const [query, setQuery] = useState("");
  const filtered = useMemo(
    () =>
      results
        .filter((result) => `${result.name} ${result.type} ${result.source}`.toLowerCase().includes(query.toLowerCase()))
        .sort((a, b) => a.type.localeCompare(b.type, "fr") || a.name.localeCompare(b.name, "fr")),
    [query, results],
  );

  const exportCsv = () => {
    const headers = [
      "id",
      "type",
      "name",
      "source",
      "geometry_type",
      "representative_lon",
      "representative_lat",
      "bbox_west",
      "bbox_south",
      "bbox_east",
      "bbox_north",
    ];

    const rows = [
      headers,
      ...results.map((result) => {
        const geoInfo = computeRepresentativePointAndBbox(result);
        return [
          result.id,
          result.type,
          result.name,
          result.source,
          geoInfo.geometryType,
          geoInfo.representativeLon,
          geoInfo.representativeLat,
          geoInfo.bboxWest,
          geoInfo.bboxSouth,
          geoInfo.bboxEast,
          geoInfo.bboxNorth,
        ];
      }),
    ];

    download(
      "selection-smart-capex.csv",
      "text/csv;charset=utf-8",
      rows.map((row) => row.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(",")).join("\n"),
    );
  };

  const exportGeoJson = () =>
    download(
      "selection-smart-capex.geojson",
      "application/geo+json",
      JSON.stringify(
        {
          type: "FeatureCollection",
          features: results
            .filter((result) => result.geometry || (result.longitude !== undefined && result.latitude !== undefined))
            .map((result) => ({
              type: "Feature",
              id: result.id,
              properties: { ...result.properties, feature_type: result.type, source: result.source },
              geometry: result.geometry ?? { type: "Point", coordinates: [result.longitude, result.latitude] },
            })),
        },
        null,
        2,
      ),
    );

  return (
    <aside className="selection-results-drawer" aria-label="Résultats de la sélection">
      <header>
        <div>
          <h2>Sélection</h2>
          <p>
            {results.length.toLocaleString("fr-FR")} élément{results.length > 1 ? "s" : ""}
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="Fermer les résultats">
          ×
        </button>
      </header>
      <input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Rechercher dans la sélection…"
        aria-label="Rechercher dans la sélection"
      />
      <div className="selection-result-actions">
        <button type="button" onClick={exportCsv} disabled={!results.length}>
          CSV
        </button>
        <button
          type="button"
          onClick={exportGeoJson}
          disabled={!results.some((result) => result.geometry || result.longitude !== undefined)}
        >
          GeoJSON
        </button>
        <button type="button" onClick={onClear}>
          Tout effacer
        </button>
      </div>
      <ul>
        {filtered.slice(0, 500).map((result) => (
          <li key={`${result.type}:${result.id}`}>
            <button type="button" className="selection-result-main" onClick={() => onZoom(result)}>
              <strong>{result.name}</strong>
              <span>
                {result.type} · {result.source}
              </span>
            </button>
            <button type="button" aria-label={`Retirer ${result.name}`} onClick={() => onRemove(result.id)}>
              ×
            </button>
          </li>
        ))}
      </ul>
      {filtered.length > 500 && (
        <p className="selection-result-limit">
          500 résultats affichés sur {filtered.length.toLocaleString("fr-FR")}. Affinez la sélection.
        </p>
      )}
    </aside>
  );
}
