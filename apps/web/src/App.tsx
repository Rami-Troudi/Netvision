import { DiagnosticMap } from "./DiagnosticMap";
import { PlanMap } from "./PlanMap";
import { getRuntimeConfig } from "./config";

export function App() {
  const diagnosticRequested = new URLSearchParams(window.location.search).get("stage1-diagnostic") === "1";
  if (diagnosticRequested) {
    return getRuntimeConfig().diagnosticEnabled
      ? <DiagnosticMap />
      : <main className="disabled">La page de diagnostic Stage 1 est désactivée.</main>;
  }
  return <PlanMap />;
}
