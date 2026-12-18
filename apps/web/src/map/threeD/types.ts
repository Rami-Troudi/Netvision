export type ViewMode2D3D = "2d" | "3d";

export interface TerrainConfig {
  sourceId: string;
  tileUrl: string;
  tileSize?: number;
  maxzoom?: number;
  encoding?: "mapbox" | "terrarium";
  exaggeration?: number;
}

export interface Building3DConfig {
  sourceId: string;
  sourceLayer: string;
  layerId: string;
  minzoom?: number;
  maxzoom?: number;
  color?: string;
  baseOpacity?: number;
}

export interface Camera3DTransitionOptions {
  pitch?: number;
  bearing?: number;
  duration?: number;
}
