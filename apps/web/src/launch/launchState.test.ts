import { describe, expect, it } from "vitest";
import {
  deriveLaunchPresentation,
  getActivity,
  getStagePresentation,
  type LaunchBootstrapStatus,
  type LaunchReadinessInput,
} from "./launchState";
import { BLOCKING_READINESS_TASKS, createInitialReadiness, readinessStatusFromLoadState, updateReadinessTask, type ClientReadiness } from "./readiness";

function status(overrides: Partial<LaunchBootstrapStatus> = {}): LaunchBootstrapStatus {
  return {
    state: "MATERIALIZING",
    ready: false,
    overall_progress: 0.42,
    current_stage: "PREPARING_ADMIN",
    stages: [],
    ...overrides,
  };
}

function input(overrides: Partial<LaunchReadinessInput> = {}): LaunchReadinessInput {
  return {
    status: status(),
    readiness: createInitialReadiness(),
    hasError: false,
    isEntering: false,
    ...overrides,
  };
}

function readyReadiness(): ClientReadiness {
  let current = createInitialReadiness();
  for (const task of BLOCKING_READINESS_TASKS) current = updateReadinessTask(current, task, "READY");
  return current;
}

describe("deriveLaunchPresentation", () => {
  it("uses indeterminate progress and generic language before status exists", () => {
    const snapshot = deriveLaunchPresentation(input({ status: null }));
    expect(snapshot.phase).toBe("boot");
    expect(snapshot.confirmedProgress).toBeNull();
    expect(snapshot.displayedProgress).toBeNull();
    expect(snapshot.activity.text).toBe("Préparation en cours…");
  });

  it("never displays more progress than the backend confirmed", () => {
    const snapshot = deriveLaunchPresentation(input({
      status: status({ overall_progress: 0.12 }),
    }));
    expect(snapshot.confirmedProgress).toBe(12);
    expect(snapshot.displayedProgress).toBeLessThanOrEqual(12);
  });

  it("does not fabricate progress when a stalled backend reports zero", () => {
    const snapshot = deriveLaunchPresentation(input({
      status: status({ overall_progress: 0 }),
    }));
    expect(snapshot.displayedProgress).toBe(0);
  });

  it("reflects authoritative progress when backend preparation regresses", () => {
    const snapshot = deriveLaunchPresentation(input({
      status: status({ overall_progress: 0.25 }),
    }));
    expect(snapshot.confirmedProgress).toBe(25);
    expect(snapshot.displayedProgress).toBe(0);
  });

  it("never rounds an unready 99.5% preparation report to 100%", () => {
    const snapshot = deriveLaunchPresentation(input({
      status: status({ ready: false, overall_progress: 0.995 }),
      readiness: readyReadiness(),
    }));
    expect(snapshot.confirmedProgress).toBe(99);
    expect(snapshot.displayedProgress).toBe(99);
    expect(snapshot.canEnter).toBe(false);
  });

  it("caps a malformed unready backend 100% report below readiness", () => {
    const snapshot = deriveLaunchPresentation(input({
      status: status({ state: "MATERIALIZING", ready: false, overall_progress: 1 }),
      readiness: readyReadiness(),
    }));
    expect(snapshot.confirmedProgress).toBe(99);
    expect(snapshot.displayedProgress).toBe(99);
    expect(snapshot.phase).toBe("loading");
  });

  it("treats malformed progress as indeterminate", () => {
    const snapshot = deriveLaunchPresentation(input({
      status: status({ overall_progress: Number.NaN }),
    }));
    expect(snapshot.confirmedProgress).toBeNull();
    expect(snapshot.displayedProgress).toBeNull();
  });

  it("holds backend-ready progress below 100 while the map is pending", () => {
    const snapshot = deriveLaunchPresentation(input({
      status: status({ state: "READY", ready: true, overall_progress: 1 }),
      readiness: createInitialReadiness(),
    }));
    expect(snapshot.displayedProgress).toBe(0);
    expect(snapshot.stage.label).toContain("Moteur cartographique");
    expect(snapshot.canEnter).toBe(false);
  });

  it("does not enter when only the map is ready", () => {
    const snapshot = deriveLaunchPresentation(input({
      readiness: readyReadiness(),
    }));
    expect(snapshot.phase).toBe("loading");
    expect(snapshot.canEnter).toBe(false);
  });

  it("requires the first usable frame and settled main thread independently", () => {
    let readiness = readyReadiness();
    readiness = updateReadinessTask(readiness, "FIRST_USABLE_FRAME", "PENDING", "Initial network tiles still settling");
    readiness = updateReadinessTask(readiness, "MAIN_THREAD_SETTLED", "PENDING", "Final scheduling check pending");
    const beforeFrame = deriveLaunchPresentation(input({
      status: status({ state: "READY", ready: true, overall_progress: 1 }),
      readiness,
    }));
    expect(beforeFrame.canEnter).toBe(false);

    readiness = updateReadinessTask(readiness, "FIRST_USABLE_FRAME", "READY");
    const beforeSettled = deriveLaunchPresentation(input({
      status: status({ state: "READY", ready: true, overall_progress: 1 }),
      readiness,
    }));
    expect(beforeSettled.canEnter).toBe(false);

    readiness = updateReadinessTask(readiness, "MAIN_THREAD_SETTLED", "READY");
    const complete = deriveLaunchPresentation(input({
      status: status({ state: "READY", ready: true, overall_progress: 1 }),
      readiness,
    }));
    expect(complete.canEnter).toBe(true);
  });

  it("does not let optional failures block automatic entry", () => {
    let readiness = readyReadiness();
    readiness = updateReadinessTask(readiness, "OPTIONAL_LAYER_METADATA", "FAILED_OPTIONAL", "WorldCover deferred");
    readiness = updateReadinessTask(readiness, "OPTIONAL_SATELLITE", "FAILED_OPTIONAL", "Satellite on demand");
    const snapshot = deriveLaunchPresentation(input({
      status: status({ state: "READY", ready: true, overall_progress: 1 }),
      readiness,
    }));
    expect(snapshot.phase).toBe("ready");
    expect(snapshot.canEnter).toBe(true);
  });

  it("treats either initial network source as a real blocking gate", () => {
    let readiness = readyReadiness();
    readiness = updateReadinessTask(readiness, "NETWORK_CLUSTER_SOURCE", "LOADING", "cluster source pending");
    expect(deriveLaunchPresentation(input({
      status: status({ state: "READY", ready: true, overall_progress: 1 }),
      readiness,
    })).canEnter).toBe(false);
    readiness = updateReadinessTask(readiness, "NETWORK_CLUSTER_SOURCE", "READY");
    readiness = updateReadinessTask(readiness, "NETWORK_RAW_SOURCE", "LOADING", "raw source pending");
    expect(deriveLaunchPresentation(input({
      status: status({ state: "READY", ready: true, overall_progress: 1 }),
      readiness,
    })).canEnter).toBe(false);
  });

  it("cannot enter while the actual critical context is unresolved", () => {
    let readiness = readyReadiness();
    readiness = updateReadinessTask(readiness, "CRITICAL_CONTEXT", readinessStatusFromLoadState("loading"), "Basemap context pending");
    expect(deriveLaunchPresentation(input({
      status: status({ state: "READY", ready: true, overall_progress: 1 }),
      readiness,
    })).canEnter).toBe(false);

    readiness = updateReadinessTask(readiness, "CRITICAL_CONTEXT", readinessStatusFromLoadState("failed"), "Basemap context failed");
    const failed = deriveLaunchPresentation(input({
      status: status({ state: "READY", ready: true, overall_progress: 1 }),
      readiness,
    }));
    expect(failed.canEnter).toBe(false);
    expect(failed.phase).toBe("error");
  });

  it("reports READY as soon as both real gates are ready", () => {
    const snapshot = deriveLaunchPresentation(input({
      status: status({ state: "READY", ready: true, overall_progress: 1 }),
      readiness: readyReadiness(),
    }));
    expect(snapshot.phase).toBe("ready");
    expect(snapshot.systemStatus).toBe("ready");
    expect(snapshot.displayedProgress).toBe(100);
    expect(snapshot.activity.status).toBe("completed");
    expect(snapshot.canEnter).toBe(true);
  });

  it("makes entering subordinate to truthful readiness", () => {
    const snapshot = deriveLaunchPresentation(input({
      status: status({ state: "READY", ready: true, overall_progress: 1 }),
      readiness: readyReadiness(),
      isEntering: true,
    }));
    expect(snapshot.phase).toBe("entering");
    expect(snapshot.canEnter).toBe(true);
  });

  it.each(["FAILED", "DEGRADED"])("lets a usable map open when backend preparation is %s", (stateName) => {
    const snapshot = deriveLaunchPresentation(input({
      status: status({ state: stateName, ready: false }),
      readiness: readyReadiness(),
    }));
    expect(snapshot.phase).not.toBe("error");
    expect(snapshot.canEnter).toBe(true);
  });

  it.each(["FAILED", "DEGRADED"])("keeps loading while the client is not ready and backend preparation is %s", (stateName) => {
    const snapshot = deriveLaunchPresentation(input({
      status: status({ state: stateName, ready: false }),
    }));
    expect(snapshot.phase).toBe("loading");
    expect(snapshot.canEnter).toBe(false);
  });

  it("fails closed for a visual error", () => {
    const snapshot = deriveLaunchPresentation(input({ hasError: true }));
    expect(snapshot.phase).toBe("error");
    expect(snapshot.canEnter).toBe(false);
  });

});

describe("authoritative stage and activity mapping", () => {
  it.each([
    ["VERIFYING_CONNECTIONS", "Connexion", "Connexion"],
    ["PREPARING_ADMIN", "données territoriales", "limites administratives"],
    ["PREPARING_INS", "données territoriales", "données démographiques"],
    ["PREPARING_COPERNICUS_DEM", "Couches cartographiques", "données de relief"],
    ["PREPARING_RASTER_TILES", "Couches cartographiques", "couches cartographiques"],
  ])("maps %s without time-based claims", (stageName, heading, activity) => {
    const current = status({ current_stage: stageName });
    expect(getStagePresentation(current, createInitialReadiness()).label).toContain(heading);
    expect(getActivity(current, createInitialReadiness()).text).toContain(activity);
  });

  it("uses the structured running stage when current_stage is absent", () => {
    const current = status({
      current_stage: "",
      stages: [{ name: "admin_units", label: "Administrative units", status: "running", progress: 0.2 }],
    });
    expect(getActivity(current, createInitialReadiness()).text).toContain("limites administratives");
  });

  it("uses generic language for an unknown stage", () => {
    const current = status({ current_stage: "UNRECOGNIZED_WORK" });
    expect(getActivity(current, createInitialReadiness()).text).toBe("Préparation en cours…");
  });
});
