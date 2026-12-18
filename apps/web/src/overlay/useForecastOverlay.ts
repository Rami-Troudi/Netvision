import { useCallback, useEffect, useRef, useState } from "react";
import type { Map as MapLibreMap, GeoJSONSource, MapMouseEvent } from "maplibre-gl";
import { toSitePinsGeoJSON } from "./forecastCongestion";
import { toSectorPolygons } from "./forecastSectors";

export const FORECAST_SOURCE_ID = "forecast-sites-source";
export const FORECAST_SECTORS_SOURCE_ID = "forecast-sectors-source";
export const FORECAST_SECTORS_LAYER_ID = "forecast-sectors";
export const FORECAST_CLUSTERS_LAYER_ID = "forecast-site-clusters";
export const FORECAST_CLUSTER_COUNT_LAYER_ID = "forecast-site-cluster-count";
export const FORECAST_POINTS_LAYER_ID = "forecast-site-points";
export const FORECAST_SELECTED_RING_LAYER_ID = "forecast-site-selected-ring";
export const FORECAST_LABELS_LAYER_ID = "forecast-site-labels";

export interface ForecastSiteSummary {
  site_id: string;
  lat: number;
  lon: number;
  placeholder?: boolean;
  cells?: number;
  worst_tier_forecast?: string | null;
  worst_tier_now?: string | null;
}

export type ForecastOverlayStatus = "loading" | "ok" | "unavailable";

export interface UseForecastOverlayOptions {
  mapRef: React.RefObject<MapLibreMap | null>;
  mapReady: boolean;
  apiUrl: string;
  visible: boolean;
  selectedSiteId: string | null;
  onSelectSite: (siteId: string | null) => void;
  onInspectForecast: (site: ForecastSiteSummary) => void;
}

interface ForecastApiCell {
  site_id: string;
  parent_site?: string | null;
  lat: number;
  lon: number;
  placeholder?: boolean;
  azimuth_deg?: number | null;
}

interface SeverityApiSite {
  site_id: string;
  worst_tier_forecast?: string | null;
  worst_tier_now?: string | null;
  cells?: number;
}

async function fetchJson(apiUrl: string, path: string, signal: AbortSignal): Promise<unknown> {
  const res = await fetch(`${apiUrl}${path}`, { cache: "no-store", signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export function useForecastOverlay({
  mapRef,
  mapReady,
  apiUrl,
  visible,
  selectedSiteId,
  onSelectSite,
  onInspectForecast,
}: UseForecastOverlayOptions): { status: ForecastOverlayStatus; count: number; retry: () => void } {
  const [sites, setSites] = useState<ForecastSiteSummary[]>([]);
  const [status, setStatus] = useState<ForecastOverlayStatus>("loading");
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setStatus((current) => (current === "ok" ? current : "loading"));
    setAttempt((n) => n + 1);
  }, []);
  const sitesRef = useRef<ForecastSiteSummary[]>([]);
  const sectorsRef = useRef<GeoJSON.FeatureCollection>({ type: "FeatureCollection", features: [] });
  const visibleRef = useRef(visible);
  const selectedSiteIdRef = useRef(selectedSiteId);
  const onSelectSiteRef = useRef(onSelectSite);
  const onInspectForecastRef = useRef(onInspectForecast);
  useEffect(() => {
    visibleRef.current = visible;
    selectedSiteIdRef.current = selectedSiteId;
    onSelectSiteRef.current = onSelectSite;
    onInspectForecastRef.current = onInspectForecast;
  });

  // 1. Site pins first (one pin per parent site, tier unknown), then merge
  // the severity rollup (worst-tier-wins recolor). A slow severity must
  // never blank the layer — regression guard.
  // NOTE: no setStatus("loading") here — initial state covers mount
  // (react-hooks/set-state-in-effect); apiUrl is stable at runtime.
  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    (async () => {
      try {
        const sitesPayload = await fetchJson(apiUrl, "/v1/forecast/sites", controller.signal);
        const cells = ((sitesPayload as { sites?: ForecastApiCell[] }).sites ?? []);
        const pins = new Map<string, ForecastSiteSummary>();
        for (const c of cells) {
          const parent = c.parent_site || c.site_id;
          if (!pins.has(parent) && Number.isFinite(c.lat) && Number.isFinite(c.lon)) {
            pins.set(parent, {
              site_id: parent,
              lat: c.lat,
              lon: c.lon,
              placeholder: c.placeholder ?? false,
              cells: 0,
              worst_tier_forecast: null,
              worst_tier_now: null,
            });
          }
          const pin = pins.get(parent);
          if (pin) pin.cells = (pin.cells ?? 0) + 1;
        }
        const joined = [...pins.values()];
        // Dormant sector wedges: only cells carrying a real azimuth_deg
        // produce polygons (today: none — points render, nothing invented).
        sectorsRef.current = toSectorPolygons(
          cells.map((c) => ({
            cell_id: c.site_id,
            site_id: c.parent_site ?? null,
            lat: c.lat,
            lon: c.lon,
            azimuth_deg: c.azimuth_deg ?? null,
          }))
        );
        if (!cancelled) {
          sitesRef.current = joined;
          setSites(joined);
          setStatus("ok");
        }
      } catch (err) {
        if (!cancelled && (err as Error).name !== "AbortError") setStatus("unavailable");
        return;
      }
      try {
        const severityPayload = await fetchJson(apiUrl, "/v1/forecast/severity", controller.signal);
        const rollup = ((severityPayload as { sites?: SeverityApiSite[] } | null)?.sites ?? []);
        if (!cancelled && rollup.length > 0) {
          const bySite = new Map(rollup.map((s) => [s.site_id, s]));
          const merged = sitesRef.current.map((p) => {
            const r = bySite.get(p.site_id);
            if (!r) return p;
            return {
              ...p,
              worst_tier_forecast: r.worst_tier_forecast ?? null,
              worst_tier_now: r.worst_tier_now ?? null,
              cells: r.cells ?? p.cells,
            };
          });
          sitesRef.current = merged;
          setSites(merged);
        }
      } catch {
        // Tiers stay null -> unknown-gray pins (never blank the layer).
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [apiUrl, attempt]);

  // 2. Install / refresh sources + layers.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || sites.length === 0) return;
    const data = toSitePinsGeoJSON(sites);
    const sectors = sectorsRef.current;
    const before = map.getLayer("anchor-selection") ? "anchor-selection" : undefined;
    const existingSectors = map.getSource(FORECAST_SECTORS_SOURCE_ID) as GeoJSONSource | undefined;
    if (existingSectors) {
      existingSectors.setData(sectors as never);
    } else {
      map.addSource(FORECAST_SECTORS_SOURCE_ID, { type: "geojson", data: sectors });
      const show = visibleRef.current;
      map.addLayer(
        {
          id: FORECAST_SECTORS_LAYER_ID,
          type: "fill",
          source: FORECAST_SECTORS_SOURCE_ID,
          layout: { visibility: show ? "visible" : "none" },
          paint: {
            "fill-color": "#f97316",
            "fill-opacity": 0.25,
            "fill-outline-color": "#c2410c",
          },
        },
        before
      );
    }
    const existing = map.getSource(FORECAST_SOURCE_ID) as GeoJSONSource | undefined;
    if (existing) {
      existing.setData(data as never);
    } else {
      map.addSource(FORECAST_SOURCE_ID, {
        type: "geojson",
        data,
        cluster: true,
        clusterMaxZoom: 10,
        clusterRadius: 50,
      });
      const show = visibleRef.current;
      map.addLayer(
        {
          id: FORECAST_CLUSTERS_LAYER_ID,
          type: "circle",
          source: FORECAST_SOURCE_ID,
          filter: ["has", "point_count"],
          layout: { visibility: show ? "visible" : "none" },
          paint: {
            "circle-color": "#475569",
            "circle-radius": ["step", ["get", "point_count"], 12, 10, 15, 25, 18, 50, 21],
            "circle-stroke-width": 2.5,
            "circle-stroke-color": "#ffffff",
            "circle-opacity": 0.92,
          },
        },
        before
      );
      map.addLayer(
        {
          id: FORECAST_CLUSTER_COUNT_LAYER_ID,
          type: "symbol",
          source: FORECAST_SOURCE_ID,
          filter: ["has", "point_count"],
          layout: {
            visibility: show ? "visible" : "none",
            "text-field": "{point_count_abbreviated}",
            "text-font": ["Noto Sans Regular"],
            "text-size": 13,
            "text-allow-overlap": true,
            "text-ignore-placement": true,
          },
          paint: { "text-color": "#ffffff" },
        },
        before
      );
      map.addLayer(
        {
          id: FORECAST_POINTS_LAYER_ID,
          type: "circle",
          source: FORECAST_SOURCE_ID,
          filter: ["!", ["has", "point_count"]],
          layout: { visibility: show ? "visible" : "none" },
          paint: {
            "circle-color": ["get", "color"],
            "circle-radius": 7,
            "circle-stroke-width": 2,
            "circle-stroke-color": "#ffffff",
            "circle-opacity": 0.92,
          },
        },
        before
      );
      map.addLayer(
        {
          id: FORECAST_SELECTED_RING_LAYER_ID,
          type: "circle",
          source: FORECAST_SOURCE_ID,
          filter: ["==", ["get", "site_id"], selectedSiteIdRef.current ?? ""],
          layout: { visibility: show ? "visible" : "none" },
          paint: {
            "circle-radius": 12,
            "circle-color": "transparent",
            "circle-stroke-width": 3,
            "circle-stroke-color": "#ff7900",
          },
        },
        before
      );
      map.addLayer(
        {
          id: FORECAST_LABELS_LAYER_ID,
          type: "symbol",
          source: FORECAST_SOURCE_ID,
          minzoom: 10,
          filter: ["!", ["has", "point_count"]],
          layout: {
            visibility: show ? "visible" : "none",
            "text-field": ["get", "site_id"],
            "text-font": ["Noto Sans Regular"],
            "text-size": 11,
            "text-anchor": "top",
            "text-offset": [0, 0.9],
            "text-allow-overlap": false,
          },
          paint: { "text-color": "#0f172a", "text-halo-color": "#ffffff", "text-halo-width": 1.5 },
        },
        before
      );
    }
    return () => {
      // Layers/sources persist for setData refresh; removed only on unmount path below.
    };
  }, [mapRef, mapReady, sites]);

  // 3. Visibility + selection sync.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    for (const layerId of [
      FORECAST_SECTORS_LAYER_ID,
      FORECAST_CLUSTERS_LAYER_ID,
      FORECAST_CLUSTER_COUNT_LAYER_ID,
      FORECAST_POINTS_LAYER_ID,
      FORECAST_SELECTED_RING_LAYER_ID,
      FORECAST_LABELS_LAYER_ID,
    ]) {
      if (map.getLayer(layerId)) {
        map.setLayoutProperty(layerId, "visibility", visible ? "visible" : "none");
      }
    }
    if (map.getLayer(FORECAST_SELECTED_RING_LAYER_ID)) {
      map.setFilter(FORECAST_SELECTED_RING_LAYER_ID, [
        "==",
        ["get", "site_id"],
        selectedSiteId ?? "",
      ]);
    }
  }, [mapRef, mapReady, visible, selectedSiteId]);

  // 4. Click → inspect.
  const handleClick = useCallback(
    (event: MapMouseEvent) => {
      const map = mapRef.current;
      if (!map || !visibleRef.current) return;
      const features = map.queryRenderedFeatures(event.point, {
        layers: [FORECAST_POINTS_LAYER_ID],
      });
      const feature = features[0];
      const siteId = feature?.properties?.site_id as string | undefined;
      if (!siteId) return;
      const site = sitesRef.current.find((s) => s.site_id === siteId);
      if (!site) return;
      onSelectSiteRef.current(siteId);
      onInspectForecastRef.current(site);
    },
    [mapRef]
  );

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    map.on("click", FORECAST_POINTS_LAYER_ID, handleClick);
    return () => {
      map.off("click", FORECAST_POINTS_LAYER_ID, handleClick);
    };
  }, [mapRef, mapReady, handleClick]);

  return { status, count: sites.length, retry };
}
