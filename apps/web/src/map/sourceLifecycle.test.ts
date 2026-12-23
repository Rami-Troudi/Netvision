import type { Map } from "maplibre-gl";
import { describe, expect, it, vi } from "vitest";
import type { AdminLevel } from "../types/admin";
import type { LoadState } from "../types/overlay";
import { registerSourceLifecycle, type SourceLifecycleContext } from "./sourceLifecycle";

function setup() {
  const handlers: Record<string, (event: unknown) => void> = {};
  const map = {
    on: (type: string, handler: (event: unknown) => void) => { handlers[type] = handler; },
    getStyle: () => ({ layers: [{ id: "tunisia-mask-fill" }, { id: "anchor-ins-thematic" }] }),
  } as unknown as Map;
  let mask: LoadState = "loading";
  let admin: Record<AdminLevel, LoadState> = { governorate: "unavailable", delegation: "pending", imada: "failed" };
  const setMapState = vi.fn();
  registerSourceLifecycle(map, {
    rasterSourceIds: { current: {} },
    satelliteSourceId: { current: null },
    satellitePreflightOk: { current: false },
    setContextState: vi.fn(),
    setOverlayStates: vi.fn(),
    setMessage: vi.fn(),
    setSatelliteState: vi.fn(),
    setMaskState: (next) => { mask = typeof next === "function" ? next(mask) : next; },
    setMapState,
    setAdminStates: (next) => { admin = typeof next === "function" ? next(admin) : next; },
  } satisfies SourceLifecycleContext);
  return { handlers, setMapState, mask: () => mask, admin: () => admin };
}

const maskLoaded = { sourceId: "tunisia-mask", isSourceLoaded: true };
const maskError = { sourceId: "tunisia-mask", error: new Error("AJAXError: 500") };

describe("national mask on a server without administrative data", () => {
  it("ends in the same state whichever event comes last, and never fails the map", () => {
    for (const order of [["error", "sourcedata"], ["sourcedata", "error"]]) {
      const { handlers, setMapState, mask } = setup();
      for (const type of order) handlers[type](type === "error" ? maskError : maskLoaded);
      expect(mask()).toBe("unavailable");
      expect(setMapState).not.toHaveBeenCalled();
    }
  });

  it("is ready when the mask loads", () => {
    const { handlers, mask } = setup();
    handlers.sourcedata(maskLoaded);
    expect(mask()).toBe("ready");
  });
});

it("does not call an area layer without data ready when its empty tiles load", () => {
  const { handlers, admin } = setup();
  for (const level of ["governorate", "delegation", "imada"]) {
    handlers.sourcedata({ sourceId: `stage2-${level}`, isSourceLoaded: true });
  }
  expect(admin()).toEqual({ governorate: "unavailable", delegation: "ready", imada: "failed" });
});
