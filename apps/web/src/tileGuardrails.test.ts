import { describe, expect, it } from "vitest";
import { classifyTileWeight, TILE_WEIGHT_GUARDRAILS } from "./tileGuardrails";

describe("tile weight guardrails", () => {
  it("flags pathological compressed payloads and feature counts", () => {
    expect(classifyTileWeight({ compressedBytes: TILE_WEIGHT_GUARDRAILS.compressedBytesWarning + 1 })).toBe("HEAVY");
    expect(classifyTileWeight({ featureCount: TILE_WEIGHT_GUARDRAILS.featureCountWarning + 1 })).toBe("HEAVY");
    expect(classifyTileWeight({ compressedBytes: 1_024, featureCount: 12 })).toBe("OK");
    expect(classifyTileWeight({})).toBe("UNKNOWN");
  });
});
