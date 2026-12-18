import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEvidenceMetadata, type EvidenceMetadata } from "./useEvidenceMetadata";

const reactTestEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean };
reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const probe: { latest: EvidenceMetadata | null } = { latest: null };

function Probe({ onChange }: { onChange: (metadata: EvidenceMetadata) => void }) {
  const metadata = useEvidenceMetadata("/api");
  useEffect(() => { onChange(metadata); });
  return null;
}

const capture = (metadata: EvidenceMetadata) => { probe.latest = metadata; };

beforeEach(() => {
  probe.latest = null;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("useEvidenceMetadata", () => {
  it("loads each evidence descriptor and mirrors buildings into the ref", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/rasters")) return json({ rasters: [{ overlay_id: "ghsl-pop-2025" }] });
      return json({ status: "available", dataset_id: url });
    }));
    await act(async () => root.render(<Probe onChange={capture} />));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(probe.latest?.infrastructure?.dataset_id).toBe("/api/v1/evidence/sites");
    expect(probe.latest?.roads?.dataset_id).toBe("/api/v1/evidence/roads");
    expect(probe.latest?.populationDots?.dataset_id).toBe("/api/v1/evidence/population-dots");
    expect(probe.latest?.buildings?.status).toBe("available");
    expect(probe.latest?.buildingsRef.current?.status).toBe("available");
    expect(probe.latest?.rasterEvidenceState).toBe("ready");
    expect(probe.latest?.rasterEvidenceList).toHaveLength(1);
  });

  it("degrades to truthful unavailable descriptors when the API fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({}, 503)));
    await act(async () => root.render(<Probe onChange={capture} />));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(probe.latest?.infrastructure?.status).toBe("unavailable");
    expect(probe.latest?.roads?.deferred_reason).toBe("HTTP 503");
    expect(probe.latest?.buildings?.status).toBe("unavailable");
    expect(probe.latest?.buildingsRef.current).toBeNull();
    expect(probe.latest?.rasterEvidenceState).toBe("failed");
  });
});
