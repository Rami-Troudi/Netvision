import type { MapInteractionTelemetry, TileTelemetry } from "./types/overlay";

type TelemetryPayload = {
  name: string;
  timestamp: string;
  build: string;
  attributes: Record<string, string | number | boolean | null | undefined>;
};

const SESSION_KEY = "smart-capex.telemetry-session.v1";
const EVENT_ENDPOINT = "/api/v1/telemetry/events";
let queue: TelemetryPayload[] = [];
let flushTimer: number | null = null;

function sessionId(): string {
  const existing = sessionStorage.getItem(SESSION_KEY);
  if (existing) return existing;
  const created = crypto.randomUUID();
  sessionStorage.setItem(SESSION_KEY, created);
  return created;
}

function scheduleFlush() {
  if (flushTimer !== null) return;
  flushTimer = window.setTimeout(() => {
    flushTimer = null;
    void flushTelemetry();
  }, 1000);
}

export function recordTelemetry(
  name: string,
  attributes: Record<string, string | number | boolean | null | undefined> = {},
) {
  queue.push({
    name,
    timestamp: new Date().toISOString(),
    build: window.__SMART_CAPEX_BUILD__ ?? "development",
    attributes: { ...attributes, session_id: sessionId() },
  });
  if (queue.length >= 20) void flushTelemetry();
  else scheduleFlush();
}

export function recordMapInteraction(event: MapInteractionTelemetry) {
  recordTelemetry("map.interaction", { ...event });
}

export function recordTile(event: TileTelemetry) {
  recordTelemetry("map.tile", { ...event });
}

export async function flushTelemetry() {
  if (queue.length === 0) return;
  const events = queue.splice(0, 50);
  try {
    await fetch(EVENT_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ events }),
      keepalive: true,
    });
  } catch {
    queue = [...events.slice(-20), ...queue].slice(0, 100);
  }
}

export function installPerformanceTelemetry() {
  if (!("PerformanceObserver" in window)) return () => undefined;
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.duration >= 50) {
        recordTelemetry("browser.long-task", { duration_ms: Math.round(entry.duration) });
      }
    }
  });
  try {
    observer.observe({ type: "longtask", buffered: true });
  } catch {
    return () => undefined;
  }
  return () => observer.disconnect();
}

declare global {
  interface Window {
    __SMART_CAPEX_BUILD__?: string;
  }
}
