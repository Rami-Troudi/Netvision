import type { LoadState } from "../types/overlay";

export const READINESS_TASKS = [
  "MAP_ENGINE",
  "BASEMAP_STYLE",
  "INITIAL_BASEMAP_VIEWPORT",
  "TUNISIA_MASK",
  "DECK_RUNTIME",
  "NETWORK_DATA",
  "NETWORK_CLUSTER_SOURCE",
  "NETWORK_RAW_SOURCE",
  "INITIAL_NETWORK_COVERAGE",
  "CRITICAL_CONTEXT",
  "FIRST_USABLE_FRAME",
  "MAIN_THREAD_SETTLED",
  "OPTIONAL_LAYER_METADATA",
  "OPTIONAL_SATELLITE",
] as const;

export type ReadinessTaskName = (typeof READINESS_TASKS)[number];
export type ReadinessStatus = "PENDING" | "LOADING" | "READY" | "FAILED_OPTIONAL" | "FAILED_BLOCKING";

export interface ReadinessTaskState {
  status: ReadinessStatus;
  detail?: string;
}

export type ClientReadiness = Record<ReadinessTaskName, ReadinessTaskState>;

export const BLOCKING_READINESS_TASKS: readonly ReadinessTaskName[] = [
  "MAP_ENGINE",
  "BASEMAP_STYLE",
  "INITIAL_BASEMAP_VIEWPORT",
  "TUNISIA_MASK",
  "DECK_RUNTIME",
  "NETWORK_DATA",
  "NETWORK_CLUSTER_SOURCE",
  "NETWORK_RAW_SOURCE",
  "INITIAL_NETWORK_COVERAGE",
  "CRITICAL_CONTEXT",
  "FIRST_USABLE_FRAME",
  "MAIN_THREAD_SETTLED",
];

export const WARMED_READINESS_TASKS: readonly ReadinessTaskName[] = [
  "NETWORK_CLUSTER_SOURCE",
  "NETWORK_RAW_SOURCE",
  "DECK_RUNTIME",
  "INITIAL_NETWORK_COVERAGE",
];

export const ON_DEMAND_READINESS_TASKS: readonly ReadinessTaskName[] = [
  "OPTIONAL_LAYER_METADATA",
  "OPTIONAL_SATELLITE",
];

export function createInitialReadiness(): ClientReadiness {
  return Object.fromEntries(
    READINESS_TASKS.map((task) => [task, { status: "PENDING" as ReadinessStatus }]),
  ) as ClientReadiness;
}

/** A task is settled once it is ready, or once it failed on data that is optional on this server. */
function isSettled(status: ReadinessStatus | undefined): boolean {
  return status === "READY" || status === "FAILED_OPTIONAL";
}

export function isBlockingReadinessReady(readiness: ClientReadiness): boolean {
  return BLOCKING_READINESS_TASKS.every((task) => isSettled(readiness[task]?.status));
}

export function hasBlockingReadinessFailure(readiness: ClientReadiness): boolean {
  return BLOCKING_READINESS_TASKS.some((task) => readiness[task]?.status === "FAILED_BLOCKING");
}

export function blockingReadinessProgress(readiness: ClientReadiness): number {
  const ready = BLOCKING_READINESS_TASKS.filter((task) => isSettled(readiness[task]?.status)).length;
  return Math.floor((ready / BLOCKING_READINESS_TASKS.length) * 100);
}

export function readinessSummary(readiness: ClientReadiness): { ready: number; total: number; failed: number } {
  return {
    ready: BLOCKING_READINESS_TASKS.filter((task) => isSettled(readiness[task]?.status)).length,
    total: BLOCKING_READINESS_TASKS.length,
    failed: BLOCKING_READINESS_TASKS.filter((task) => readiness[task]?.status === "FAILED_BLOCKING").length,
  };
}

export function firstPendingBlockingTask(readiness: ClientReadiness): ReadinessTaskName | null {
  return BLOCKING_READINESS_TASKS.find((task) => !isSettled(readiness[task]?.status)) ?? null;
}

export function updateReadinessTask(
  readiness: ClientReadiness,
  task: ReadinessTaskName,
  status: ReadinessStatus,
  detail?: string,
): ClientReadiness {
  if (readiness[task]?.status === status && readiness[task]?.detail === detail) return readiness;
  return { ...readiness, [task]: { status, detail } };
}

/** Map a real application load state into the fail-closed startup contract. */
export function readinessStatusFromLoadState(state: LoadState): ReadinessStatus {
  if (state === "ready" || state === "rendered") return "READY";
  if (state === "failed" || state === "unavailable") return "FAILED_BLOCKING";
  if (state === "loading") return "LOADING";
  return "PENDING";
}
