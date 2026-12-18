"""Resolve final evidence identity in CI, without a self-referential Git commit."""
import json
import os
from pathlib import Path

from validate_foundation_reports import load, validate


def main():
    validate()
    manifest = load("pre_telecom_gis_foundation_freeze.json")
    sha = os.environ["GITHUB_SHA"]
    manifest["git"].update(final_commit=sha, evidence_commit=sha, freeze_commit=sha)
    manifest["ci"]["final_run_url"] = (
        f"https://github.com/{os.environ['GITHUB_REPOSITORY']}/actions/runs/{os.environ['GITHUB_RUN_ID']}"
    )
    manifest["ci"]["receipt_scope"] = "verify-fast passed; confirm completed workflow conclusion at final_run_url"
    output = Path(os.environ.get("RUNNER_TEMP", "/tmp")) / "foundation-ci-receipt"
    output.mkdir(parents=True, exist_ok=True)
    (output / "pre_telecom_gis_foundation_freeze.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Final foundation evidence: {sha}; {manifest['ci']['final_run_url']}")


if __name__ == "__main__":
    main()
