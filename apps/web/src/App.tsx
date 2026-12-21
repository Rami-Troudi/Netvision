import { lazy, Suspense } from "react";

import { DiagnosticMap } from "./DiagnosticMap";
import { PlanMap } from "./PlanMap";
import { getRuntimeConfig } from "./config";

const NetVisionApp = lazy(() => import("./netvision/NetVisionApp").then((m) => ({ default: m.NetVisionApp })));

export function App() {
  const diagnosticRequested = new URLSearchParams(window.location.search).get("stage1-diagnostic") === "1";
  if (diagnosticRequested) {
    return getRuntimeConfig().diagnosticEnabled
      ? <DiagnosticMap />
      : <main className="disabled">La page de diagnostic Stage 1 est désactivée.</main>;
  }
  const path = window.location.pathname.replace(/\/+$/, "");
  if (path.endsWith("/netvision") || new URLSearchParams(window.location.search).get("app") === "netvision") {
    return <Suspense fallback={null}><NetVisionApp /></Suspense>;
  }
  return <PlanMap />;
}
