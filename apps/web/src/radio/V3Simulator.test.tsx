import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { V3Simulator } from "./V3Simulator";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => vi.unstubAllGlobals());

it("does not show the result of an action that is no longer the one chosen", async () => {
  let answer: (response: unknown) => void = () => undefined;
  vi.stubGlobal("fetch", vi.fn((url: string) => (url.includes("/simulate")
    ? new Promise((resolve) => { answer = resolve; })
    : Promise.reject(new Error("no action list")))));
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(<V3Simulator apiUrl="/api" cellKey="A-S1-L800" technology="4G" suggested={["downtilt"]} />));

  await act(async () => container.querySelector<HTMLButtonElement>(".radio-primary")!.click());
  const select = container.querySelector("select")!;
  await act(async () => {
    select.value = "neighbour_offload";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => answer({ ok: true, json: async () => ({
    method: "learned", action_id: "downtilt", target: "A-S1-L800", validated: false, error_points: null, busy_hour: true, notes: [], warnings: [],
    cells: [{ cell_key: "A-S1-L800", role: "target", prb_before: 90, prb_after: null, prb_after_range: [86, 88] }],
  }) }));

  expect(select.value).toBe("neighbour_offload");
  expect(container.querySelector("[data-testid=v3-learned-result]")).toBeNull();
  await act(async () => root.unmount());
});
