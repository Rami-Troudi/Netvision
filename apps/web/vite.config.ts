import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const serviceProxy = {
  "/api": "http://localhost:8000",
  "/tiles/vector": {
    target: "http://localhost:3000",
    rewrite: (path: string) => path.replace(/^\/tiles\/vector/, ""),
  },
  "/tiles/raster": {
    target: "http://localhost:8001",
    rewrite: (path: string) => path.replace(/^\/tiles\/raster/, ""),
  },
  "/tiles/satellite": {
    // Local development uses the same authenticated/cache-aware edge route as
    // the production-shaped stack. Set SATELLITE_EDGE_URL to opt into another
    // trusted edge; secrets never enter the browser bundle.
    target: process.env.SATELLITE_EDGE_URL ?? "http://127.0.0.1:43173",
    changeOrigin: true,
  },
};

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: serviceProxy,
  },
  preview: {
    proxy: serviceProxy,
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
});
