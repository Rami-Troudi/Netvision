import { useEffect, useState } from "react";
import type { RasterEvidenceSummary } from "../types/overlay";
import type { WorkspaceGeometry } from "./SpatialToolRail";
import { formatArea, formatDistance } from "../map/spatialMath";
import { adminLevelFr } from "../i18n";
import type { AdminLevel } from "../types/admin";

interface VectorSummary {
  area_m2: number;
  road_length_m: number;
  roads: Record<string, number>;
  approximate_building_count: number;
  intersecting_ins_units: Record<string, Array<{ code: string; name_fr: string }>>;
  limitations: string[];
}

interface RasterSummary {
  id: string;
  name: string;
  revision: string;
  resolution: string;
  statistics: Record<string, unknown> | null;
  error?: string;
}

interface AoiAnalysisDrawerProps {
  geometry: WorkspaceGeometry;
  apiUrl: string;
  rasterUrl: string;
  rasters: RasterEvidenceSummary[];
  /** Rows for unpublished road or building data are hidden instead of showing zeros. */
  roadsAvailable?: boolean;
  buildingsAvailable?: boolean;
  onClose: () => void;
}

const WORLDCOVER_LABELS: Record<string, string> = {
  "10": "Arbres et forêts",
  "20": "Formations arbustives",
  "30": "Prairies / végétation herbacée",
  "40": "Terres cultivées / cultures",
  "50": "Surfaces bâties",
  "60": "Sols nus / végétation clairsemée",
  "70": "Neige et glace",
  "80": "Plans d'eau permanents",
  "90": "Zones humides herbacées",
  "95": "Mangroves",
  "100": "Mousses et lichens",
};

const SMOD_LABELS: Record<string, string> = {
  "30": "Centre urbain dense",
  "23": "Grappe urbaine dense",
  "22": "Grappe semi-dense",
  "21": "Périurbain",
  "13": "Grappe rurale",
  "12": "Rural à faible densité",
  "11": "Rural à très faible densité",
  "10": "Surface en eau",
};

function formatContinuousMetric(value: unknown, unit = ""): string {
  if (typeof value !== "number" || Number.isNaN(value)) return "—";
  return `${value.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} ${unit}`.trim();
}

function RenderRasterStatistics({ summary }: { summary: RasterSummary }) {
  const stats = summary.statistics;
  if (!stats) return <p className="aoi-stat-empty">Aucune statistique disponible.</p>;

  // Check if categorical statistics (e.g. { "10": 1500, "20": 420 } or { categories: ... })
  const isCategorical = summary.id === "esa-worldcover-2021" || summary.id === "ghsl-smod-2025";
  const labelMap = summary.id === "esa-worldcover-2021" ? WORLDCOVER_LABELS : SMOD_LABELS;

  // Detect dictionary of category counts or nested statistics (e.g. b1: { min, max, mean, ... })
  const bandKey = Object.keys(stats).find((k) => k.startsWith("b") || k === "1" || k === "statistics");
  const bandStats = (bandKey && typeof stats[bandKey] === "object" && stats[bandKey] !== null
    ? (stats[bandKey] as Record<string, unknown>)
    : stats);

  if (isCategorical) {
    const rawCategories: Record<string, number> = {};
    let totalPixels = 0;

    for (const [key, val] of Object.entries(bandStats)) {
      const numVal = typeof val === "number" ? val : Number(val);
      if (!Number.isNaN(numVal) && (labelMap[key] || !Number.isNaN(Number(key)))) {
        rawCategories[key] = numVal;
        totalPixels += numVal;
      }
    }

    if (totalPixels > 0) {
      const sorted = Object.entries(rawCategories).sort((a, b) => b[1] - a[1]);
      return (
        <div className="aoi-categorical-stats">
          <table className="aoi-stats-table">
            <thead>
              <tr>
                <th>Classe</th>
                <th style={{ textAlign: "right" }}>Part</th>
                <th style={{ textAlign: "right" }}>Pixels</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map(([code, count]) => {
                const pct = ((count / totalPixels) * 100).toFixed(1);
                const label = labelMap[code] || `Classe ${code}`;
                return (
                  <tr key={code}>
                    <td>{label}</td>
                    <td style={{ textAlign: "right", fontWeight: 600 }}>{pct} %</td>
                    <td style={{ textAlign: "right", opacity: 0.7 }}>{count.toLocaleString("fr-FR")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      );
    }
  }

  // Continuous statistics: mean, min, max, std, sum, valid_pixels
  const mean = bandStats.mean ?? bandStats.avg;
  const min = bandStats.min;
  const max = bandStats.max;
  const std = bandStats.std ?? bandStats.stddev;
  const sum = bandStats.sum;
  const count = bandStats.count ?? bandStats.valid_pixels;

  return (
    <div className="aoi-continuous-stats">
      <div className="aoi-metrics-grid">
        {mean !== undefined && (
          <div className="aoi-metric-card">
            <span className="aoi-metric-label">Moyenne</span>
            <strong className="aoi-metric-value">{formatContinuousMetric(mean)}</strong>
          </div>
        )}
        {min !== undefined && (
          <div className="aoi-metric-card">
            <span className="aoi-metric-label">Minimum</span>
            <strong className="aoi-metric-value">{formatContinuousMetric(min)}</strong>
          </div>
        )}
        {max !== undefined && (
          <div className="aoi-metric-card">
            <span className="aoi-metric-label">Maximum</span>
            <strong className="aoi-metric-value">{formatContinuousMetric(max)}</strong>
          </div>
        )}
        {std !== undefined && (
          <div className="aoi-metric-card">
            <span className="aoi-metric-label">Écart-type</span>
            <strong className="aoi-metric-value">{formatContinuousMetric(std)}</strong>
          </div>
        )}
        {sum !== undefined && (
          <div className="aoi-metric-card">
            <span className="aoi-metric-label">Somme totale</span>
            <strong className="aoi-metric-value">{formatContinuousMetric(sum)}</strong>
          </div>
        )}
        {count !== undefined && (
          <div className="aoi-metric-card">
            <span className="aoi-metric-label">Échantillons</span>
            <strong className="aoi-metric-value">{Number(count).toLocaleString("fr-FR")}</strong>
          </div>
        )}
      </div>
    </div>
  );
}

export function AoiAnalysisDrawer({
  geometry, apiUrl, rasterUrl, rasters, roadsAvailable = true, buildingsAvailable = true, onClose,
}: AoiAnalysisDrawerProps) {
  const [loading, setLoading] = useState(true);
  const [vector, setVector] = useState<VectorSummary | null>(null);
  const [rasterSummaries, setRasterSummaries] = useState<RasterSummary[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const feature = { type: "Feature", properties: {}, geometry };
    const vectorRequest = fetch(`${apiUrl}/v1/map/aoi/vector-summary`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(feature),
      signal: controller.signal,
    }).then(async (response) => {
      if (!response.ok) throw new Error(`Analyse vectorielle HTTP ${response.status}`);
      return response.json() as Promise<VectorSummary>;
    });

    const rasterRequests = Promise.all(
      rasters.map(async (metadata): Promise<RasterSummary> => {
        try {
          const categorical = metadata.overlay_id === "ghsl-smod-2025" || metadata.overlay_id === "esa-worldcover-2021";
          const response = await fetch(
            `${rasterUrl}/cog/statistics?artifact=${encodeURIComponent(metadata.artifact_id)}&max_size=1024${categorical ? "&categorical=true" : ""}`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(feature),
              signal: controller.signal,
            },
          );
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const payload = (await response.json()) as Record<string, unknown>;
          return {
            id: metadata.overlay_id,
            name: metadata.name,
            revision: metadata.cache_identity ?? metadata.version_epoch,
            resolution: metadata.resolution,
            statistics: payload,
          };
        } catch (requestError) {
          if (requestError instanceof DOMException && requestError.name === "AbortError") throw requestError;
          return {
            id: metadata.overlay_id,
            name: metadata.name,
            revision: metadata.cache_identity ?? metadata.version_epoch,
            resolution: metadata.resolution,
            statistics: null,
            error: requestError instanceof Error ? requestError.message : "Indisponible",
          };
        }
      }),
    );

    void Promise.all([vectorRequest, rasterRequests])
      .then(([vectorResult, rasterResult]) => {
        setVector(vectorResult);
        setRasterSummaries(rasterResult);
      })
      .catch((requestError) => {
        if (!(requestError instanceof DOMException && requestError.name === "AbortError")) {
          setError(requestError instanceof Error ? requestError.message : "Analyse indisponible");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [apiUrl, geometry, rasterUrl, rasters]);

  return (
    <aside className="aoi-analysis-drawer" aria-label="Analyse de la zone">
      <header>
        <div>
          <h2>Analyse de zone</h2>
          <p>Statistiques calculées sur l'emprise définie</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Fermer l’analyse">
          ×
        </button>
      </header>
      {loading && <p role="status">Analyse bornée en cours…</p>}
      {error && <p role="alert">{error}</p>}
      {vector && (
        <>
          <section>
            <h3>Géométrie</h3>
            <strong>{formatArea(vector.area_m2)}</strong>
          </section>
          {roadsAvailable && <section>
            <h3>Réseau routier</h3>
            <strong>{formatDistance(vector.road_length_m)}</strong>
            {Object.entries(vector.roads).map(([roadClass, length]) => (
              <p key={roadClass}>
                {roadClass} : {formatDistance(length)}
              </p>
            ))}
          </section>}
          {buildingsAvailable && <section>
            <h3>Bâti contextuel</h3>
            <strong>{vector.approximate_building_count.toLocaleString("fr-FR")} empreinte(s) approximative(s)</strong>
          </section>}
          <section>
            <h3>Unités INS intersectées</h3>
            {Object.entries(vector.intersecting_ins_units).map(([level, units]) => (
              <p key={level}>
                {adminLevelFr(level as AdminLevel)} : {units.length.toLocaleString("fr-FR")}
              </p>
            ))}
            <small>Aucun total INS n’est découpé ou estimé pour cette géométrie arbitraire.</small>
          </section>
        </>
      )}
      {rasterSummaries.length > 0 && (
        <section>
          <h3>Évidence raster active</h3>
          {rasterSummaries.map((summary) => (
            <details key={summary.id} open>
              <summary>
                <strong>{summary.name}</strong>
              </summary>
              <p className="aoi-raster-meta">
                Résolution : {summary.resolution} · révision {summary.revision}
              </p>
              {summary.error ? (
                <p className="aoi-stat-error">{summary.error}</p>
              ) : (
                <>
                  <RenderRasterStatistics summary={summary} />
                  <details className="aoi-raw-json-toggle">
                    <summary>JSON brut des statistiques</summary>
                    <pre>{JSON.stringify(summary.statistics, null, 2)}</pre>
                  </details>
                </>
              )}
            </details>
          ))}
        </section>
      )}
      {vector?.limitations.map((limitation) => (
        <small key={limitation}>{limitation}</small>
      ))}
    </aside>
  );
}
