import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_BASEMAP_STYLE_URL, getRuntimeConfig, isSelfHostedBasemap } from "./config";

describe("basemap runtime configuration", () => {
  afterEach(() => { delete window.__SMART_CAPEX_CONFIG__; });

  it("defaults to the OpenFreeMap Liberty style", () => {
    expect(getRuntimeConfig().basemapStyleUrl).toBe(DEFAULT_BASEMAP_STYLE_URL);
  });

  it("treats an unrendered nginx template placeholder as unset", () => {
    window.__SMART_CAPEX_CONFIG__ = { basemapStyleUrl: "${VITE_BASEMAP_STYLE_URL}" };
    expect(getRuntimeConfig().basemapStyleUrl).toBe(DEFAULT_BASEMAP_STYLE_URL);
  });

  it("accepts a self-hosted same-origin style", () => {
    window.__SMART_CAPEX_CONFIG__ = { basemapStyleUrl: "/basemap/style.json" };
    const { basemapStyleUrl } = getRuntimeConfig();
    expect(basemapStyleUrl).toBe("/basemap/style.json");
    expect(isSelfHostedBasemap(basemapStyleUrl)).toBe(true);
    expect(isSelfHostedBasemap(DEFAULT_BASEMAP_STYLE_URL)).toBe(false);
  });

  it("rejects protocol-relative and plain-http styles", () => {
    window.__SMART_CAPEX_CONFIG__ = { basemapStyleUrl: "//evil.example/style.json" };
    expect(() => getRuntimeConfig()).toThrow();
    window.__SMART_CAPEX_CONFIG__ = { basemapStyleUrl: "http://tiles.example/style.json" };
    expect(() => getRuntimeConfig()).toThrow();
  });
});
