import { lazy, Suspense } from "react";

const NocConsole = lazy(() => import("./noc/NocConsole").then((m) => ({ default: m.NocConsole })));

export function App() {
  return <Suspense fallback={null}><NocConsole /></Suspense>;
}
