import { describe, expect, it } from "vitest";

import { SATELLITE_PREFLIGHT_TTL_MS, readSatellitePreflight, writeSatellitePreflight } from "./satellitePreflight";

describe("satellite preflight session cache", () => {
  it("reuses only a credible, unexpired image verification for the same route", () => {
    const now = 1_000;
    writeSatellitePreflight({
      url: "/tiles/satellite",
      verifiedAt: now,
      contentType: "image/jpeg",
      payloadBytes: 16_384,
    });

    expect(readSatellitePreflight("/tiles/satellite", now + SATELLITE_PREFLIGHT_TTL_MS - 1)).not.toBeNull();
    expect(readSatellitePreflight("/another-route", now + 1)).toBeNull();
  });
});
