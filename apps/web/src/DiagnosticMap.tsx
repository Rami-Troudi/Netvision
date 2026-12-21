import { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import type { ErrorEvent, Map, MapSourceDataEvent } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-csp-worker.js?url";

import "maplibre-gl/dist/maplibre-gl.css";
import "./styles.css";

import { getRuntimeConfig } from "./config";

type State = "pending" | "ready" | "failed";

const mapStyle: maplibregl.StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: "background", type: "background", paint: { "background-color": "#e7edf1" } }],
};

export function DiagnosticMap() {
  const breakWorker = new URLSearchParams(window.location.search).get("break-worker") === "1";
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<Map | null>(null);
  const [mapState, setMapState] = useState<State>(breakWorker ? "failed" : "pending");
  const [vectorState, setVectorState] = useState<State>("pending");
  const [rasterState, setRasterState] = useState<State>("pending");
  const message = diagnosticMessage(mapState, vectorState, rasterState, breakWorker);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const config = getRuntimeConfig();
    if (breakWorker) {
      return;
    }

    maplibregl.setWorkerUrl(workerUrl);
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: mapStyle,
      center: [9.9, 36.8],
      zoom: 10,
      attributionControl: false,
    });
    mapRef.current = map;
    window.__SMART_CAPEX_DIAGNOSTIC_MAP__ = map;
    let renderedVectorConfirmed = false;

    map.on("error", (event: ErrorEvent) => {
      const errorMessage = event.error?.message ?? "unknown map error";
      const sourceId = (event as ErrorEvent & { sourceId?: string }).sourceId;
      if (sourceId === "stage1-raster" || errorMessage.includes(config.rasterUrl)) {
        setRasterState("failed");
      }
      if (sourceId === "stage1-vector" || errorMessage.includes(config.martinUrl)) {
        setVectorState("failed");
      }
    });

    map.on("load", () => {
      setMapState("ready");
      map.addSource("stage1-vector", {
        type: "vector",
        tiles: [`${config.martinUrl}/stage1-synthetic/{z}/{x}/{y}`],
        minzoom: 0,
        maxzoom: 14,
      });
      map.addLayer({
        id: "stage1-raster",
        type: "raster",
        source: {
          type: "raster",
          tiles: [
            `${config.rasterUrl}/cog/tiles/WebMercatorQuad/{z}/{x}/{y}.png?artifact=stage1-quadrants-cog-v1`,
          ],
          tileSize: 256,
          bounds: [9.8, 36.7, 10.0, 36.9],
        },
        paint: { "raster-opacity": 0.55 },
      });
      map.addLayer({
        id: "stage1-polygons",
        type: "fill",
        source: "stage1-vector",
        "source-layer": "stage1-synthetic",
        filter: ["==", ["geometry-type"], "Polygon"],
        paint: { "fill-color": "#5d3fd3", "fill-opacity": 0.32 },
      });
      map.addLayer({
        id: "stage1-lines",
        type: "line",
        source: "stage1-vector",
        "source-layer": "stage1-synthetic",
        filter: ["==", ["geometry-type"], "LineString"],
        paint: { "line-color": "#bb2d3b", "line-width": 4 },
      });
      map.addLayer({
        id: "stage1-points",
        type: "circle",
        source: "stage1-vector",
        "source-layer": "stage1-synthetic",
        filter: ["==", ["geometry-type"], "Point"],
        paint: { "circle-color": "#0b7285", "circle-radius": 8, "circle-stroke-width": 2 },
      });
    });

    map.on("sourcedata", (event: MapSourceDataEvent) => {
      if (event.sourceId === "stage1-vector" && map.querySourceFeatures("stage1-vector").length > 0) {
        setVectorState("ready");
      }
      if (!event.isSourceLoaded) return;
      if (event.sourceId === "stage1-raster") setRasterState("ready");
    });

    map.on("render", () => {
      if (renderedVectorConfirmed) return;
      const renderedVectorFeatures = map.queryRenderedFeatures({
        layers: ["stage1-polygons", "stage1-lines", "stage1-points"],
      });
      if (renderedVectorFeatures.length > 0) {
        renderedVectorConfirmed = true;
        setVectorState("ready");
      }
    });

    return () => {
      map.remove();
      mapRef.current = null;
      delete window.__SMART_CAPEX_DIAGNOSTIC_MAP__;
    };
  }, [breakWorker]);

  return (
    <main
      className="diagnostic-shell"
      data-map-ready={mapState === "ready"}
      data-vector-ready={vectorState === "ready"}
      data-raster-ready={rasterState === "ready"}
      data-vector-state={vectorState}
      data-raster-state={rasterState}
    >
      <header>
        <p className="eyebrow">Development infrastructure only</p>
        <h1>Stage 1 geospatial diagnostic</h1>
        <p>{message}</p>
      </header>
      <section className="status-grid" aria-label="Pipeline status">
        <Status label="MapLibre canvas + worker" state={mapState} />
        <Status label="PostGIS → Martin → MVT" state={vectorState} />
        <Status label="S3 → secured TiTiler → raster" state={rasterState} />
      </section>
      <div ref={containerRef} className="map" data-testid="map-container" />
    </main>
  );
}

function diagnosticMessage(
  mapState: State,
  vectorState: State,
  rasterState: State,
  breakWorker: boolean,
): string {
  if (breakWorker || mapState === "failed") return "MapLibre worker failure injection detected";
  if (mapState === "pending") return "Initializing diagnostic infrastructure";
  if (vectorState === "ready" && rasterState === "ready") {
    return "Diagnostic vector and raster paths loaded";
  }
  if (vectorState === "failed" && rasterState === "ready") {
    return "Vector path unavailable; raster path ready";
  }
  if (vectorState === "ready" && rasterState === "failed") {
    return "Vector path ready; raster path unavailable";
  }
  if (vectorState === "failed" && rasterState === "failed") {
    return "Vector and raster paths unavailable";
  }
  return `Vector path ${vectorState}; raster path ${rasterState}`;
}

function Status({ label, state }: { label: string; state: State }) {
  return (
    <div className={`status status-${state}`}>
      <span>{label}</span>
      <strong>{state}</strong>
    </div>
  );
}
