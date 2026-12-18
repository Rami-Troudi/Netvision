import { beforeEach, describe, expect, it } from "vitest";

import { getRuntimeConfig } from "./config";

describe("runtime configuration", () => {
  beforeEach(() => {
    window.__SMART_CAPEX_CONFIG__ = undefined;
  });

  it("uses explicit runtime service URLs", () => {
    window.__SMART_CAPEX_CONFIG__ = {
      apiUrl: "/custom-api",
      martinUrl: "/custom-vector",
      rasterUrl: "/custom-raster",
      satelliteUrl: "/custom-satellite",
      diagnosticEnabled: true,
    };
    expect(getRuntimeConfig()).toMatchObject({
      apiUrl: "/custom-api",
      martinUrl: "/custom-vector",
      rasterUrl: "/custom-raster",
      satelliteUrl: "/custom-satellite",
      diagnosticEnabled: true,
    });
  });

  it("rejects cross-origin runtime service URLs", () => {
    window.__SMART_CAPEX_CONFIG__ = { apiUrl: "https://api.invalid" };
    expect(() => getRuntimeConfig()).toThrow("same-origin absolute path");
  });
});
