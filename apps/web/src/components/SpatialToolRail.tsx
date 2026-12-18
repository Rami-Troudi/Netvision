import { useCallback, useEffect, useRef, useState } from "react";
import type { Map, MapMouseEvent } from "maplibre-gl";
import {
  circlePolygon,
  formatArea,
  formatDistance,
  pathDistanceMeters,
  polygonAreaSquareMeters,
  type LngLat,
} from "../map/spatialMath";
import { IconChevronDown, IconClose } from "./icons";

export type InteractionMode =
  | "navigate"
  | "inspect"
  | "distance"
  | "area"
  | "buffer"
  | "select-rectangle"
  | "select-polygon"
  | "select-radius"
  | "draw";

export type WorkspaceGeometry = {
  type: "LineString" | "Polygon" | "Point";
  coordinates: LngLat[] | LngLat[][] | LngLat;
};

interface SpatialToolRailProps {
  map: Map | null;
  mode: InteractionMode;
  onModeChange: (mode: InteractionMode) => void;
  onGeometryCommitted?: (geometry: WorkspaceGeometry) => void;
  geometries?: WorkspaceGeometry[];
  onClearGeometries?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  isOpen?: boolean;
  onToggle?: () => void;
  onClose?: () => void;
}

function geometryFeature(geometry: WorkspaceGeometry): GeoJSON.Feature {
  return { type: "Feature", properties: { workspace: true }, geometry: geometry as GeoJSON.Geometry };
}

function asFeatureCollection(points: LngLat[], mode: InteractionMode, radiusMeters: number) {
  const features: GeoJSON.Feature[] = points.map((coordinates) => ({
    type: "Feature",
    properties: {},
    geometry: { type: "Point", coordinates },
  }));
  if (mode === "distance" && points.length > 1) {
    features.unshift({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: points } });
  }
  if ((mode === "area" || mode === "select-polygon") && points.length > 2) {
    features.unshift({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [[...points, points[0]]] },
    });
  }
  if ((mode === "buffer" || mode === "select-radius") && points.length > 0) {
    features.unshift({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [circlePolygon(points[0], radiusMeters)] },
    });
  }
  if (mode === "select-rectangle" && points.length > 1) {
    const [a, b] = points;
    features.unshift({
      type: "Feature",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [a[0], a[1]],
            [b[0], a[1]],
            [b[0], b[1]],
            [a[0], b[1]],
            [a[0], a[1]],
          ],
        ],
      },
    });
  }
  return { type: "FeatureCollection", features } as GeoJSON.FeatureCollection;
}

const TOOL_DESCRIPTIONS: Record<InteractionMode, string> = {
  navigate: "Navigation",
  inspect: "Inspection",
  distance: "Mesure de distance",
  area: "Mesure de surface",
  buffer: "Zone tampon / Rayon",
  "select-rectangle": "Sélection rectangulaire",
  "select-polygon": "Sélection polygonale",
  "select-radius": "Sélection par rayon",
  draw: "Dessin d’annotation",
};

export function SpatialToolRail({
  map,
  mode,
  onModeChange,
  onGeometryCommitted,
  geometries = [],
  onClearGeometries,
  onUndo,
  onRedo,
  canUndo = false,
  canRedo = false,
  isOpen: controlledIsOpen,
  onToggle: controlledOnToggle,
  onClose: controlledOnClose,
}: SpatialToolRailProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const isOpen = controlledIsOpen !== undefined ? controlledIsOpen : internalOpen;
  const toggle = controlledOnToggle ?? (() => setInternalOpen((prev) => !prev));
  const handleClose = useCallback(() => { if (controlledOnClose) controlledOnClose(); else setInternalOpen(false); }, [controlledOnClose]);


  const [points, setPoints] = useState<LngLat[]>([]);
  const [radiusMeters, setRadiusMeters] = useState(500);
  const pointsRef = useRef(points);

  useEffect(() => {
    pointsRef.current = points;
  }, [points]);

  useEffect(() => {
    if (!map) return;
    const sourceId = "workspace-tools";
    if (!map.getSource(sourceId)) {
      map.addSource(sourceId, { type: "geojson", data: asFeatureCollection([], "navigate", 500) });
    }
    if (!map.getLayer("workspace-tools-fill")) {
      map.addLayer({
        id: "workspace-tools-fill",
        type: "fill",
        source: sourceId,
        paint: { "fill-color": "#f16e00", "fill-opacity": 0.14 },
      });
    }
    if (!map.getLayer("workspace-tools-line")) {
      map.addLayer({
        id: "workspace-tools-line",
        type: "line",
        source: sourceId,
        paint: { "line-color": "#c2410c", "line-width": 2.5, "line-dasharray": [2, 1] },
      });
    }
    if (!map.getLayer("workspace-tools-point")) {
      map.addLayer({
        id: "workspace-tools-point",
        type: "circle",
        source: sourceId,
        paint: {
          "circle-radius": 5,
          "circle-color": "#f16e00",
          "circle-stroke-color": "#fff",
          "circle-stroke-width": 2,
        },
      });
    }
    return () => {
      for (const layer of ["workspace-tools-point", "workspace-tools-line", "workspace-tools-fill"]) {
        if (map.getLayer(layer)) map.removeLayer(layer);
      }
      if (map.getSource(sourceId)) map.removeSource(sourceId);
    };
  }, [map]);

  useEffect(() => {
    if (!map) return;
    const source = map.getSource("workspace-tools") as import("maplibre-gl").GeoJSONSource | undefined;
    const active = asFeatureCollection(points, mode, radiusMeters);
    source?.setData({ ...active, features: [...geometries.map(geometryFeature), ...active.features] });
  }, [geometries, map, mode, points, radiusMeters]);

  useEffect(() => {
    if (!map || mode === "navigate" || mode === "inspect") return;
    const onClick = (event: MapMouseEvent) => {
      const next = [...pointsRef.current, [event.lngLat.lng, event.lngLat.lat] as LngLat];
      const capped =
        mode === "buffer" || mode === "select-radius" || mode === "draw"
          ? next.slice(0, 1)
          : mode === "select-rectangle"
          ? next.slice(0, 2)
          : next;
      setPoints(capped);
      if (mode === "draw") onGeometryCommitted?.({ type: "Point", coordinates: capped[0] });
      if (mode === "buffer" || mode === "select-radius") {
        onGeometryCommitted?.({ type: "Polygon", coordinates: [circlePolygon(capped[0], radiusMeters)] });
      }
      if (mode === "select-rectangle" && capped.length === 2) {
        const data = asFeatureCollection(capped, mode, radiusMeters).features[0].geometry as GeoJSON.Polygon;
        onGeometryCommitted?.({ type: "Polygon", coordinates: data.coordinates as LngLat[][] });
      }
    };
    const finish = (event: MapMouseEvent) => {
      event.preventDefault();
      const current = pointsRef.current;
      if (mode === "distance" && current.length > 1) {
        onGeometryCommitted?.({ type: "LineString", coordinates: current });
      }
      if ((mode === "area" || mode === "select-polygon") && current.length > 2) {
        onGeometryCommitted?.({ type: "Polygon", coordinates: [[...current, current[0]]] });
      }
    };
    map.on("click", onClick);
    map.on("dblclick", finish);
    return () => {
      map.off("click", onClick);
      map.off("dblclick", finish);
    };
  }, [map, mode, onGeometryCommitted, radiusMeters]);

  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (isOpen) {
        handleClose();
      } else if (mode !== "navigate") {
        setPoints([]);
        onModeChange("navigate");
      }
    };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [handleClose, isOpen, mode, onModeChange]);

  const selectTool = (toolId: InteractionMode) => {
    setPoints([]);
    onModeChange(toolId);
    handleClose();
  };

  const cancelActiveTool = () => {
    setPoints([]);
    onModeChange("navigate");
  };

  const result =
    mode === "distance" && points.length > 1
      ? formatDistance(pathDistanceMeters(points))
      : mode === "area" && points.length > 2
      ? formatArea(polygonAreaSquareMeters(points))
      : null;

  const isToolActive = mode !== "navigate";

  return (
    <div className="spatial-tool-container" role="toolbar" aria-label="Outils cartographiques">
      {/* Compact Main Tool Launcher */}
      {!isToolActive ? (
        <div className="spatial-tool-launcher-box">
          <button
            type="button"
            className={`spatial-launcher-btn ${isOpen ? "active" : ""}`}
            onClick={toggle}
            aria-expanded={isOpen}
            aria-haspopup="menu"
            aria-label="Outils d’analyse spatiale"
            title="Outils cartographiques"
          >
            <span className="launcher-text">Outils</span>
            <IconChevronDown size={12} className={`dropdown-chevron ${isOpen ? "rotated" : ""}`} />
          </button>

          {isOpen && (
            <div className="spatial-tool-dropdown" role="menu" aria-label="Menu des outils spatiaux">
              {/* Category 1: Selection */}
              <button type="button" className="tool-dropdown-item tool-inspect-item" role="menuitem" onClick={() => selectTool("inspect")}>
                <span className="tool-item-icon" aria-hidden="true">Inspect</span>
                <span>Inspecter les données</span>
              </button>

              <div className="tool-menu-group">
                <div className="tool-group-header">Sélection</div>
                <button
                  type="button"
                  className="tool-dropdown-item"
                  role="menuitem"
                  onClick={() => selectTool("select-rectangle")}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true" className="tool-item-icon">
                    <path d="M4 5h16v14H4z" fill="none" stroke="currentColor" strokeWidth="1.8" />
                  </svg>
                  <span>Rectangle</span>
                </button>
                <button
                  type="button"
                  className="tool-dropdown-item"
                  role="menuitem"
                  onClick={() => selectTool("select-polygon")}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true" className="tool-item-icon">
                    <path d="M4 17L7 5l11-1 2 12-8 4z" fill="none" stroke="currentColor" strokeWidth="1.8" />
                  </svg>
                  <span>Polygone</span>
                </button>
                <button
                  type="button"
                  className="tool-dropdown-item"
                  role="menuitem"
                  onClick={() => selectTool("select-radius")}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true" className="tool-item-icon">
                    <path d="M12 4a8 8 0 110 16 8 8 0 010-16z" fill="none" stroke="currentColor" strokeWidth="1.8" />
                  </svg>
                  <span>Rayon</span>
                </button>
              </div>

              {/* Category 2: Measurement */}
              <div className="tool-menu-group">
                <div className="tool-group-header">Mesurer</div>
                <button
                  type="button"
                  className="tool-dropdown-item"
                  role="menuitem"
                  onClick={() => selectTool("distance")}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true" className="tool-item-icon">
                    <path d="M3 18L18 3m-12 1l3 3m6 6l3 3" fill="none" stroke="currentColor" strokeWidth="1.8" />
                  </svg>
                  <span>Distance</span>
                </button>
                <button
                  type="button"
                  className="tool-dropdown-item"
                  role="menuitem"
                  onClick={() => selectTool("area")}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true" className="tool-item-icon">
                    <path d="M4 18l2-12 11-2 3 13-16 1z" fill="none" stroke="currentColor" strokeWidth="1.8" />
                  </svg>
                  <span>Surface</span>
                </button>
                <button
                  type="button"
                  className="tool-dropdown-item"
                  role="menuitem"
                  onClick={() => selectTool("buffer")}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true" className="tool-item-icon">
                    <path d="M12 4a8 8 0 100 16 8 8 0 000-16zm0 5a3 3 0 110 6 3 3 0 010-6z" fill="none" stroke="currentColor" strokeWidth="1.8" />
                  </svg>
                  <span>Rayon / Tampon</span>
                </button>
              </div>

              {/* Category 3: Drawing / AOI */}
              <div className="tool-menu-group">
                <div className="tool-group-header">Annotation</div>
                <button
                  type="button"
                  className="tool-dropdown-item"
                  role="menuitem"
                  onClick={() => selectTool("draw")}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true" className="tool-item-icon">
                    <path d="M4 20l4-1 11-11-3-3L5 16l-1 4z" fill="none" stroke="currentColor" strokeWidth="1.8" />
                  </svg>
                  <span>Point</span>
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        /* Contextual Active Bar (Only shown while a tool is active) */
        <div className="spatial-active-toolbar" role="region" aria-label="Outil actif">
          <span className="active-tool-badge">{TOOL_DESCRIPTIONS[mode]}</span>

          {(mode === "buffer" || mode === "select-radius") && (
            <select
              aria-label="Rayon de sélection"
              className="spatial-radius-select"
              value={radiusMeters}
              onChange={(e) => setRadiusMeters(Number(e.target.value))}
            >
              {[100, 250, 500, 1000, 2000, 5000].map((r) => (
                <option key={r} value={r}>
                  {r >= 1000 ? `${r / 1000} km` : `${r} m`}
                </option>
              ))}
            </select>
          )}

          {result && <output className="spatial-measurement-output" aria-live="polite">{result}</output>}

          {/* Undo/Redo/Clear: ONLY shown when geometries exist or can undo/redo */}
          {canUndo && (
            <button
              type="button"
              className="spatial-context-btn"
              aria-label="Annuler"
              title="Annuler"
              onClick={onUndo}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" className="tool-item-icon">
                <path d="M9 7L4 12l5 5m-5-5h9a6 6 0 016 6" fill="none" stroke="currentColor" strokeWidth="1.8" />
              </svg>
            </button>
          )}

          {canRedo && (
            <button
              type="button"
              className="spatial-context-btn"
              aria-label="Rétablir"
              title="Rétablir"
              onClick={onRedo}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" className="tool-item-icon">
                <path d="M15 7l5 5-5 5m5-5h-9a6 6 0 00-6 6" fill="none" stroke="currentColor" strokeWidth="1.8" />
              </svg>
            </button>
          )}

          {geometries.length > 0 && onClearGeometries && (
            <button
              type="button"
              className="spatial-context-btn"
              aria-label="Effacer les géométries"
              title="Effacer"
              onClick={onClearGeometries}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" className="tool-item-icon">
                <path d="M5 7h14M9 7V4h6v3m-8 0l1 13h8l1-13" fill="none" stroke="currentColor" strokeWidth="1.8" />
              </svg>
            </button>
          )}

          <button
            type="button"
            className="spatial-close-tool-btn"
            onClick={cancelActiveTool}
            aria-label="Quitter l’outil"
            title="Quitter l’outil (Échap)"
          >
            <IconClose size={12} />
            <span>Quitter</span>
          </button>
        </div>
      )}
    </div>
  );
}
