import { memo, useEffect, useRef, useState } from "react";
import type { Map, MapGeoJSONFeature, MapMouseEvent } from "maplibre-gl";
import type { AdminLevel } from "../types/admin";
import { adminLevelFr, formatInsValue, insLabelFr, unitFr } from "../i18n";
import type { InsIndicator, InsValuesData } from "../types/overlay";

export interface HoverFeatureInfo {
  name: string;
  code: string;
  adminLevel?: AdminLevel;
  value?: number | null;
  indicator?: InsIndicator | null;
  point: { x: number; y: number };
}

interface MapTooltipProps {
  info: HoverFeatureInfo | null;
}

export const MapTooltip = memo(function MapTooltip({ info }: MapTooltipProps) {
  if (!info) return null;

  const { name, code, adminLevel, value, indicator, point } = info;

  // Calculate position with offset so cursor doesn't obscure content
  const offsetX = 16;
  const offsetY = 16;

  // Clamp within viewport
  const posX = Math.min(window.innerWidth - 220, Math.max(10, point.x + offsetX));
  const posY = Math.min(window.innerHeight - 100, Math.max(10, point.y + offsetY));

  return (
    <div
      className="map-hover-hud"
      style={{
        transform: `translate3d(${posX}px, ${posY}px, 0)`,
      }}
      aria-hidden="true"
    >
      <div className="hud-header">
        {adminLevel && <span className={`hud-level-badge level-${adminLevel}`}>{adminLevelFr(adminLevel)}</span>}
        <span className="hud-code">{code}</span>
      </div>
      <div className="hud-title">{name}</div>
      {indicator && value !== undefined && value !== null && (
        <div className="hud-metric-row">
          <span className="hud-metric-label">{insLabelFr(indicator.id, indicator.label)}:</span>
          <span className="hud-metric-value">
            {formatInsValue(value, indicator.id)} {unitFr(indicator.unit)}
          </span>
        </div>
      )}
    </div>
  );
});

const HOVER_LAYER_IDS = [
  "ins-governorate-fill",
  "ins-delegation-fill",
  "ins-imada-fill",
  "governorate-fill",
  "delegation-fill",
  "imada-fill",
];

export const MapTooltipController = memo(function MapTooltipController({
  map,
  activeInsData,
}: {
  map: Map | null;
  activeInsData: InsValuesData | null;
}) {
  const [info, setInfo] = useState<HoverFeatureInfo | null>(null);
  const activeInsDataRef = useRef(activeInsData);
  const frameRef = useRef<number | null>(null);
  const pendingEventRef = useRef<MapMouseEvent | null>(null);

  useEffect(() => {
    activeInsDataRef.current = activeInsData;
  }, [activeInsData]);

  useEffect(() => {
    if (!map) return;
    const availableLayers = HOVER_LAYER_IDS.filter((id) => map.getLayer(id));
    if (availableLayers.length === 0) return;

    const flush = () => {
      frameRef.current = null;
      const event = pendingEventRef.current;
      const feature = (event as (MapMouseEvent & { features?: MapGeoJSONFeature[] }) | null)?.features?.[0];
      if (!event || !feature) {
        setInfo(null);
        return;
      }
      const props = feature.properties ?? {};
      const code = String(props.code ?? "");
      const rawCode = code.startsWith("TN") ? code.slice(2) : code;
      const ins = activeInsDataRef.current;
      const value = ins && rawCode in ins.values ? ins.values[rawCode] : null;
      setInfo({
        name: String(props.name_fr ?? props.name ?? code),
        code,
        adminLevel: props.admin_level as AdminLevel | undefined,
        value,
        indicator: value === null ? null : ins?.indicator ?? null,
        point: { x: event.point.x, y: event.point.y },
      });
    };
    const onMove = (event: MapMouseEvent) => {
      pendingEventRef.current = event;
      if (frameRef.current === null) frameRef.current = requestAnimationFrame(flush);
    };
    const onLeave = () => {
      pendingEventRef.current = null;
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
      setInfo(null);
    };

    map.on("mousemove", availableLayers, onMove);
    map.on("mouseleave", availableLayers, onLeave);
    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      map.off("mousemove", availableLayers, onMove);
      map.off("mouseleave", availableLayers, onLeave);
    };
  }, [map]);

  return <MapTooltip info={info} />;
});
