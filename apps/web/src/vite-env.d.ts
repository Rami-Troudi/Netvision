/// <reference types="vite/client" />

declare module "maplibre-gl/dist/maplibre-gl-csp-worker.js?url" {
  const workerUrl: string;
  export default workerUrl;
}

interface Window {
  __NETVISION_MAP__?: import("maplibre-gl").Map;
}
