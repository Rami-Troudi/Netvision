import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import {
  deriveLaunchPresentation,
  ENTRY_TRANSITION_MS,
  type LaunchBootstrapStatus,
  type LaunchPhase,
} from "../launch/launchState";
import { readinessSummary, type ClientReadiness } from "../launch/readiness";
import { markAndMeasureResponsiveness, markResponsiveness } from "../responsiveness";
import { TunisiaCanvas } from "./TunisiaCanvas";

export interface BootstrapStage {
  name: string;
  label: string;
  status: "pending" | "running" | "completed" | "failed";
  progress: number;
}

export interface BootstrapStatus extends LaunchBootstrapStatus {
  stage_progress: number;
  completed: number;
  total: number;
  message: string;
  stages: BootstrapStage[];
}

export interface StartupLoaderProps {
  apiUrl: string;
  readiness: ClientReadiness;
  visualError?: string | null;
  onRetryVisual?: () => void;
  onBootstrapComplete: () => void;
}

const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "[href]",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

export function StartupLoader({
  apiUrl,
  readiness,
  visualError,
  onRetryVisual,
  onBootstrapComplete,
}: StartupLoaderProps) {
  const [status, setStatus] = useState<BootstrapStatus | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [isDismissed, setIsDismissed] = useState(false);
  const [isEntering, setIsEntering] = useState(false);
  const [isRetrying, setIsRetrying] = useState(false);
  const [showDirectAccess, setShowDirectAccess] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(() => (
    typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ));
  const [pageVisible, setPageVisible] = useState(() => (
    typeof document === "undefined" || document.visibilityState !== "hidden"
  ));

  const overlayRef = useRef<HTMLElement | null>(null);
  const retryButtonRef = useRef<HTMLButtonElement | null>(null);
  const completionTimerRef = useRef<number | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const hasTriggeredComplete = useRef(false);
  const externallyRemoved = useRef(false);
  const consecutiveRequestFailures = useRef(0);

  useEffect(() => {
    markResponsiveness("smart-capex-startup-begin");
  }, []);

  const preparationFailed = status?.state === "FAILED" || status?.state === "DEGRADED";
  const hasError = Boolean(visualError || requestError || preparationFailed);
  const presentation = deriveLaunchPresentation({
    status,
    readiness,
    hasError,
    isEntering,
  });
  const phase: LaunchPhase = presentation.phase;

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const handler = (event: MediaQueryListEvent) => setReducedMotion(event.matches);
    media.addEventListener?.("change", handler);
    return () => media.removeEventListener?.("change", handler);
  }, []);

  useEffect(() => {
    const handler = () => setPageVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", handler);
    return () => document.removeEventListener("visibilitychange", handler);
  }, []);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const startedAt = performance.now();
    let animationFrame = 0;
    let previousFrame = startedAt;
    let frames = 0;
    let stalledFrames = 0;
    let longTasks = 0;
    const sampleFrame = (timestamp: number) => {
      frames += 1;
      if (timestamp - previousFrame > 50) stalledFrames += 1;
      previousFrame = timestamp;
      animationFrame = window.requestAnimationFrame(sampleFrame);
    };
    animationFrame = window.requestAnimationFrame(sampleFrame);

    let observer: PerformanceObserver | null = null;
    try {
      observer = new PerformanceObserver((list) => {
        longTasks += list.getEntries().length;
      });
      observer.observe({ entryTypes: ["longtask"] });
    } catch {
      observer = null;
    }

    return () => {
      window.cancelAnimationFrame(animationFrame);
      observer?.disconnect();
      window.dispatchEvent(new CustomEvent("smart-capex:launch-performance", {
        detail: {
          durationMs: Math.round(performance.now() - startedAt),
          frames,
          stalledFrames,
          longTasks,
        },
      }));
    };
  }, []);

  useEffect(() => {
    if (isDismissed) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let activeRequest: AbortController | undefined;
    let active = true;

    async function pollStatus() {
      activeRequest = new AbortController();
      const timeout = window.setTimeout(() => activeRequest?.abort(), 3_000);
      try {
        const response = await fetch(`${apiUrl}/v1/bootstrap/status`, {
          signal: activeRequest.signal,
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const nextStatus = (await response.json()) as BootstrapStatus;
        if (!active || externallyRemoved.current) return;
        consecutiveRequestFailures.current = 0;
        setStatus(nextStatus);
        setRequestError(null);
        if (nextStatus.ready || nextStatus.state === "READY") return;
      } catch (error) {
        if (active && !externallyRemoved.current) {
          consecutiveRequestFailures.current += 1;
          if (consecutiveRequestFailures.current >= 3) {
            setRequestError(error instanceof Error ? error.message : "Service indisponible");
          }
        }
      } finally {
        window.clearTimeout(timeout);
      }
      if (active && !externallyRemoved.current) timer = setTimeout(pollStatus, 1_000);
    }

    void pollStatus();
    return () => {
      active = false;
      activeRequest?.abort();
      if (timer) clearTimeout(timer);
    };
  }, [apiUrl, isDismissed]);

  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    const observer = new MutationObserver(() => {
      if (!overlay.isConnected) {
        externallyRemoved.current = true;
        setIsDismissed(true);
      }
    });
    observer.observe(document.body, { childList: true });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (isDismissed || hasError) return;
    previousFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const appRoot = document.getElementById("root");
    if (!appRoot) return;
    const previousAriaHidden = appRoot.getAttribute("aria-hidden");
    const previouslyInert = appRoot.hasAttribute("inert");
    appRoot.setAttribute("inert", "");
    appRoot.setAttribute("aria-hidden", "true");
    return () => {
      if (!previouslyInert) appRoot.removeAttribute("inert");
      if (previousAriaHidden === null) appRoot.removeAttribute("aria-hidden");
      else appRoot.setAttribute("aria-hidden", previousAriaHidden);
    };
  }, [hasError, isDismissed]);

  useEffect(() => {
    if (phase === "error") retryButtonRef.current?.focus();
    if ((phase === "boot" || phase === "loading") && overlayRef.current) {
      overlayRef.current.focus();
    }
  }, [phase]);

  useEffect(() => () => {
    if (completionTimerRef.current !== null) window.clearTimeout(completionTimerRef.current);
  }, []);

  const handleEnter = useCallback((force = false) => {
    if ((!presentation.canEnter && !force) || hasTriggeredComplete.current || externallyRemoved.current) return;
    hasTriggeredComplete.current = true;
    markAndMeasureResponsiveness("startup_total_ms", "smart-capex-startup-begin", "smart-capex-application-ready");
    setIsEntering(true);
    completionTimerRef.current = window.setTimeout(() => {
      if (externallyRemoved.current) return;
      setIsDismissed(true);
      onBootstrapComplete();
      window.requestAnimationFrame(() => {
        if (previousFocusRef.current?.isConnected) previousFocusRef.current.focus();
      });
    }, reducedMotion ? 0 : ENTRY_TRANSITION_MS);
  }, [onBootstrapComplete, presentation.canEnter, reducedMotion]);

  const handleDialogKeyDown = useCallback((event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" || event.key === "Enter") {
      if (status?.ready || showDirectAccess) {
        handleEnter(true);
        return;
      }
    }
    if (event.key !== "Tab") return;
    const focusable = Array.from(
      overlayRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ?? [],
    ).filter((element) => !element.hasAttribute("disabled"));
    if (focusable.length === 0) {
      event.preventDefault();
      overlayRef.current?.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }, [handleEnter, showDirectAccess, status?.ready]);

  useEffect(() => {
    if (presentation.canEnter) handleEnter();
  }, [handleEnter, presentation.canEnter]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setShowDirectAccess(true);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if ((status?.ready || status?.state === "READY") && !preparationFailed) {
      const failsafe = window.setTimeout(() => {
        handleEnter(true);
      }, 2500);
      return () => window.clearTimeout(failsafe);
    }
  }, [handleEnter, preparationFailed, status?.ready, status?.state]);

  const retryPreparation = useCallback(async () => {
    if (isRetrying || externallyRemoved.current) return;
    setIsRetrying(true);
    setRequestError(null);
    consecutiveRequestFailures.current = 0;
    try {
      if (visualError && onRetryVisual) {
        onRetryVisual();
        return;
      }
      const response = await fetch(`${apiUrl}/v1/bootstrap/start`, { method: "POST" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const statusResponse = await fetch(`${apiUrl}/v1/bootstrap/status`);
      if (!statusResponse.ok) throw new Error(`HTTP ${statusResponse.status}`);
      setStatus((await statusResponse.json()) as BootstrapStatus);
    } catch (error) {
      setRequestError(error instanceof Error ? error.message : "Nouvelle tentative impossible");
    } finally {
      setIsRetrying(false);
    }
  }, [apiUrl, isRetrying, onRetryVisual, visualError]);

  const activeGovernorates = (
    phase === "ready" || phase === "entering"
      ? 24
      : Math.max(0, Math.min(24, Math.floor(((presentation.displayedProgress ?? 0) / 100) * 24)))
  );

  if (isDismissed) return null;

  const systemLabel = presentation.systemStatus === "ready"
    ? "Système prêt"
    : presentation.systemStatus === "finalizing"
      ? "Finalisation"
      : presentation.systemStatus === "error"
        ? "Interruption"
        : "Initialisation";
  const userError = visualError
    ? "Le contexte cartographique n’a pas pu être chargé."
    : requestError
      ? "Les services de préparation sont momentanément indisponibles."
      : Object.values(readiness).some((task) => task.status === "FAILED_BLOCKING")
        ? "Un contrôle critique du poste de travail n’a pas abouti."
      : "La préparation des données nationales a rencontré un obstacle.";
  const readinessError = Object.entries(readiness).find(([, task]) => task.status === "FAILED_BLOCKING")?.[1].detail;
  const technicalError = visualError ?? requestError ?? readinessError ?? status?.message;
  const readinessState = readinessSummary(readiness);
  const displayPercent = presentation.displayedProgress;
  const aquarelleOpacity = displayPercent === null
    ? 0.28
    : 0.28 + (Math.min(100, Math.max(0, displayPercent)) / 100) * 0.62;
  const launchStyle = {
    "--aquarelle-opacity": aquarelleOpacity.toFixed(3),
  } as CSSProperties;

  const overlay = (
    <section
      ref={overlayRef}
      style={launchStyle}
      className={`startup-loader-overlay launch-experience phase-${phase} ${isEntering ? "is-entering" : ""} ${pageVisible ? "" : "is-paused"}`}
      data-bootstrap-state={hasError ? "failed" : presentation.canEnter ? "ready" : "preparing"}
      data-launch-phase={phase}
      data-reduced-motion={reducedMotion ? "true" : "false"}
      role="dialog"
      aria-modal={hasError ? "false" : "true"}
      aria-busy={phase === "boot" || phase === "loading"}
      aria-labelledby="launch-title"
      tabIndex={-1}
      onKeyDown={handleDialogKeyDown}
    >
      <div className="aquarelle-backdrop" aria-hidden="true">
        <svg className="aquarelle-fluid-defs" width="0" height="0" focusable="false">
          <defs>
            <filter id="launch-aquarelle-fluid" x="-35%" y="-35%" width="170%" height="170%" colorInterpolationFilters="sRGB">
              <feTurbulence
                type="fractalNoise"
                baseFrequency="0.006 0.012"
                numOctaves="2"
                seed="11"
                result="fluid-noise"
              >
                <animate
                  attributeName="baseFrequency"
                  dur="13s"
                  values="0.006 0.012;0.011 0.006;0.005 0.015;0.009 0.008;0.006 0.012"
                  repeatCount="indefinite"
                />
                <animate
                  attributeName="seed"
                  dur="19s"
                  values="11;17;23;31;11"
                  calcMode="discrete"
                  repeatCount="indefinite"
                />
              </feTurbulence>
              <feDisplacementMap
                in="SourceGraphic"
                in2="fluid-noise"
                scale="78"
                xChannelSelector="R"
                yChannelSelector="B"
              >
                <animate
                  attributeName="scale"
                  dur="11s"
                  values="58;92;70;104;58"
                  repeatCount="indefinite"
                />
              </feDisplacementMap>
            </filter>
          </defs>
        </svg>
        <div className="aquarelle-galaxy-core" />
        <div className="aquarelle-galaxy-arm arm-primary" />
        <div className="aquarelle-galaxy-arm arm-secondary" />
      </div>

      <div className="launch-container">
        <header className="launch-brand-bar">
          <div className="launch-brand">
            <div className="launch-logo-mark" aria-hidden="true">SC</div>
            <div className="launch-brand-titles">
              <span className="brand-name">SMART CAPEX</span>
              <span className="brand-subtitle">Plateforme nationale · Orange</span>
            </div>
          </div>
          <div className="launch-system-status">
            <span className={`status-dot dot-${presentation.systemStatus}`} aria-hidden="true" />
            <span className="status-label">{systemLabel}</span>
          </div>
        </header>

        <main className="launch-stage">
          <TunisiaCanvas phase={phase} activeCount={activeGovernorates} />
          <div className="launch-stage-typography">
            <h1 id="launch-title" className="stage-title">
              {hasError ? "Préparation interrompue" : presentation.stage.label}
            </h1>
            <p className="stage-description">
              {hasError ? userError : presentation.stage.detail}
            </p>
            {!hasError && (
              <div className={`launch-agent-stream ${presentation.activity.status === "completed" ? "stream-ready" : ""}`} aria-live="polite">
                <span className="stream-spinner" aria-hidden="true">
                  {presentation.activity.status === "completed" ? "✔" : "◒"}
                </span>
                <span className="stream-text">{presentation.activity.text}</span>
                {presentation.activity.status === "running" && <span className="stream-cursor" aria-hidden="true">▌</span>}
              </div>
            )}
          </div>
        </main>

        <footer className="launch-dock">
          {hasError ? (
            <div className="launch-error-card">
              <button
                ref={retryButtonRef}
                type="button"
                className={`launch-retry-btn ${visualError ? "visual-retry" : ""}`}
                onClick={() => void retryPreparation()}
                disabled={isRetrying}
              >
                {isRetrying
                  ? "Nouvelle tentative…"
                  : visualError
                    ? "Réessayer le fond de carte Plan"
                    : "Réessayer la préparation"}
              </button>
              <button
                type="button"
                className="launch-secondary-btn"
                style={{
                  marginTop: "8px",
                  padding: "6px 14px",
                  background: "transparent",
                  border: "1px solid rgba(255,255,255,0.3)",
                  color: "#cbd5e1",
                  borderRadius: "6px",
                  cursor: "pointer",
                  fontSize: "12px",
                }}
                onClick={() => handleEnter(true)}
              >
                Accéder directement aux sites Orange
              </button>
              {technicalError && (
                <details className="launch-error-details">
                  <summary>Détails techniques</summary>
                  <p>{technicalError}</p>
                </details>
              )}
            </div>
          ) : presentation.canEnter || phase === "entering" ? (
            <div className="launch-ready-card" role="status">Ouverture de la carte…</div>
          ) : (
            <div className={`launch-progress-card ${displayPercent === null ? "is-indeterminate" : ""}`}>
              <div className="progress-meta">
                <span className="progress-stage-step">
                  0{presentation.stage.index} / 0{presentation.stage.total} · {presentation.stage.label}
                </span>
                {displayPercent !== null && (
                  <span className="progress-percent-val" aria-hidden="true">{displayPercent}%</span>
                )}
                <span className="progress-readiness-count" aria-label={`${readinessState.ready} contrôles critiques sur ${readinessState.total}`}>
                  {readinessState.ready}/{readinessState.total} contrôles
                </span>
              </div>
              <div
                className="progress-track"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={displayPercent ?? undefined}
                aria-valuetext={displayPercent === null
                  ? `${presentation.stage.label} · progression en attente`
                  : `${presentation.stage.label} (${displayPercent} %)`}
              >
                <div className="progress-fill" style={displayPercent === null ? undefined : { width: `${displayPercent}%` }} />
              </div>
              {showDirectAccess && (
                <button
                  type="button"
                  className="launch-access-btn"
                  style={{
                    marginTop: "12px",
                    padding: "6px 16px",
                    background: "#ea580c",
                    border: "none",
                    borderRadius: "6px",
                    color: "#ffffff",
                    fontWeight: 600,
                    fontSize: "13px",
                    cursor: "pointer",
                    boxShadow: "0 2px 8px rgba(0,0,0,0.3)",
                  }}
                  onClick={() => handleEnter(true)}
                >
                  Accéder à la carte →
                </button>
              )}
            </div>
          )}
        </footer>
      </div>
    </section>
  );

  return typeof document !== "undefined" && document.getElementById("root")
    ? createPortal(overlay, document.body)
    : overlay;
}
