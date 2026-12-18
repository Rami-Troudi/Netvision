import { describe, expect, it } from "vitest";
import type { OverlayState, RasterEvidenceSummary, RoadEvidenceMetadata } from "../types/overlay";
import { deriveEffectiveOverlayStates } from "./effectiveStates";

const base = {
  overlayStates: {} as Record<string, OverlayState>,
  adminStates: { governorate: "ready", delegation: "pending", imada: "failed" } as const,
  rasterEvidenceState: "ready" as const,
  rasterEvidenceList: [] as RasterEvidenceSummary[],
  infrastructure: null,
  buildings: null,
  roads: null,
  populationDots: null,
};

describe("deriveEffectiveOverlayStates", () => {
  it("mirrors live admin source states", () => {
    const states = deriveEffectiveOverlayStates(base);
    expect(states["admin-governorates"].loadState).toBe("ready");
    expect(states["admin-delegations"].loadState).toBe("pending");
    expect(states["admin-imadas"].loadState).toBe("failed");
  });

  it("keeps unknown publication pending and never shows unpublished products", () => {
    const pending = deriveEffectiveOverlayStates({ ...base, overlayStates: { roads: { visible: true, opacity: 1, loadState: "rendered" } } });
    expect(pending.roads).toMatchObject({ visible: false, loadState: "pending" });
    const unavailable = deriveEffectiveOverlayStates({
      ...base,
      overlayStates: { roads: { visible: true, opacity: 1, loadState: "rendered" } },
      roads: { status: "unavailable" } as RoadEvidenceMetadata,
    });
    expect(unavailable.roads).toMatchObject({ visible: false, loadState: "unavailable" });
  });

  it("marks governed rasters unavailable until the server publishes them", () => {
    const states = deriveEffectiveOverlayStates({ ...base, rasterEvidenceList: [{ overlay_id: "ghsl-pop-2025", status: "deferred" } as RasterEvidenceSummary] });
    expect(states["ghsl-pop-2025"].loadState).toBe("unavailable");
    expect(deriveEffectiveOverlayStates({ ...base, rasterEvidenceState: "pending" })["ghsl-pop-2025"].loadState).toBe("pending");
  });
});
