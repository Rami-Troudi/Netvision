import type { ReactNode } from "react";

export function SiteField({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="telecom-metric-item">
      <span className="telecom-metric-label">{label}</span>
      <span className="telecom-metric-val">{value === undefined || value === null || value === "" ? "Inconnu" : String(value)}</span>
    </div>
  );
}

export function SiteSection({ title, children, open = false }: { title: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="telecom-inspector-section site-inspector-details" open={open}>
      <summary className="telecom-section-header">{title}</summary>
      <div className="site-inspector-section-body">{children}</div>
    </details>
  );
}
