const MARK_PREFIX = "smart-capex";

function safePerformance(): Performance | null {
  return typeof performance !== "undefined" ? performance : null;
}

export function markResponsiveness(name: string): void {
  const current = safePerformance();
  if (!current?.mark) return;
  try {
    current.mark(name);
  } catch {
    // Performance instrumentation must never affect application behavior.
  }
}

export function measureResponsiveness(name: string, startMark: string, endMark?: string): number | null {
  const current = safePerformance();
  if (!current?.measure || !current.getEntriesByName) return null;
  try {
    const end = endMark ?? `${startMark}-end`;
    if (!endMark) markResponsiveness(end);
    const measure = current.measure(name, startMark, end);
    return Number.isFinite(measure.duration) ? measure.duration : null;
  } catch {
    return null;
  }
}

export function markAndMeasureResponsiveness(
  measureName: string,
  startMark: string,
  endMark: string,
): number | null {
  markResponsiveness(endMark);
  return measureResponsiveness(measureName, startMark, endMark);
}

export function responsivenessMark(name: string): string {
  return `${MARK_PREFIX}-${name}`;
}

export function performanceBudgetStatus(durationMs: number | null): "PASS" | "WARN" | "UNKNOWN" {
  if (durationMs === null || !Number.isFinite(durationMs)) return "UNKNOWN";
  return durationMs > 200 ? "WARN" : "PASS";
}

export const RESPONSIVENESS_BUDGETS = {
  idealMs: 100,
  warningMs: 200,
  hardBlockMs: 1_000,
} as const;
