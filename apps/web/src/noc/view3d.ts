// The 3D view: relief and buildings from the server, when it has them.
import { BUILDING_EXTRUSION_LAYER_ID, BUILDING_FILL_LAYER_ID, BUILDING_LINE_LAYER_ID, disableTerrain, enableTerrain, installBuildingExtrusionLayer, installBuildingLayers, syncBuildingLayersForMode, transitionTo2D, transitionTo3D } from "../map/threeD";
import type { ContextLayers } from "./contextLayers";
import { showLayer, type ConsoleHost } from "./host";

/** Buildings already drawn by the Plan basemap. */
const PLAN_BUILDINGS = ["building", "building-3d"];

export class View3d {
  on = false;

  constructor(private readonly host: ConsoleHost, private readonly context: ContextLayers) {}

  set(on: boolean, move = true) {
    this.on = on;
    if (move) (on ? transitionTo3D : transitionTo2D)(this.host.map);
    this.sync();
  }

  /** Also runs after a basemap change and when the Buildings layer is toggled. */
  sync() {
    const { host: { map, runtime }, context } = this;
    if (!map.getLayer("anchor-lines")) return;
    if (this.on && context.terrainAvailable) enableTerrain(map, runtime.rasterUrl);
    else if (map.getTerrain()) disableTerrain(map);

    const plan = Boolean(map.getLayer("building-3d"));
    // The Plan has its own 3D buildings; the other two basemaps have none.
    const wanted = context.buildingsAvailable && (context.state.buildings || (this.on && !plan));
    if (wanted && !map.getLayer(BUILDING_EXTRUSION_LAYER_ID)) {
      installBuildingLayers(map, runtime.martinUrl);
      installBuildingExtrusionLayer(map, runtime.martinUrl);
      map.setPaintProperty(BUILDING_FILL_LAYER_ID, "fill-color", "#8C8C8C");
      map.setPaintProperty(BUILDING_LINE_LAYER_ID, "line-color", "#595959");
      map.setPaintProperty(BUILDING_EXTRUSION_LAYER_ID, "fill-extrusion-color", "#BFBFBF");
      [BUILDING_FILL_LAYER_ID, BUILDING_LINE_LAYER_ID, BUILDING_EXTRUSION_LAYER_ID].forEach((id) => map.moveLayer(id, "anchor-lines"));
    }
    syncBuildingLayersForMode(map, this.on, wanted, context.state.opacity / 100);
    PLAN_BUILDINGS.forEach((id) => showLayer(map, id, !wanted));
  }
}
