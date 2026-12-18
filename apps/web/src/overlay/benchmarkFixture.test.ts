import { describe, expect, it } from "vitest";
import { generateTunisiaBenchmark, requestedBenchmarkSize } from "./benchmarkFixture";

describe("diagnostic GPU benchmark fixture", () => {
  it("accepts only governed benchmark sizes", () => {
    expect(requestedBenchmarkSize("?gpuBenchmark=100000")).toBe(100_000);
    expect(requestedBenchmarkSize("?gpuBenchmark=500000")).toBe(500_000);
    expect(requestedBenchmarkSize("?gpuBenchmark=1000000")).toBe(1_000_000);
    expect(requestedBenchmarkSize("?gpuBenchmark=123")).toBe(0);
  });

  it("builds deterministic binary positions inside Tunisia benchmark bounds", () => {
    const first = generateTunisiaBenchmark(100);
    const second = generateTunisiaBenchmark(100);
    expect(Array.from(first.attributes.getPosition.value)).toEqual(Array.from(second.attributes.getPosition.value));
    expect(first.length).toBe(100);
    for (let index = 0; index < first.length; index += 1) {
      expect(first.attributes.getPosition.value[index * 2]).toBeGreaterThanOrEqual(7.5);
      expect(first.attributes.getPosition.value[index * 2]).toBeLessThanOrEqual(11.6);
    }
  });
});
