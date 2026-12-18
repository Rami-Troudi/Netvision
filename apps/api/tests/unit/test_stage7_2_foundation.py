from __future__ import annotations

import asyncio
import hashlib
import json
import sys
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

REPO_ROOT = Path(__file__).resolve().parents[4]
SCRIPTS = REPO_ROOT / "scripts"
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

import fetch_tunisia_osm_road_evidence as osm_acquisition  # noqa: E402
from import_osm_roads import (  # noqa: E402
    classify_highway,
    import_osm_roads,
    normalize_oneway_direction,
    normalize_osm_bool,
    resolve_database_url,
    verify_pbf_checksum,
)
from stage7_osm_contract import (  # noqa: E402
    load_osm_acquisition_manifest,
    validate_osm_source_contract,
)


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (None, None),
        ("yes", True),
        ("true", True),
        ("1", True),
        ("no", False),
        ("false", False),
        ("0", False),
        ("unknown", None),
        ("", None),
    ],
)
def test_osm_boolean_normalization_preserves_unknown(
    value: str | None, expected: bool | None
) -> None:
    assert normalize_osm_bool(value) is expected


def test_osm_reverse_oneway_is_truthful_and_direction_is_preserved() -> None:
    assert normalize_osm_bool("-1") is True
    assert normalize_oneway_direction("-1") == "reverse"
    assert normalize_oneway_direction("yes") == "forward"
    assert normalize_oneway_direction("no") == "both"
    assert normalize_oneway_direction("mystery") is None


@pytest.mark.parametrize(
    ("highway", "expected"),
    [
        ("motorway", "MAJOR"),
        ("primary_link", "MAJOR"),
        ("tertiary", "SECONDARY"),
        ("residential", "LOCAL"),
        ("service", "SERVICE_TRACK"),
        ("track", "SERVICE_TRACK"),
        ("footway", "NON_MOTOR"),
        ("cycleway", "NON_MOTOR"),
        ("construction", "OTHER"),
    ],
)
def test_osm_highway_classes_are_explicit(highway: str, expected: str) -> None:
    assert classify_highway(highway) == expected


def test_pbf_checksum_mismatch_is_fail_closed(tmp_path: Path) -> None:
    pbf = tmp_path / "tunisia.osm.pbf"
    pbf.write_bytes(b"not-the-pinned-extract")
    with pytest.raises(ValueError, match="publication refused"):
        verify_pbf_checksum(pbf, "0" * 64)


def test_osm_import_uses_profile_database_url(monkeypatch: pytest.MonkeyPatch) -> None:
    url = "postgresql://profile_user:profile_pass@profile-postgres:5432/profile_db"
    monkeypatch.setenv("DATABASE_URL", url)

    assert resolve_database_url() == url


def test_import_checksum_fails_before_database_connection(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    pbf = tmp_path / "tunisia.osm.pbf"
    pbf.write_bytes(b"not-the-pinned-extract")
    connect = AsyncMock()
    monkeypatch.setattr("import_osm_roads.asyncpg.connect", connect)

    with pytest.raises(ValueError, match="checksum mismatch"):
        asyncio.run(import_osm_roads(pbf, tmp_path / "manifest.json"))
    connect.assert_not_awaited()


def test_import_uses_selected_bundle_acquisition_checksum(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    pbf = tmp_path / "tunisia-260930.osm.pbf"
    pbf.write_bytes(b"alternate extract")
    acquisition_manifest = tmp_path / "osm_acquisition_manifest.json"
    acquisition_manifest.write_text(
        json.dumps(
            {
                "schema_version": 1,
                "status": "acquired_and_verified",
                "filename": pbf.name,
                "sha256": "0" * 64,
                "release": "2026-09-30",
                "dataset_revision": "osm-tunisia-260930-v1",
            }
        ),
        encoding="utf-8",
    )
    connect = AsyncMock()
    monkeypatch.setattr("import_osm_roads.asyncpg.connect", connect)

    with pytest.raises(ValueError, match="checksum mismatch"):
        asyncio.run(
            import_osm_roads(
                pbf,
                tmp_path / "roads_manifest.json",
                acquisition_manifest,
            )
        )
    connect.assert_not_awaited()


def test_osm_profile_contract_accepts_a_different_pinned_geofabrik_release(
    tmp_path: Path,
) -> None:
    contract = tmp_path / "osm_source_contract.json"
    contract.write_text(
        json.dumps(
            {
                "osm_pbf": {
                    "filename": "tunisia-260930.osm.pbf",
                    "source_url": "https://download.geofabrik.de/africa/tunisia-260930.osm.pbf",
                    "sha256": "a" * 64,
                    "release": "2026-09-30",
                    "dataset_revision": "osm-tunisia-260930-v1",
                }
            }
        ),
        encoding="utf-8",
    )

    assert validate_osm_source_contract(contract)["filename"] == "tunisia-260930.osm.pbf"


def test_osm_profile_contract_rejects_unsafe_filename_and_untrusted_host(
    tmp_path: Path,
) -> None:
    contract = tmp_path / "osm_source_contract.json"
    source = {
        "filename": "../other.osm.pbf",
        "source_url": "https://download.geofabrik.de/africa/other.osm.pbf",
        "sha256": "a" * 64,
        "release": "2026-09-30",
        "dataset_revision": "osm-tunisia-260930-v1",
    }
    contract.write_text(json.dumps({"osm_pbf": source}), encoding="utf-8")
    with pytest.raises(ValueError, match="safe .osm.pbf basename"):
        validate_osm_source_contract(contract)

    source["filename"] = "tunisia-260930.osm.pbf"
    source["source_url"] = "https://example.invalid/tunisia-260930.osm.pbf"
    contract.write_text(json.dumps({"osm_pbf": source}), encoding="utf-8")
    with pytest.raises(ValueError, match="Geofabrik"):
        validate_osm_source_contract(contract)


def test_osm_acquisition_uses_contract_checksum_and_records_release(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    body = b"fixture pbf bytes"
    digest = hashlib.sha256(body).hexdigest()
    rule = {
        "filename": "tunisia-260930.osm.pbf",
        "source_url": "https://download.geofabrik.de/africa/tunisia-260930.osm.pbf",
        "sha256": digest,
        "release": "2026-09-30",
        "dataset_revision": "osm-tunisia-260930-v1",
    }

    class Response:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def geturl(self):
            return rule["source_url"]

        def read(self, _size: int):
            if hasattr(self, "read_once"):
                return b""
            self.read_once = True
            return body

    monkeypatch.setattr(osm_acquisition, "urlopen", lambda *_args, **_kwargs: Response())

    target = osm_acquisition.acquire_osm_source(rule, tmp_path)
    manifest = load_osm_acquisition_manifest(
        tmp_path / "osm_acquisition_manifest.json", expected_filename=target.name
    )

    assert target.read_bytes() == body
    assert manifest["sha256"] == digest
    assert manifest["release"] == "2026-09-30"
    assert manifest["dataset_revision"] == "osm-tunisia-260930-v1"


def test_osm_verify_only_checks_existing_pbf_without_network_access(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    body = b"fixture pbf bytes"
    digest = hashlib.sha256(body).hexdigest()
    rule = {
        "filename": "tunisia-260930.osm.pbf",
        "source_url": "https://download.geofabrik.de/africa/tunisia-260930.osm.pbf",
        "sha256": digest,
        "release": "2026-09-30",
        "dataset_revision": "osm-tunisia-260930-v1",
    }
    target = tmp_path / rule["filename"]
    target.write_bytes(body)
    monkeypatch.setattr(
        osm_acquisition,
        "urlopen",
        lambda *_args, **_kwargs: pytest.fail("verify-only must not access network"),
    )

    assert osm_acquisition.acquire_osm_source(rule, tmp_path, verify_only=True) == target


def test_osm_verify_only_fails_when_selected_pbf_is_missing(tmp_path: Path) -> None:
    rule = {
        "filename": "tunisia-260930.osm.pbf",
        "source_url": "https://download.geofabrik.de/africa/tunisia-260930.osm.pbf",
        "sha256": "a" * 64,
        "release": "2026-09-30",
        "dataset_revision": "osm-tunisia-260930-v1",
    }

    with pytest.raises(SystemExit, match="verify-only mode"):
        osm_acquisition.acquire_osm_source(rule, tmp_path, verify_only=True)


def test_osm_acquisition_rejects_redirects_outside_geofabrik(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rule = {
        "filename": "tunisia-260930.osm.pbf",
        "source_url": "https://download.geofabrik.de/africa/tunisia-260930.osm.pbf",
        "sha256": "a" * 64,
        "release": "2026-09-30",
        "dataset_revision": "osm-tunisia-260930-v1",
    }

    class RedirectedResponse:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def geturl(self):
            return "https://example.invalid/tunisia-260930.osm.pbf"

        def read(self, _size: int):
            return b"should not be consumed"

    monkeypatch.setattr(
        osm_acquisition,
        "urlopen",
        lambda *_args, **_kwargs: RedirectedResponse(),
    )

    with pytest.raises(SystemExit, match="redirected outside"):
        osm_acquisition.acquire_osm_source(rule, tmp_path)

    assert not (tmp_path / rule["filename"]).exists()


def test_osm_public_contract_has_no_invented_attributes_or_route_identity() -> None:
    migration = (REPO_ROOT / "infra/db/migrations/028_stage7_2_osm_attributes.sql").read_text()
    assert "NULL::text AS route_key" in migration
    assert "'yes'::text AS access" not in migration
    assert "false AS is_bridge" not in migration
    assert "false AS is_tunnel" not in migration
    assert "bridge_normalized AS is_bridge" in migration
    assert "tunnel_normalized AS is_tunnel" in migration


def test_osm_route_identity_requires_an_exact_governed_registry_match() -> None:
    migration = (
        REPO_ROOT / "infra/db/migrations/035_stage7_governed_osm_route_keys.sql"
    ).read_text()
    assert "LEFT JOIN stage4.road_route governed ON governed.route_key = r.ref" in migration
    assert "governed.route_key" in migration
    assert "COALESCE(governed.route_key" not in migration
    revision_migration = (
        REPO_ROOT / "infra/db/migrations/036_stage7_osm_route_semantic_revision.sql"
    ).read_text()
    assert "published_at = now()" in revision_migration


def test_stage7_completion_reclassifies_all_rows_and_publishes_reverse_direction() -> None:
    migration = (
        REPO_ROOT / "infra/db/migrations/030_stage7_completion_osm_semantics.sql"
    ).read_text()
    assert "UPDATE stage4.osm_road\nSET generalized_class" in migration
    assert "WHERE generalized_class = 'ACCESS'" not in migration
    assert "WHEN '-1' THEN 'reverse'" in migration
    assert "oneway_normalized AS is_oneway, oneway_direction" in migration


def test_stage7_metric_publication_is_generic_and_provenance_bearing() -> None:
    migration = (
        REPO_ROOT / "infra/db/migrations/031_stage7_completion_metric_publication.sql"
    ).read_text()
    api = (REPO_ROOT / "apps/api/smart_capex_api/main.py").read_text()
    assert "value double precision" in migration
    assert "coverage_ratio double precision" in migration
    assert "NULL remains distinct from zero" in migration
    assert "/api/v1/evidence/territorial/{code}/metrics" in api


def test_tunisia_mask_fills_interior_source_rings_and_versions_cache() -> None:
    api = (REPO_ROOT / "apps/api/smart_capex_api/main.py").read_text()
    assert "ST_MakePolygon(ST_ExteriorRing(geom))" in api
    assert "ST_SimplifyPreserveTopology" in api
    assert 'smart_capex:evidence:tunisia_mask_v3' in api
    assert "ST_Difference" in api
