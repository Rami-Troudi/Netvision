import { describe, expect, it } from "vitest";
import { isFrameBudgetViolation, TARGET_MIN_FPS } from "./mapPerformance";

describe("map frame budget", () => {
  it("uses 40 FPS as the minimum supported target", () => {
    expect(TARGET_MIN_FPS).toBe(40);
    expect(isFrameBudgetViolation(39.99)).toBe(true);
    expect(isFrameBudgetViolation(40)).toBe(false);
    expect(isFrameBudgetViolation(60)).toBe(false);
  });
});
