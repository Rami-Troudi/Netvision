import { useEffect } from "react";
import { recordTelemetry } from "../telemetry";

/** Diagnostics-only: report overlapping floating panels to telemetry on resize. */
export function useLayoutCollisionDiagnostics(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    let frame = 0;
    const reportCollisions = () => {
      frame = 0;
      const selectors = [
        ".brand-section", ".search-widget", ".basemap-control-pill", ".diagnostics-toggle",
        ".layer-explorer-dock", ".legend-dock", ".unified-inspector", ".map-statusbar",
      ];
      const rectangles = selectors.flatMap((selector) => {
        const element = document.querySelector<HTMLElement>(selector);
        if (!element || getComputedStyle(element).display === "none") return [];
        return [{ selector, rect: element.getBoundingClientRect() }];
      });
      const collisions: string[] = [];
      for (let index = 0; index < rectangles.length; index += 1) {
        for (let other = index + 1; other < rectangles.length; other += 1) {
          const a = rectangles[index];
          const b = rectangles[other];
          if (Math.max(a.rect.left, b.rect.left) < Math.min(a.rect.right, b.rect.right)
            && Math.max(a.rect.top, b.rect.top) < Math.min(a.rect.bottom, b.rect.bottom)) {
            collisions.push(`${a.selector}:${b.selector}`);
          }
        }
      }
      recordTelemetry("ui.layout-diagnostics", {
        viewport_class: window.innerWidth <= 640 ? "mobile" : window.innerWidth <= 1024 ? "tablet" : "desktop",
        collision_count: collisions.length,
        collisions: collisions.slice(0, 8).join(","),
      });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(reportCollisions);
    };
    schedule();
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [enabled]);
}
