from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]
SCRIPTS = REPO_ROOT / "scripts"
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))
SPEC = importlib.util.spec_from_file_location(
    "validate_rebuild_manifest", REPO_ROOT / "scripts/validate_rebuild_manifest.py"
)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)

RECEIPT_SPEC = importlib.util.spec_from_file_location(
    "write_rebuild_receipt", REPO_ROOT / "scripts/write_rebuild_receipt.py"
)
assert RECEIPT_SPEC and RECEIPT_SPEC.loader
RECEIPT = importlib.util.module_from_spec(RECEIPT_SPEC)
RECEIPT_SPEC.loader.exec_module(RECEIPT)

GBA_SPEC = importlib.util.spec_from_file_location(
    "acquire_stage7_gba", REPO_ROOT / "scripts/acquire_stage7_gba.py"
)
assert GBA_SPEC and GBA_SPEC.loader
GBA = importlib.util.module_from_spec(GBA_SPEC)
GBA_SPEC.loader.exec_module(GBA)


def test_rebuild_manifest_rejects_missing_referenced_scripts(tmp_path: Path) -> None:
    payload = json.loads(
        (REPO_ROOT / "config/rebuild/stage7-manifest.json").read_text(encoding="utf-8")
    )
    payload["public_inputs"][0]["acquisition"] = "scripts/not-a-real-acquisition.py"
    manifest = tmp_path / "manifest.json"
    manifest.write_text(json.dumps(payload), encoding="utf-8")

    errors = MODULE.validate(manifest, repo_root=REPO_ROOT)

    assert any("scripts/not-a-real-acquisition.py" in error for error in errors)


def test_stage7_compose_uses_runner_and_generated_admin_reference() -> None:
    compose = (REPO_ROOT / "compose.stage7.yaml").read_text(encoding="utf-8")
    base = (REPO_ROOT / "compose.yaml").read_text(encoding="utf-8")
    assert "stage7-runner" in compose
    assert "${STAGE7_BUNDLE_ROOT:-.}/external/phase7:/stage7-data:ro" in compose
    assert "${STAGE7_BUNDLE_ROOT:-.}/external/phase3:/workspace/external/phase3:rw" in compose
    assert "${STAGE7_BUNDLE_ROOT:-.}/external/phase7/admin:/stage7-admin:ro" in base
    assert "${STAGE7_BUNDLE_ROOT:-.}/data:/workspace/data:rw" in compose
    assert "./data/stage4/phase2/scripts:/stage4-data/scripts:ro" in base
    assert "import-admin-selected.sh" in base


def test_compose_routes_data_mounts_to_selected_bundle_without_moving_code(
    tmp_path: Path,
) -> None:
    bundle = tmp_path / "alternate bundle"
    bundle.mkdir()
    environment = os.environ.copy()
    environment["STAGE7_BUNDLE_ROOT"] = str(bundle)
    environment["COMPOSE_PROJECT_NAME"] = "smart-capex-stage7-profile-test"
    result = subprocess.run(
        [
            "docker",
            "compose",
            "--profile",
            "stage7",
            "-f",
            "compose.yaml",
            "-f",
            "compose.stage7.yaml",
            "config",
            "--format",
            "json",
        ],
        cwd=REPO_ROOT,
        env=environment,
        capture_output=True,
        text=True,
        check=True,
    )
    configuration = json.loads(result.stdout)
    volumes = {
        service: {
            volume["target"]: volume["source"]
            for volume in details.get("volumes", [])
        }
        for service, details in configuration["services"].items()
    }

    assert configuration["name"] == "smart-capex-stage7-profile-test"
    assert volumes["admin-init"]["/stage2-data"] == str(bundle / "data/stage2/provisional")
    assert volumes["api"]["/stage4-data"] == str(bundle / "data/stage4/phase2")
    assert volumes["stage7-runner"]["/workspace/external/phase3"] == str(
        bundle / "external/phase3"
    )
    assert volumes["stage7-runner"]["/workspace/data"] == str(bundle / "data")
    assert volumes["stage7-runner"]["/workspace/data/stage4/phase2/scripts"] == str(
        REPO_ROOT / "data/stage4/phase2/scripts"
    )


def test_stage7_receipt_reports_capability_matrix_instead_of_unconditional_complete(
    tmp_path: Path,
) -> None:
    capabilities = RECEIPT.capability_matrix(tmp_path, orange_provided=False)
    assert capabilities["terrain"]["status"] == "deferred"
    assert capabilities["orange_private"]["status"] == "not_provided"
    assert capabilities["terrain"]["required"] is False
    assert capabilities["orange_private"]["resume"]


def test_stage7_receipt_resolves_data_manifests_from_separate_bundle_root(
    tmp_path: Path,
) -> None:
    (tmp_path / "external/phase7/admin").mkdir(parents=True)
    (tmp_path / "external/phase7/admin/source_manifest.json").write_text(
        '{"bundle":"alternate"}', encoding="utf-8"
    )

    hashes = RECEIPT.checksums(
        REPO_ROOT,
        ("config/rebuild/stage7-manifest.json", "external/phase7/admin/source_manifest.json"),
        data_root=tmp_path,
    )

    assert hashes["config/rebuild/stage7-manifest.json"]
    assert hashes["external/phase7/admin/source_manifest.json"]


def test_stage7_pipeline_does_not_gate_constrained_population_on_dem() -> None:
    script = (REPO_ROOT / "scripts/rebuild-stage7.sh").read_text(encoding="utf-8")
    population_step = script.index("publishing the INS-constrained population")
    dem_branch = script.index(
        'if [[ -f "$BUNDLE_ROOT/data/stage4/phase2/final/stage4-copdem-glo30-v1.tif" ]]'
    )
    assert population_step < dem_branch
    assert "import_ins_housing.py" in script
    assert "acquire_ins_rgph2024_enrichment.py" in script
    assert "generate_population_dots.py" in script
    assert "publish_population_h3.py" in script
    assert script.index("publish_population_h3.py") < script.index(
        "publishing public building and road foundations"
    )


def test_gba_download_resumes_a_partial_response(tmp_path: Path, monkeypatch) -> None:
    partial = tmp_path / ".tile.geojson.part"
    partial.write_bytes(b"prefix-")

    class Response:
        status = 206

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def getcode(self):
            return self.status

        def read(self, _size: int):
            if hasattr(self, "read_once"):
                return b""
            self.read_once = True
            return b"suffix"

    monkeypatch.setattr(GBA.urllib.request, "urlopen", lambda *_args, **_kwargs: Response())
    assert GBA.download_resumable("https://example.test/tile.geojson", partial) is True
    assert partial.read_bytes() == b"prefix-suffix"
