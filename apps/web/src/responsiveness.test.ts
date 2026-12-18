import { describe, expect, it } from "vitest";
import { performanceBudgetStatus, RESPONSIVENESS_BUDGETS } from "./responsiveness";

describe("local responsiveness budgets", () => {
  it("keeps the documented ideal and warning thresholds explicit", () => {
    expect(RESPONSIVENESS_BUDGETS).toEqual({ idealMs: 100, warningMs: 200, hardBlockMs: 1_000 });
    expect(performanceBudgetStatus(99)).toBe("PASS");
    expect(performanceBudgetStatus(200)).toBe("PASS");
    expect(performanceBudgetStatus(200.1)).toBe("WARN");
    expect(performanceBudgetStatus(null)).toBe("UNKNOWN");
  });
});
