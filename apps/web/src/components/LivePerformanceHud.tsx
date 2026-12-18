import { useEffect, useState } from "react";

interface LivePerformanceHudProps {
  apiUrl: string;
  mapReady: boolean;
}

function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/$/, "")}/${path.replace(/^\//, "")}`;
}

export function LivePerformanceHud({ apiUrl, mapReady }: LivePerformanceHudProps) {
  const [fps, setFps] = useState<number | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);

  useEffect(() => {
    if (!mapReady) {
      return;
    }
    let animationFrame = 0;
    let windowStart = 0;
    let frames = 0;
    const tick = (timestamp: number) => {
      if (!windowStart) windowStart = timestamp;
      frames += 1;
      const elapsed = timestamp - windowStart;
      if (elapsed >= 1000) {
        setFps((frames * 1000) / elapsed);
        frames = 0;
        windowStart = timestamp;
      }
      animationFrame = window.requestAnimationFrame(tick);
    };
    animationFrame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(animationFrame);
  }, [mapReady]);

  useEffect(() => {
    if (!mapReady) {
      return;
    }
    let active = true;
    let timer: number | undefined;
    let controller: AbortController | undefined;
    const probe = async () => {
      controller = new AbortController();
      const started = performance.now();
      try {
        const response = await fetch(joinUrl(apiUrl, "v1/bootstrap/status"), {
          cache: "no-store",
          credentials: "same-origin",
          signal: controller.signal,
        });
        await response.arrayBuffer();
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        if (active) setLatencyMs(Math.round(performance.now() - started));
      } catch {
        if (active) setLatencyMs(null);
      } finally {
        if (active) timer = window.setTimeout(() => void probe(), 5_000);
      }
    };
    void probe();
    return () => {
      active = false;
      controller?.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [apiUrl, mapReady]);

  const displayedFps = mapReady ? fps : null;
  const displayedLatencyMs = mapReady ? latencyMs : null;
  const degraded = (displayedFps !== null && displayedFps < 40) || (displayedLatencyMs !== null && displayedLatencyMs > 750);
  return (
    <div
      className={`live-performance-hud${degraded ? " is-degraded" : ""}`}
      data-testid="live-performance-hud"
      title="Mesure légère en direct : FPS d’affichage et latence de l’API bootstrap"
      aria-label="Performance en direct"
    >
      <span className="live-performance-metric">
        <span className="live-performance-label">FPS</span>
        <strong>{displayedFps === null ? "—" : displayedFps.toFixed(0)}</strong>
      </span>
      <span className="live-performance-divider" aria-hidden="true">·</span>
      <span className="live-performance-metric">
        <span className="live-performance-label">Lat</span>
        <strong>{displayedLatencyMs === null ? "—" : `${displayedLatencyMs} ms`}</strong>
      </span>
    </div>
  );
}
