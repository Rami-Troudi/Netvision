import { useCallback, useEffect, useState, type ReactElement } from "react";
import { IconActivity, IconClose } from "./icons";
import type { OverlayState } from "../types/overlay";
import {
  runPerformanceBenchmark,
  serializeBenchmarkReport,
  type PerformanceBenchmarkReport,
} from "../diagnostics/performanceBenchmark";

type RuntimeDiagnostics = {
  status: "ok" | "degraded";
  build: string;
  services: Record<string, string>;
  datasets: Record<string, string>;
  prepared_cache: { files: number; bytes: number; path: string };
  recent_event_count: number;
};

interface DiagnosticsDrawerProps {
  apiUrl: string;
  martinUrl: string;
  rasterUrl: string;
  satelliteUrl: string;
  overlayStates: Record<string, OverlayState>;
  isOpen?: boolean;
  onClose?: () => void;
}

function viewportClass(): "mobile" | "tablette" | "bureau" {
  if (window.innerWidth <= 640) return "mobile";
  if (window.innerWidth <= 1024) return "tablette";
  return "bureau";
}

export function DiagnosticsDrawer({
  apiUrl,
  martinUrl,
  rasterUrl,
  satelliteUrl,
  overlayStates,
  isOpen: controlledIsOpen,
  onClose: controlledOnClose,
}: DiagnosticsDrawerProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledIsOpen !== undefined ? controlledIsOpen : internalOpen;
  const handleClose = useCallback(() => { if (controlledOnClose) controlledOnClose(); else setInternalOpen(false); }, [controlledOnClose]);

  const [data, setData] = useState<RuntimeDiagnostics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [benchmark, setBenchmark] = useState<PerformanceBenchmarkReport | null>(null);
  const [benchmarkRunning, setBenchmarkRunning] = useState(false);
  const [benchmarkError, setBenchmarkError] = useState<string | null>(null);

  const handleBenchmark = useCallback(async () => {
    setBenchmarkRunning(true);
    setBenchmarkError(null);
    try {
      const report = await runPerformanceBenchmark(
        { apiUrl, martinUrl, rasterUrl, satelliteUrl },
        window.__SMART_CAPEX_PLAN_MAP__ ?? null,
      );
      setBenchmark(report);
    } catch (reason) {
      setBenchmarkError(reason instanceof Error ? reason.message : "Benchmark indisponible");
    } finally {
      setBenchmarkRunning(false);
    }
  }, [apiUrl, martinUrl, rasterUrl, satelliteUrl]);

  const handleDownloadBenchmark = useCallback(() => {
    if (!benchmark) return;
    const blob = new Blob([serializeBenchmarkReport(benchmark)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `smart-capex-benchmark-${benchmark.startedAt.replace(/[:.]/g, "-")}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }, [benchmark]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const refresh = async () => {
      try {
        const response = await fetch(`${apiUrl}/v1/diagnostics/runtime`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const next = (await response.json()) as RuntimeDiagnostics;
        if (active) {
          setData(next);
          setError(null);
        }
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "Diagnostic indisponible");
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [apiUrl, open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        handleClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, handleClose]);

  if (!open) return null;

  return (
    <div className="diagnostics-drawer open">
      <section className="diagnostics-modal-card" aria-label="Diagnostic d’exécution">
        <header className="diagnostics-header">
          <div className="diag-title-row">
            <IconActivity size={16} />
            <strong>Diagnostic d’exécution</strong>
          </div>
          <div className="diag-header-right">
            <span className={`status-badge-diag status-${data?.status ?? "pending"}`}>
              {data?.status ?? "chargement"}
            </span>
            <button
              type="button"
              className="diag-close-btn"
              onClick={handleClose}
              aria-label="Fermer"
            >
              <IconClose size={14} />
            </button>
          </div>
        </header>

        {error ? <p className="diagnostics-error">{error}</p> : null}
        {data ? (
            <div className="diagnostics-body">
              <dl className="diagnostics-meta-list">
                <div>
                  <dt>API</dt>
                  <dd><code>{data.build.slice(0, 10)}</code></dd>
                </div>
                <div>
                  <dt>Interface</dt>
                  <dd><code>{(window.__SMART_CAPEX_BUILD__ ?? import.meta.env.VITE_BUILD_SHA ?? "développement").slice(0, 12)}</code></dd>
                </div>
                <div>
                  <dt>Transport satellite</dt>
                  <dd>{satelliteUrl.startsWith("/") ? "proxy local" : "route externe"}</dd>
                </div>
                <div>
                  <dt>Affichage</dt>
                  <dd>{viewportClass()}</dd>
                </div>
                <div>
                  <dt>Couches actives</dt>
                  <dd>
                    {Object.entries(overlayStates)
                      .filter(([, state]) => state.visible)
                      .map(([id]) => id)
                      .join(", ") || "aucune"}
                  </dd>
                </div>
                <div>
                  <dt>Cache préparé</dt>
                  <dd>
                    {data.prepared_cache.files.toLocaleString("fr-FR")} fichiers ·{" "}
                    {(data.prepared_cache.bytes / 1048576).toFixed(1)} Mio
                  </dd>
                </div>
                <div>
                  <dt>Événements télémétrie</dt>
                  <dd>{data.recent_event_count}</dd>
                </div>
              </dl>

              <div className="diagnostics-section-subtitle">Services système</div>
              <div className="diagnostics-grid">
                {Object.entries(data.services).map(([name, state]) => (
                  <div key={name} className="diag-service-item">
                    <span className="service-name">{name}</span>
                    <span className={`service-status state-${state}`}>{state}</span>
                  </div>
                ))}
              </div>

              <div className="diagnostics-section-subtitle">Jeux de données</div>
              <div className="diagnostics-grid">
                {Object.entries(data.datasets).map(([name, state]) => (
                  <div key={name} className="diag-service-item">
                    <span className="service-name">{name}</span>
                    <span className={`service-status state-${state}`}>{state}</span>
                  </div>
                ))}
              </div>
            </div>
        ) : null}

        <div className="diagnostics-benchmark" data-testid="diagnostics-benchmark">
          <div className="diagnostics-benchmark-header">
            <div>
              <div className="diagnostics-section-subtitle">Benchmark de performance</div>
              <p className="diagnostics-benchmark-help">
                Lance {benchmark ? `${benchmark.stress.rounds} cycles` : "3 cycles"} de charge bornée sur les services et la caméra, puis calcule les moyennes.
              </p>
            </div>
            <button
              type="button"
              className="diagnostics-benchmark-button"
              onClick={() => void handleBenchmark()}
              disabled={benchmarkRunning}
            >
              {benchmarkRunning ? "Mesure…" : "Lancer le benchmark"}
            </button>
          </div>

          {benchmarkError ? <p className="diagnostics-error">{benchmarkError}</p> : null}
          {benchmark ? (
            <div className="diagnostics-benchmark-results">
              <div className="diagnostics-benchmark-summary" role="status">
                <span>Rapport {new Date(benchmark.startedAt).toLocaleTimeString("fr-FR")}</span>
                <span>{benchmark.durationMs.toLocaleString("fr-FR")} ms au total</span>
              </div>

              <div className="diagnostics-section-subtitle">Temps de chargement</div>
              <div className="diagnostics-metric-grid">
                <Metric label="DOM prêt" value={formatMetric(benchmark.loading.domContentLoadedMs)} />
                <Metric label="Page chargée" value={formatMetric(benchmark.loading.loadEventMs)} />
                <Metric label="Premier rendu" value={formatMetric(benchmark.loading.firstPaintMs)} />
                <Metric label="Carte utilisable" value={formatMetric(benchmark.loading.mapReadyMs)} />
              </div>

              <div className="diagnostics-section-subtitle">Latence des services</div>
              <div className="diagnostics-grid">
                {benchmark.probes.map((probe) => (
                  <div key={probe.id} className="diag-service-item" data-testid={`benchmark-probe-${probe.id}`}>
                    <span className="service-name">{probe.label}</span>
                    <span className={`service-status state-${probe.ok ? "ok" : "failed"}`}>
                      {probe.ok ? `${probe.latencyMs} ms` : probe.error ?? `HTTP ${probe.status}`}
                    </span>
                  </div>
                ))}
              </div>

              <div className="diagnostics-section-subtitle">FPS / rendu</div>
              {benchmark.render ? (
                <div className="diagnostics-metric-grid" data-testid="benchmark-render">
                  <Metric label="FPS" value={benchmark.render.fps.toFixed(1)} />
                  <Metric label="Frame moyen" value={`${benchmark.render.frameTimeMs.toFixed(1)} ms`} />
                  <Metric label="Tâches longues" value={String(benchmark.render.longTasks)} />
                  <Metric label="Renderer" value={benchmark.render.gpuRenderer ?? "inconnu"} />
                </div>
              ) : (
                <p className="diagnostics-benchmark-help">Carte non prête : le rendu FPS n’a pas été mesuré.</p>
              )}

              <div className="diagnostics-section-subtitle">Moyennes du test de charge</div>
              <div className="diagnostics-metric-grid" data-testid="benchmark-stress">
                <Metric label="Latence moyenne" value={formatMetric(benchmark.stress.latency.averageMs)} />
                <Metric label="Latence P95" value={formatMetric(benchmark.stress.latency.p95Ms)} />
                <Metric label="FPS moyen" value={formatFps(benchmark.stress.render.averageFps)} />
                <Metric label="FPS minimum" value={formatFps(benchmark.stress.render.minFps)} />
                <Metric label="Requêtes réussies" value={`${benchmark.stress.latency.successful}/${benchmark.stress.latency.samples}`} />
                <Metric label="Échantillons FPS" value={String(benchmark.stress.render.samples)} />
              </div>

              <button type="button" className="diagnostics-download-button" onClick={handleDownloadBenchmark}>
                Télécharger le rapport JSON
              </button>
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}

function formatMetric(value: number | null): string {
  return value === null ? "—" : `${value.toLocaleString("fr-FR")} ms`;
}

function formatFps(value: number | null): string {
  return value === null ? "—" : `${value.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} FPS`;
}

function Metric({ label, value }: { label: string; value: string }): ReactElement {
  return (
    <div className="diagnostics-metric">
      <span>{label}</span>
      <strong title={value}>{value}</strong>
    </div>
  );
}
