// The 3D view: a tilted camera over the relief.
import type { Map as MapLibreMap } from "maplibre-gl";
import { tileFile } from "../map/basemaps";

const PITCH = 50;
const MAX_PITCH = 70;

/** Heights: the terrain and the shading each need a source of their own. */
export function addRelief(map: MapLibreMap, id: string) {
  if (!map.getSource(id)) map.addSource(id, { type: "raster-dem", url: tileFile("relief"), tileSize: 512, encoding: "terrarium" });
}

export class View3d {
  on = false;

  constructor(private readonly map: MapLibreMap) {}

  set(on: boolean, move = true) {
    const { map } = this;
    this.on = on;
    if (on) this.limit();
    if (move) {
      map.easeTo({ pitch: on ? PITCH : 0, duration: 700, essential: true });
      // The camera is flat again before it is locked.
      map.once("moveend", () => this.limit());
    } else this.limit();
    this.sync();
  }

  private limit() {
    const { map } = this;
    map.setMaxPitch(this.on ? MAX_PITCH : 0);
    [map.dragRotate, map.touchPitch].forEach((control) => (this.on ? control.enable() : control.disable()));
  }

  /** Also runs after a basemap change, which removes the relief. */
  sync() {
    if (!this.map.getLayer("anchor-lines")) return;
    if (this.on) {
      addRelief(this.map, "terrain");
      this.map.setTerrain({ source: "terrain" });
    } else if (this.map.getTerrain()) this.map.setTerrain(null);
  }
}
