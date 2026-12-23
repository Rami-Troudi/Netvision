import { defineConfig } from "@playwright/test";

const browserArgs = process.env.PLAYWRIGHT_GPU === "1"
  ? [
      "--use-gl=angle",
      "--use-angle=gl",
      "--enable-gpu-rasterization",
      "--ignore-gpu-blocklist",
    ]
  : ["--enable-unsafe-swiftshader"]; // The maps need WebGL, also on a machine without a GPU.

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  retries: 0,
  workers: 1,
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:43173",
    browserName: "chromium",
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    headless: true,
    launchOptions: {
      args: browserArgs,
    },
  },
});
