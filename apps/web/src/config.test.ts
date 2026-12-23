import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_BASEMAP_STYLE_URL, getRuntimeConfig } from "./config";

describe("basemap runtime configuration", () => {
  afterEach(() => { delete window.__SMART_CAPEX_CONFIG__; });

  it("defaults to the OpenFreeMap Liberty style", () => {
    expect(getRuntimeConfig().basemapStyleUrl).toBe(DEFAULT_BASEMAP_STYLE_URL);
  });

  it("treats an unrendered nginx template placeholder as unset", () => {
    window.__SMART_CAPEX_CONFIG__ = { basemapStyleUrl: "${VITE_BASEMAP_STYLE_URL}" };
    expect(getRuntimeConfig().basemapStyleUrl).toBe(DEFAULT_BASEMAP_STYLE_URL);
  });

  it("rejects protocol-relative and plain-http styles", () => {
    window.__SMART_CAPEX_CONFIG__ = { basemapStyleUrl: "//evil.example/style.json" };
    expect(() => getRuntimeConfig()).toThrow();
    window.__SMART_CAPEX_CONFIG__ = { basemapStyleUrl: "http://tiles.example/style.json" };
    expect(() => getRuntimeConfig()).toThrow();
  });
});
