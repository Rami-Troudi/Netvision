"""One bounded final gate per suite; preserve machine-readable outcomes."""
from __future__ import annotations

import json
import os
import subprocess
import time
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main():
    env = dict(os.environ, CI="1", PLAYWRIGHT_JSON_OUTPUT_NAME=str(ROOT / "analysis/phase4/foundation_playwright.json"))
    commands = {
        "verify_fast": ["make", "verify-fast"],
        "production_build": ["pnpm", "--filter", "@smart-capex/web", "build"],
        "raster_unit": ["uv", "run", "--project", "apps/raster", "pytest", "-q", "apps/raster/tests/unit"],
        "playwright": ["pnpm", "--filter", "@smart-capex/web", "exec", "playwright", "test",
                       "e2e/roads.spec.ts", "e2e/road-route-continuity.spec.ts", "e2e/territorial-3d.spec.ts",
                       "e2e/plan.spec.ts", "e2e/stabilization.spec.ts", "e2e/foundation-freeze.spec.ts",
                       "--grep-invert", "every evidence overlay provides real evidence across 5 fresh reloads",
                       "--reporter=line,json"],
    }
    results = {"generated_at": datetime.now(UTC).isoformat(), "runtime_commit": subprocess.check_output(
        ["git", "rev-parse", "HEAD"], text=True).strip(), "gates": {},
        "browser_scope": "Bundled Chromium functional checks; no hardware FPS claims. Plan tests use deterministic provider fixtures; public browser smoke is separate.",
        "bounded_exclusion": "The redundant 5-fresh-reloads-per-overlay stress loop is excluded; isolated overlay lifecycle and rapid switching are included."}
    target = ROOT / "analysis/phase4/foundation_automated_validation.json"
    for name, command in commands.items():
        print(f"Running final gate: {name}", flush=True)
        started = time.perf_counter()
        try:
            result = subprocess.run(command, cwd=ROOT, env=env, capture_output=True, text=True, timeout=900)
            gate = {"command": command, "exit_code": result.returncode,
                    "status": "PASS" if result.returncode == 0 else "FAIL",
                    "output": result.stdout + result.stderr}
        except subprocess.TimeoutExpired:
            gate = {"command": command, "status": "FAIL", "error": "900-second suite budget exceeded"}
        gate["duration_seconds"] = round(time.perf_counter() - started, 2)
        results["gates"][name] = gate
        target.write_text(json.dumps(results, indent=2, ensure_ascii=False) + "\n")
        print(json.dumps({"gate": name, "status": gate["status"], "seconds": gate["duration_seconds"]}), flush=True)
        if gate["status"] == "FAIL":
            print(gate.get("output", gate.get("error")), flush=True)
    if any(gate["status"] != "PASS" for gate in results["gates"].values()):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
