import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// The API, the map files and the satellite images come from `docker compose up`.
const target = process.env.NETVISION_URL ?? "http://127.0.0.1:43173";
const proxy = { "/api": target, "/map": target, "/satellite": target };

export default defineConfig({
  plugins: [react()],
  server: { proxy },
  preview: { proxy },
  test: { environment: "jsdom", include: ["src/**/*.test.ts"] },
});
