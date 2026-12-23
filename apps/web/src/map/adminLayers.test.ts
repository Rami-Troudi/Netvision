import { afterEach, describe, expect, it, vi } from "vitest";
import { deriveAdminState, probeAdminSource } from "./adminLayers";

afterEach(() => vi.unstubAllGlobals());

describe("state of the administrative layers", () => {
  const probe = (answer: () => Promise<Response>) => {
    vi.stubGlobal("fetch", vi.fn(answer));
    return probeAdminSource("/tiles", "governorate");
  };

  it("tells a server without boundaries from a broken one", async () => {
    expect(await probe(async () => new Response(null, { status: 204 }))).toBe("unavailable");
    expect(await probe(async () => new Response(new Uint8Array(100)))).toBe("ready");
    expect(await probe(async () => new Response("down", { status: 503 }))).toBe("failed");
    expect(await probe(async () => { throw new TypeError("offline"); })).toBe("failed");
  });

  it("shows a failure before missing data", () => {
    expect(deriveAdminState({ governorate: "ready", delegation: "unavailable", imada: "failed" })).toBe("failed");
    expect(deriveAdminState({ governorate: "ready", delegation: "unavailable", imada: "ready" })).toBe("unavailable");
  });
});
