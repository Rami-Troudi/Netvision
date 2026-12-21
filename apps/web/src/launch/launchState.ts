/** Pure launch presentation logic. No helper in this module may invent readiness. */

import {
  blockingReadinessProgress,
  firstPendingBlockingTask,
  hasBlockingReadinessFailure,
  isBlockingReadinessReady,
  readinessSummary,
  type ClientReadiness,
} from "./readiness";

export type LaunchPhase = "boot" | "loading" | "ready" | "entering" | "error";
export type LaunchSystemStatus = "initializing" | "finalizing" | "ready" | "error";

export interface LaunchStageInfo {
  index: number;
  total: number;
  label: string;
  detail: string;
}

export interface LaunchActivity {
  status: "running" | "completed";
  text: string;
}

export interface LaunchBootstrapStage {
  name: string;
  label: string;
  status: "pending" | "running" | "completed" | "failed";
  progress: number;
}

export interface LaunchBootstrapStatus {
  state: string;
  ready: boolean;
  overall_progress: number;
  current_stage: string;
  stages: LaunchBootstrapStage[];
}

export interface LaunchReadinessInput {
  status: LaunchBootstrapStatus | null;
  readiness: ClientReadiness;
  hasError: boolean;
  isEntering: boolean;
}

export interface LaunchPresentationSnapshot {
  phase: LaunchPhase;
  confirmedProgress: number | null;
  displayedProgress: number | null;
  stage: LaunchStageInfo;
  activity: LaunchActivity;
  systemStatus: LaunchSystemStatus;
  canEnter: boolean;
}

export const ENTRY_TRANSITION_MS = 450;

const GENERIC_STAGE: LaunchStageInfo = {
  index: 1,
  total: 4,
  label: "Préparation de l’espace territorial",
  detail: "Vérification de la disponibilité des services nationaux",
};

function normalizedStageName(status: LaunchBootstrapStatus | null): string {
  const running = status?.stages?.find((stage) => stage.status === "running");
  return `${status?.current_stage ?? ""} ${running?.name ?? ""} ${running?.label ?? ""}`.toLowerCase();
}

function safeConfirmedProgress(status: LaunchBootstrapStatus | null): number | null {
  if (!status || !Number.isFinite(status.overall_progress)) return null;
  const confirmed = Math.max(0, Math.min(100, Math.floor(status.overall_progress * 100)));
  return status.ready ? confirmed : Math.min(99, confirmed);
}

function clientProgress(readiness: ClientReadiness): number {
  return blockingReadinessProgress(readiness);
}

function stageForReadiness(readiness: ClientReadiness): LaunchStageInfo | null {
  const pending = firstPendingBlockingTask(readiness);
  if (!pending) {
    return {
      index: 4,
      total: 4,
      label: "Espace cartographique prêt",
      detail: "Les services nationaux, le réseau et la carte sont synchronisés",
    };
  }
  if (["MAP_ENGINE", "BASEMAP_STYLE", "INITIAL_BASEMAP_VIEWPORT", "TUNISIA_MASK", "DECK_RUNTIME"].includes(pending)) {
    return {
      index: 2,
      total: 4,
      label: "Moteur cartographique",
      detail: "Préparation du fond de carte, du masque territorial et du moteur de rendu",
    };
  }
  if (["NETWORK_DATA", "NETWORK_CLUSTER_SOURCE", "NETWORK_RAW_SOURCE"].includes(pending)) {
    return {
      index: 3,
      total: 4,
      label: "Réseau national",
      detail: "Indexation des sites et préparation des deux représentations du réseau",
    };
  }
  if (pending === "INITIAL_NETWORK_COVERAGE") {
    return {
      index: 3,
      total: 4,
      label: "Couverture simulée",
      detail: "Chargement des tuiles visibles de la représentation initiale",
    };
  }
  return {
    index: 4,
    total: 4,
    label: "Finalisation de l’espace de travail",
    detail: "Vérification du premier rendu et de la disponibilité du navigateur",
  };
}

export function getStagePresentation(
  status: LaunchBootstrapStatus | null,
  readiness: ClientReadiness,
): LaunchStageInfo {
  const readinessStage = stageForReadiness(readiness);
  if (status?.ready && readinessStage) return readinessStage;

  const stage = normalizedStageName(status);
  if (!stage.trim()) return GENERIC_STAGE;
  if (/conn|init|boot|verif/.test(stage)) {
    return {
      index: 1,
      total: 4,
      label: "Connexion aux services territoriaux",
      detail: "Vérification des accès et des contrats de données",
    };
  }
  if (/admin|gov|deleg|imada|demo|population|\bpop\b|ins/.test(stage)) {
    return {
      index: 2,
      total: 4,
      label: "Préparation des données territoriales",
      detail: "Chargement des limites administratives et démographiques",
    };
  }
  if (/raster|tile|carto|map|ghsl|worldcover|copernicus|dem|satellite/.test(stage)) {
    return {
      index: 3,
      total: 4,
      label: "Couches cartographiques",
      detail: "Préparation des fonds de carte et des données géographiques",
    };
  }
  return {
    index: 4,
    total: 4,
    label: "Finalisation de l’espace de travail",
    detail: status?.current_stage
      ? "Finalisation de la préparation confirmée par les services"
      : GENERIC_STAGE.detail,
  };
}

export function getActivity(
  status: LaunchBootstrapStatus | null,
  readiness: ClientReadiness,
): LaunchActivity {
  if (status?.ready && isBlockingReadinessReady(readiness)) {
    return { status: "completed", text: "Synchronisation validée · Espace cartographique national prêt" };
  }
  if (status?.ready) {
    const summary = readinessSummary(readiness);
    return { status: "running", text: `Préparation du poste de travail… ${summary.ready}/${summary.total} contrôles critiques validés` };
  }

  const stage = normalizedStageName(status);
  if (/admin|gov|deleg|imada/.test(stage)) {
    return { status: "running", text: "Chargement des limites administratives…" };
  }
  if (/demo|population|\bpop\b|ins/.test(stage)) {
    return { status: "running", text: "Préparation des données démographiques…" };
  }
  if (/copernicus|dem|elevation|hillshade/.test(stage)) {
    return { status: "running", text: "Préparation des données de relief…" };
  }
  if (/raster|tile|carto|map|ghsl|worldcover|satellite/.test(stage)) {
    return { status: "running", text: "Préparation des couches cartographiques…" };
  }
  if (/conn|init|boot|verif/.test(stage)) {
    return { status: "running", text: "Connexion aux services territoriaux…" };
  }
  return { status: "running", text: "Préparation en cours…" };
}

export function deriveLaunchPresentation(input: LaunchReadinessInput): LaunchPresentationSnapshot {
  // A failed or degraded backend preparation only means some optional datasets
  // are missing. It must not lock the user out of a map that works.
  const preparationFailed = input.status?.state === "FAILED" || input.status?.state === "DEGRADED";
  const hasError = input.hasError || hasBlockingReadinessFailure(input.readiness);
  const backendReady = input.status?.ready === true || preparationFailed;
  const fullyReady = backendReady && isBlockingReadinessReady(input.readiness) && !hasError;
  const canEnter = fullyReady;

  const phase: LaunchPhase = hasError
    ? "error"
    : input.isEntering
      ? "entering"
      : canEnter
        ? "ready"
        : input.status
          ? "loading"
          : "boot";
  const confirmedProgress = safeConfirmedProgress(input.status);
  const clientReadyProgress = clientProgress(input.readiness);
  const displayedProgress = fullyReady
    ? 100
    : confirmedProgress === null
      ? null
      : Math.min(confirmedProgress, clientReadyProgress);
  const stage = getStagePresentation(input.status, input.readiness);
  const activity = getActivity(input.status, input.readiness);

  return {
    phase,
    confirmedProgress,
    displayedProgress,
    stage,
    activity,
    systemStatus: hasError ? "error" : canEnter ? "ready" : "initializing",
    canEnter,
  };
}
