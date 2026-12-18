import { describe, expect, it } from "vitest";
import { bearingDegrees, circlePolygon, distanceMeters, pathDistanceMeters, polygonAreaSquareMeters } from "./spatialMath";

describe("spatial map tools", () => {
  it("measures geodesic distance and bearing", () => {
    const tunis: [number, number] = [10.1815, 36.8065];
    const sfax: [number, number] = [10.7603, 34.7406];
    expect(distanceMeters(tunis, sfax)).toBeGreaterThan(230_000);
    expect(distanceMeters(tunis, sfax)).toBeLessThan(240_000);
    expect(pathDistanceMeters([tunis, sfax])).toBe(distanceMeters(tunis, sfax));
    expect(bearingDegrees(tunis, sfax)).toBeGreaterThan(160);
  });

  it("measures polygon area and creates a closed metric buffer", () => {
    const square: Array<[number, number]> = [[10, 36], [10.01, 36], [10.01, 36.01], [10, 36.01]];
    expect(polygonAreaSquareMeters(square)).toBeGreaterThan(990_000);
    const circle = circlePolygon([10, 36], 500, 32);
    expect(circle).toHaveLength(33);
    expect(circle[0]).toEqual(circle.at(-1));
    expect(distanceMeters([10, 36], circle[0])).toBeCloseTo(500, 0);
  });
});
