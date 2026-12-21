import { lazy, Suspense } from "react";

import { getRuntimeConfig } from "./config";

// Each app is its own chunk: NetVision does not download the Smart CapEx map and back.
const PlanMap = lazy(() => import("./PlanMap").then((m) => ({ default: m.PlanMap })));
const DiagnosticMap = lazy(() => import("./DiagnosticMap").then((m) => ({ default: m.DiagnosticMap })));
const NetVisionApp = lazy(() => import("./netvision/NetVisionApp").then((m) => ({ default: m.NetVisionApp })));

export function App() {
  const diagnosticRequested = new URLSearchParams(window.location.search).get("stage1-diagnostic") === "1";
  if (diagnosticRequested) {
    return getRuntimeConfig().diagnosticEnabled
      ? <Suspense fallback={null}><DiagnosticMap /></Suspense>
      : <main className="disabled">La page de diagnostic Stage 1 est désactivée.</main>;
  }
  const path = window.location.pathname.replace(/\/+$/, "");
  if (path.endsWith("/netvision") || new URLSearchParams(window.location.search).get("app") === "netvision") {
    return <Suspense fallback={null}><NetVisionApp /></Suspense>;
  }
  return <Suspense fallback={null}><PlanMap /></Suspense>;
}
