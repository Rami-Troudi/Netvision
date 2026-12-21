import { useEffect, useState } from "react";
import { formatDerivedMetric, groupDerivedMetrics, THEME_LABELS, type DerivedMetric } from "./territoryDerivedMetrics.shared";

// Indicators computed per administrative unit from open data: buildings, roads,
// land cover and demographic change. The section stays hidden when none exist.

export function TerritoryDerivedMetrics({ apiUrl, code }: { apiUrl: string; code: string }) {
  const [loaded, setLoaded] = useState<{ code: string; metrics: DerivedMetric[] } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`${apiUrl}/v1/evidence/territorial/${encodeURIComponent(code)}/metrics`, { signal: controller.signal })
      .then((response) => (response.ok ? (response.json() as Promise<{ metrics: DerivedMetric[] }>) : null))
      .then((body) => { if (body) setLoaded({ code, metrics: body.metrics }); })
      .catch(() => undefined);
    return () => controller.abort();
  }, [apiUrl, code]);

  const groups = loaded?.code === code ? groupDerivedMetrics(loaded.metrics) : [];
  return (
    <>
      {groups.map(({ theme, metrics }) => (
        <details className="territory-section territory-collapsible" key={theme}>
          <summary><span>{THEME_LABELS[theme]}</span><small>{metrics.length}</small></summary>
          <div className="territory-metric-list">
            {metrics.map((metric) => (
              <article className="territory-metric" key={metric.metric_id}>
                <div>
                  <span>{metric.label}</span>
                  <strong className={metric.value_status === "partial" ? "metric-partial" : ""}>{formatDerivedMetric(metric)}</strong>
                </div>
              </article>
            ))}
            <small className="territory-muted">Source : {[...new Set(metrics.map((metric) => metric.dataset))].join(", ")}</small>
          </div>
        </details>
      ))}
    </>
  );
}
