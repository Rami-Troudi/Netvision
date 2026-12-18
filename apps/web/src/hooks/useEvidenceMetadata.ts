import { useEffect, useRef, useState } from "react";
import type {
  BuildingEvidenceMetadata,
  EvidenceMetadataState,
  InfrastructureTileMetadata,
  PopulationDotMetadata,
  RasterEvidenceSummary,
  RoadEvidenceMetadata,
} from "../types/overlay";

// Startup metadata for governed evidence products. Each request degrades to a
// truthful "unavailable" descriptor instead of blocking the workspace.

function failureReason(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function unavailableInfrastructure(reason: string): InfrastructureTileMetadata {
  return { status: "unavailable", dataset_id: "stage4.operational.infrastructure", tile_schema_version: "v1", feature_count: 0, raw_zoom_range: [9, 22], aggregate_zoom_range: [4, 13], tile_url: "", supported_filters: [], deferred_reason: reason };
}

function unavailablePopulationDots(reason: string): PopulationDotMetadata {
  return { status: "unavailable", dataset_id: "stage4.ghsl.population-dots", source_dataset: "JRC GHS-POP R2023A epoch 2025", tile_schema_version: "v1", tile_url: "", min_zoom: 6, max_zoom: 22, base_unit: 100, supported_units: Array.from({ length: 100 }, (_, index) => (index + 1) * 100), base_dot_count: 0, method_version: "ghs-pop-systematic-v1", deferred_reason: reason };
}

function unavailableRoads(reason: string): RoadEvidenceMetadata {
  return {
    status: "unavailable",
    dataset_id: "stage4.roads.overture",
    source_provider: "Overture Maps Foundation",
    source_release: "2026-08-19.0",
    tile_schema_version: "v1",
    feature_count: 0,
    min_zoom: 4,
    max_zoom: 22,
    tile_url: "",
    lods: [],
    provenance: "",
    limitations: [],
    deferred_reason: reason,
  };
}

function unavailableBuildings(reason: string): BuildingEvidenceMetadata {
  return {
    status: "unavailable", dataset_id: "stage4.buildings.overture", source_provider: "Overture Maps Foundation",
    source_release: "2026-08-19.0", tile_schema_version: "v1", feature_count: 0, min_zoom: 15, max_zoom: 22,
    tile_url: "", provenance: "", limitations: [], deferred_reason: reason,
  };
}

function useMetadata<T>(
  url: string,
  onUnavailable: (reason: string) => T,
  fallbackReason: string,
  onLoaded?: (value: T) => void,
): T | null {
  const [value, setValue] = useState<T | null>(null);
  const onUnavailableRef = useRef(onUnavailable);
  const onLoadedRef = useRef(onLoaded);
  useEffect(() => {
    onUnavailableRef.current = onUnavailable;
    onLoadedRef.current = onLoaded;
  });

  useEffect(() => {
    let cancelled = false;
    void fetch(url).then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const metadata = await response.json() as T;
      if (cancelled) return;
      onLoadedRef.current?.(metadata);
      setValue(metadata);
    }).catch((error) => {
      if (!cancelled) setValue(onUnavailableRef.current(failureReason(error, fallbackReason)));
    });
    return () => { cancelled = true; };
  }, [url, fallbackReason]);

  return value;
}

export interface EvidenceMetadata {
  infrastructure: InfrastructureTileMetadata | null;
  buildings: BuildingEvidenceMetadata | null;
  /** Synchronous view of `buildings` for MapLibre callbacks outside React renders. */
  buildingsRef: React.RefObject<BuildingEvidenceMetadata | null>;
  roads: RoadEvidenceMetadata | null;
  populationDots: PopulationDotMetadata | null;
  rasterEvidenceState: EvidenceMetadataState;
  rasterEvidenceList: RasterEvidenceSummary[];
}

export function useEvidenceMetadata(apiUrl: string): EvidenceMetadata {
  const buildingsRef = useRef<BuildingEvidenceMetadata | null>(null);

  const infrastructure = useMetadata(`${apiUrl}/v1/evidence/sites`, unavailableInfrastructure, "Métadonnées indisponibles");
  const populationDots = useMetadata(`${apiUrl}/v1/evidence/population-dots`, unavailablePopulationDots, "Métadonnées indisponibles");
  const roads = useMetadata(`${apiUrl}/v1/evidence/roads`, unavailableRoads, "Métadonnées routières indisponibles");
  // Only a successfully published building product is mirrored into the ref,
  // matching the previous PlanMap behavior used by 3D mode switching.
  const buildings = useMetadata(
    `${apiUrl}/v1/evidence/buildings`,
    unavailableBuildings,
    "Métadonnées indisponibles",
    (metadata) => { buildingsRef.current = metadata; },
  );

  const [rasterEvidenceState, setRasterEvidenceState] = useState<EvidenceMetadataState>("pending");
  const [rasterEvidenceList, setRasterEvidenceList] = useState<RasterEvidenceSummary[]>([]);
  useEffect(() => {
    let cancelled = false;
    async function fetchRasterEvidence() {
      setRasterEvidenceState("pending");
      try {
        const res = await fetch(`${apiUrl}/v1/evidence/rasters`);
        if (cancelled) return;
        if (!res.ok) {
          setRasterEvidenceState("failed");
          return;
        }
        const data = await res.json();
        if (cancelled) return;
        if (data.rasters && Array.isArray(data.rasters)) {
          setRasterEvidenceList(data.rasters);
          setRasterEvidenceState("ready");
        } else {
          setRasterEvidenceState("failed");
        }
      } catch {
        if (!cancelled) setRasterEvidenceState("failed");
      }
    }
    void fetchRasterEvidence();
    return () => { cancelled = true; };
  }, [apiUrl]);

  return { infrastructure, buildings, buildingsRef, roads, populationDots, rasterEvidenceState, rasterEvidenceList };
}
