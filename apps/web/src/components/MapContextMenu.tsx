import { useEffect, useState, type MouseEvent as ReactMouseEvent } from "react";
import type { Map, MapMouseEvent } from "maplibre-gl";
import type { InteractionMode, WorkspaceGeometry } from "./SpatialToolRail";

interface MapContextMenuProps {
  map: Map | null;
  onModeChange: (mode: InteractionMode) => void;
  onGeometryCommitted: (geometry: WorkspaceGeometry) => void;
  onMessage: (message: string) => void;
}

export function MapContextMenu({ map, onModeChange, onGeometryCommitted, onMessage }: MapContextMenuProps) {
  const [menu, setMenu] = useState<{ x: number; y: number; longitude: number; latitude: number } | null>(null);
  useEffect(() => {
    if (!map) return;
    const open = (event: MapMouseEvent) => {
      event.preventDefault();
      setMenu({ x: event.point.x, y: event.point.y, longitude: event.lngLat.lng, latitude: event.lngLat.lat });
    };
    const close = () => setMenu(null);
    map.on("contextmenu", open);
    map.on("movestart", close);
    return () => { map.off("contextmenu", open); map.off("movestart", close); };
  }, [map]);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("keydown", close);
    return () => { window.removeEventListener("click", close); window.removeEventListener("keydown", close); };
  }, [menu]);
  if (!menu) return null;
  const coordinate: [number, number] = [menu.longitude, menu.latitude];
  const action = (callback: () => void) => (event: ReactMouseEvent) => { event.stopPropagation(); callback(); setMenu(null); };
  return <div className="map-context-menu" role="menu" style={{ left: menu.x, top: menu.y }} onPointerDown={(event) => event.stopPropagation()}>
    <button type="button" role="menuitem" onClick={action(() => { onModeChange("inspect"); onMessage("Mode inspection activé — cliquez sur l’évidence à examiner"); })}>Inspecter ici</button>
    <button type="button" role="menuitem" onClick={action(() => { void navigator.clipboard.writeText(`${menu.latitude.toFixed(6)}, ${menu.longitude.toFixed(6)}`); onMessage("Coordonnées copiées"); })}>Copier les coordonnées</button>
    <button type="button" role="menuitem" onClick={action(() => { map?.easeTo({ center: coordinate, duration: 250 }); })}>Centrer la carte ici</button>
    <button type="button" role="menuitem" onClick={action(() => { onModeChange("buffer"); onMessage("Outil tampon activé — cliquez pour placer le centre"); })}>Créer un tampon ici</button>
    <button type="button" role="menuitem" onClick={action(() => { onGeometryCommitted({ type: "Point", coordinates: coordinate }); onMessage("Point d’annotation ajouté"); })}>Ajouter un point d’annotation</button>
  </div>;
}
