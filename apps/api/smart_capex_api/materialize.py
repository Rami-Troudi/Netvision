"""Smart CapEx Materialization Engine & Startup Coordinator.

Implements the "Compute Once → Materialize → Persist → Serve Fast" philosophy.
Manages deterministic pre-generation and verification of raster pyramids,
vector MVTs, INS statistical pre-calculations, and startup readiness states.
"""

import asyncio
import datetime
import hashlib
import json
import logging
import math
import shutil
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

import asyncpg

logger = logging.getLogger(__name__)

TUNISIA_BBOX = (7.4, 30.1, 11.7, 37.6)  # (min_lon, min_lat, max_lon, max_lat)
MATERIALIZER_VERSION = 6
RASTER_CACHE_IDENTITY_VERSION = "2"
DEFAULT_RENDER_PROFILE_VERSION = "1"
DEFAULT_MASK_VERSION = "none"
VALID_EMPTY_MARKER = b"valid-empty\n"

STAGES = [
    {"name": "VERIFYING_ARTIFACTS", "label": "Artifact Verification", "weight": 5},
    {"name": "PREPARING_ADMIN", "label": "Administrative Geography", "weight": 15},
    {"name": "PREPARING_INS", "label": "Census Intelligence (RGPH 2024)", "weight": 15},
    {"name": "PREPARING_GHS_POP", "label": "Population Distribution (~100m)", "weight": 20},
    {"name": "PREPARING_GHS_BUILT", "label": "Built-up Surface (~100m)", "weight": 15},
    {"name": "PREPARING_GHS_SMOD", "label": "Settlement Model (1km)", "weight": 15},
    {"name": "PREPARING_WORLDCOVER", "label": "Land Cover (ESA WorldCover 10m)", "weight": 10},
    {"name": "WARMING_FIRST_VIEW", "label": "Visual Workspace Warmup", "weight": 5},
]

ADMIN_MANIFEST_TILE_SPECS = {
    "admin-governorates": ("stage2-governorates", (0, 8)),
    "admin-delegations": ("stage2-delegations", (5, 10)),
    "admin-imadas": ("stage2-imadas", (5, 11)),
}
RASTER_MANIFEST_TILE_SPECS = {
    "ghsl-pop-2025": ("stage4-ghsl-pop-2025-v1", (0, 11)),
    "ghsl-builts-2025": ("stage4-ghsl-builts-2025-v1", (4, 11)),
    "ghsl-smod-2025": ("stage4-ghsl-smod-2025-v2", (0, 9)),
    "esa-worldcover-2021": ("stage4-esa-worldcover-2021-v1", (6, 12)),
}


@dataclass(frozen=True)
class TileResult:
    outcome: str
    path: str
    size: int = 0


@dataclass
class ProductAccounting:
    product_id: str
    expected: int
    artifact_id: str | None = None
    cache_key: str | None = None
    zoom_range: list[int] | None = None
    display_zoom_range: list[int] | None = None
    source_checksum: str | None = None
    catalog_revision: str | None = None
    materializer_version: str | None = None
    render_profile_version: str | None = None
    render_profile: dict[str, Any] | None = None
    mask_identity: str | None = None
    reused: int = 0
    generated: int = 0
    success_data: int = 0
    valid_empty: int = 0
    failed: int = 0
    storage_size: int = 0
    inventory: list[dict[str, Any]] = field(default_factory=list)

    def record(self, result: TileResult) -> None:
        if result.outcome == "reused_data":
            self.reused += 1
            self.success_data += 1
        elif result.outcome == "reused_empty":
            self.reused += 1
            self.valid_empty += 1
        elif result.outcome == "generated_data":
            self.generated += 1
            self.success_data += 1
        elif result.outcome == "generated_empty":
            self.generated += 1
            self.valid_empty += 1
        else:
            self.failed += 1
            return

        self.storage_size += result.size
        self.inventory.append(
            {
                "path": result.path,
                "kind": "empty" if result.outcome.endswith("empty") else "data",
                "size": result.size,
            }
        )

    @property
    def successful(self) -> int:
        return self.success_data + self.valid_empty

    @property
    def complete(self) -> bool:
        return self.failed == 0 and self.successful == self.expected

    def to_manifest(self) -> dict[str, Any]:
        return {
            "product_id": self.product_id,
            "artifact_id": self.artifact_id,
            "cache_key": self.cache_key,
            "prepared_zoom_range": self.zoom_range,
            "display_zoom_range": self.display_zoom_range,
            "source_checksum": self.source_checksum,
            "catalog_revision": self.catalog_revision,
            "materializer_version": self.materializer_version,
            "render_profile_version": self.render_profile_version,
            "render_profile": self.render_profile,
            "mask_identity": self.mask_identity,
            "expected": self.expected,
            "reused": self.reused,
            "generated": self.generated,
            "success_data": self.success_data,
            "valid_empty": self.valid_empty,
            "failed": self.failed,
            "storage_size": self.storage_size,
            "complete": self.complete,
            "inventory": self.inventory,
        }


@dataclass(frozen=True)
class RasterRenderPlan:
    overlay_id: str
    artifact_id: str
    prepared_zoom_range: tuple[int, int]
    display_zoom_range: tuple[int, int]
    cache_key: str
    query_string: str
    source_checksum: str
    artifact_catalog_revision: str
    materializer_version: str
    render_profile_version: str
    mask_version: str
    render_profile: dict[str, Any]


def _rgba_color(value: Any, label: str) -> list[int]:
    if isinstance(value, str) and len(value) == 7 and value.startswith("#"):
        return [
            int(value[1:3], 16),
            int(value[3:5], 16),
            int(value[5:7], 16),
            255,
        ]
    if isinstance(value, list) and len(value) in {3, 4}:
        return value if len(value) == 4 else [*value, 255]
    raise ValueError(f"invalid color for {label}")


def _rgba_colormap(colormap: dict[str, Any] | list[Any]) -> dict[str, Any] | list[Any]:
    if isinstance(colormap, list):
        converted_intervals: list[Any] = []
        for index, entry in enumerate(colormap):
            if not isinstance(entry, list) or len(entry) != 2:
                raise ValueError(f"invalid interval colormap entry {index}")
            interval, value = entry
            if (
                not isinstance(interval, list)
                or len(interval) != 2
                or not all(isinstance(bound, (int, float)) for bound in interval)
                or interval[0] >= interval[1]
            ):
                raise ValueError(f"invalid interval for colormap entry {index}")
            converted_intervals.append([interval, _rgba_color(value, f"interval {index}")])
        return converted_intervals

    converted: dict[str, Any] = {}
    for key, value in colormap.items():
        converted[str(key)] = _rgba_color(value, f"class {key}")
    return converted


def raster_render_plan_from_catalog(
    row: Any,
    *,
    overlay_id: str,
    prepared_zoom_range: tuple[int, int],
    display_zoom_range: tuple[int, int],
) -> RasterRenderPlan:
    record = dict(row)
    artifact_id = str(record.get("id") or "").strip()
    checksum = str(record.get("checksum_sha256") or "").strip().lower()
    if not artifact_id or not checksum:
        raise ValueError(f"catalog artifact {artifact_id or '<missing>'} lacks source checksum")
    metadata = record.get("metadata") or {}
    if isinstance(metadata, str):
        metadata = json.loads(metadata)
    if not isinstance(metadata, dict):
        raise ValueError(f"catalog artifact {artifact_id} has invalid metadata")
    render_metadata = metadata.get("render_metadata")
    if not isinstance(render_metadata, dict):
        raise ValueError(f"catalog artifact {artifact_id} lacks authoritative render_metadata")

    resampling = str(render_metadata.get("resampling") or "bilinear").strip().lower()
    nodata_value = render_metadata.get("nodata")
    nodata = "" if nodata_value is None else str(nodata_value)
    rescale_value = render_metadata.get("rescale")
    rescale = ""
    if rescale_value is not None:
        if not isinstance(rescale_value, list) or len(rescale_value) != 2:
            raise ValueError(f"catalog artifact {artifact_id} has invalid render rescale")
        rescale = f"{rescale_value[0]},{rescale_value[1]}"
    colormap_name = str(render_metadata.get("colormap_name") or "").strip().lower()
    raw_colormap = render_metadata.get("colormap")
    colormap_json = ""
    if raw_colormap is not None:
        if not isinstance(raw_colormap, (dict, list)) or not raw_colormap:
            raise ValueError(f"catalog artifact {artifact_id} has invalid colormap")
        colormap_json = json.dumps(_rgba_colormap(raw_colormap), separators=(",", ":"))
    if not rescale and not colormap_json:
        raise ValueError(f"catalog artifact {artifact_id} has no renderable profile")

    materializer_version = str(metadata.get("materializer_version", MATERIALIZER_VERSION)).strip()
    render_profile_version = str(
        metadata.get("render_profile_version", DEFAULT_RENDER_PROFILE_VERSION)
    ).strip()
    mask_version = str(metadata.get("mask_version", DEFAULT_MASK_VERSION)).strip().lower()
    revision_payload = {
        "artifact_id": artifact_id,
        "dataset_version_id": record.get("dataset_version_id"),
        "uri": record.get("uri"),
        "source_checksum": checksum,
        "crs": record.get("crs"),
        "metadata": metadata,
    }
    artifact_revision = hashlib.sha256(
        _canonical_json(revision_payload).encode("utf-8")
    ).hexdigest()
    cache_key = canonical_raster_cache_key(
        artifact=artifact_id,
        source_checksum=checksum,
        catalog_revision=artifact_revision,
        materializer_version=materializer_version,
        render_profile_version=render_profile_version,
        rescale=rescale,
        colormap_name=colormap_name,
        colormap_json=colormap_json,
        resampling=resampling,
        nodata=nodata,
        mask_version=mask_version,
    )
    query = {"artifact": artifact_id, "resampling": resampling}
    if rescale:
        query["rescale"] = rescale
    if colormap_name:
        query["colormap_name"] = colormap_name
    if colormap_json:
        query["colormap"] = colormap_json
    if nodata:
        query["nodata"] = nodata
    return RasterRenderPlan(
        overlay_id=overlay_id,
        artifact_id=artifact_id,
        prepared_zoom_range=prepared_zoom_range,
        display_zoom_range=display_zoom_range,
        cache_key=cache_key,
        query_string=urllib.parse.urlencode(query),
        source_checksum=checksum,
        artifact_catalog_revision=artifact_revision,
        materializer_version=materializer_version,
        render_profile_version=render_profile_version,
        mask_version=mask_version,
        render_profile=render_metadata,
    )


def lon2tile(lon: float, zoom: int) -> int:
    return int(math.floor((lon + 180.0) / 360.0 * (1 << zoom)))


def lat2tile(lat: float, zoom: int) -> int:
    rad = math.radians(lat)
    return int(math.floor((1.0 - math.asinh(math.tan(rad)) / math.pi) / 2.0 * (1 << zoom)))


def get_tunisia_tiles(min_zoom: int, max_zoom: int) -> list[tuple[int, int, int]]:
    """Return list of (z, x, y) tile coordinates covering Tunisia for given zoom range."""
    min_lon, min_lat, max_lon, max_lat = TUNISIA_BBOX
    tiles: list[tuple[int, int, int]] = []
    for z in range(min_zoom, max_zoom + 1):
        if z == 0:
            tiles.append((0, 0, 0))
            continue
        min_x = max(0, lon2tile(min_lon, z))
        max_x = min((1 << z) - 1, lon2tile(max_lon, z))
        min_y = max(0, lat2tile(max_lat, z))
        max_y = min((1 << z) - 1, lat2tile(min_lat, z))
        for x in range(min_x, max_x + 1):
            for y in range(min_y, max_y + 1):
                tiles.append((z, x, y))
    return tiles


def _canonical_number(value: str) -> str:
    try:
        number = Decimal(value.strip())
    except (InvalidOperation, ValueError):
        return value.strip()
    if not number.is_finite():
        return value.strip().lower()
    if number == 0:
        return "0"
    normalized = format(number.normalize(), "f")
    return normalized.rstrip("0").rstrip(".") if "." in normalized else normalized


def _canonical_value(value: Any) -> Any:
    if isinstance(value, dict):
        normalized_items = [
            (_canonical_number(str(key)), _canonical_value(item)) for key, item in value.items()
        ]
        return {key: item for key, item in sorted(normalized_items)}
    if isinstance(value, list):
        return [_canonical_value(item) for item in value]
    if isinstance(value, (int, float, Decimal)) and not isinstance(value, bool):
        return {"__canonical_decimal__": _canonical_number(str(value))}
    return value


def _canonical_json(value: Any) -> str:
    return json.dumps(
        _canonical_value(value), sort_keys=True, separators=(",", ":"), ensure_ascii=True
    )


def _canonical_pair(value: str) -> str:
    if not value:
        return ""
    parts = [part.strip() for part in value.split(",")]
    if len(parts) != 2 or not all(parts):
        return value.strip()
    return ",".join(_canonical_number(part) for part in parts)


def canonical_raster_cache_key(
    artifact: str,
    source_checksum: str = "",
    catalog_revision: str = "",
    materializer_version: str = str(MATERIALIZER_VERSION),
    render_profile_version: str = DEFAULT_RENDER_PROFILE_VERSION,
    rescale: str = "",
    colormap_name: str = "",
    colormap_json: str = "",
    resampling: str = "bilinear",
    nodata: str = "",
    mask_version: str = DEFAULT_MASK_VERSION,
) -> str:
    """Match the raster service's complete, canonical prepared-cache identity."""
    normalized_colormap = ""
    if colormap_json:
        try:
            normalized_colormap = _canonical_json(json.loads(colormap_json))
        except Exception:
            normalized_colormap = colormap_json.strip()
    identity = {
        "identity_version": RASTER_CACHE_IDENTITY_VERSION,
        "artifact_id": (artifact or "").strip(),
        "source_checksum": (source_checksum or "").strip().lower(),
        "catalog_revision": (catalog_revision or "").strip().lower(),
        "materializer_version": str(materializer_version).strip(),
        "render_profile_version": str(render_profile_version).strip(),
        "render": {
            "rescale": _canonical_pair(rescale),
            "colormap_name": (colormap_name or "").strip().lower(),
            "colormap": normalized_colormap,
            "resampling": (resampling or "bilinear").strip().lower(),
            "nodata": _canonical_number(nodata) if nodata else "",
        },
        "mask_version": str(mask_version or DEFAULT_MASK_VERSION).strip().lower(),
    }
    digest = hashlib.sha256(_canonical_json(identity).encode("utf-8")).hexdigest()[:16]
    return f"{identity['artifact_id']}_{digest}"


class MaterializationCoordinator:
    def __init__(
        self,
        cache_dir: str = "/var/cache/smart-capex-prepared",
        raster_url: str = "http://raster:8001",
        martin_url: str = "http://martin:3000",
    ):
        self.cache_dir = Path(cache_dir)
        self.raster_url = raster_url
        self.martin_url = martin_url
        self.state = "STARTING"
        self.current_stage = "VERIFYING_ARTIFACTS"
        self.stage_progress = 0.0
        self.overall_progress = 0.0
        self.completed_items = 0
        self.failed_items = 0

        # Compute exact total items dynamically
        pop_tiles = get_tunisia_tiles(0, 11)
        builts_tiles = get_tunisia_tiles(4, 11)
        smod_tiles = get_tunisia_tiles(0, 9)
        wc_tiles = get_tunisia_tiles(6, 12)
        admin_gov_tiles = get_tunisia_tiles(0, 8)
        admin_del_tiles = get_tunisia_tiles(5, 10)
        admin_ima_tiles = get_tunisia_tiles(5, 11)

        self.total_items = (
            1  # catalog verification
            + len(admin_gov_tiles)
            + len(admin_del_tiles)
            + len(admin_ima_tiles)
            # INS indicators are added after the live governed catalog is read.
            # The catalog now includes the acquired housing extension.
            + 0
            + len(pop_tiles)  # pop
            + len(builts_tiles)  # builts
            + len(smod_tiles)  # smod
            + len(wc_tiles)  # worldcover
            + 3  # warmup
        )
        self._base_total_items = self.total_items
        self._manifest_product_expectations = {
            "admin-governorates": len(admin_gov_tiles),
            "admin-delegations": len(admin_del_tiles),
            "admin-imadas": len(admin_ima_tiles),
            "ghsl-pop-2025": len(pop_tiles),
            "ghsl-builts-2025": len(builts_tiles),
            "ghsl-smod-2025": len(smod_tiles),
            "esa-worldcover-2021": len(wc_tiles),
            "first-view": 3,
        }

        self.message = "Initializing materialization coordinator..."
        self.stage_statuses: dict[str, str] = {s["name"]: "pending" for s in STAGES}
        self.stage_progresses: dict[str, float] = {s["name"]: 0.0 for s in STAGES}
        self._lock = asyncio.Lock()
        self._task: asyncio.Task[None] | None = None
        self.catalog_revision: str | None = None
        self._products: dict[str, ProductAccounting] = {}

    def get_status(self) -> dict[str, Any]:
        return {
            "state": self.state,
            "ready": self.state == "READY",
            "overall_progress": round(self.overall_progress, 3),
            "current_stage": self.current_stage,
            "stage_progress": round(self.stage_progress, 3),
            "completed": self.completed_items,
            "failed": self.failed_items,
            "total": self.total_items,
            "message": self.message,
            "stages": [
                {
                    "name": s["name"],
                    "label": s["label"],
                    "status": self.stage_statuses.get(s["name"], "pending"),
                    "progress": round(self.stage_progresses.get(s["name"], 0.0), 3),
                }
                for s in STAGES
            ],
        }

    def _update_overall_progress(self) -> None:
        total_weight = sum(s["weight"] for s in STAGES)
        weighted_progress = sum(
            s["weight"] * self.stage_progresses.get(s["name"], 0.0) for s in STAGES
        )
        self.overall_progress = min(1.0, weighted_progress / total_weight)

    def _reset_progress(self) -> None:
        self.total_items = self._base_total_items
        self.state = "STARTING"
        self.current_stage = "VERIFYING_ARTIFACTS"
        self.stage_progress = 0.0
        self.overall_progress = 0.0
        self.completed_items = 0
        self.failed_items = 0
        self.message = "Initializing materialization coordinator..."
        self.stage_statuses = {stage["name"]: "pending" for stage in STAGES}
        self.stage_progresses = {stage["name"]: 0.0 for stage in STAGES}
        self._products = {}

    async def _catalog_revision(self, pool: asyncpg.Pool | None) -> str | None:
        self.total_items = self._base_total_items
        if pool is None:
            return None

        try:
            async with pool.acquire() as conn:
                artifacts = await conn.fetch(
                    """
                    SELECT id, dataset_version_id, artifact_type, uri,
                           checksum_sha256, crs, metadata::text AS metadata
                    FROM catalog.artifact
                    ORDER BY id
                    """
                )
                admin_units = await conn.fetch(
                    """
                    SELECT code, name_fr, name_ar, admin_level, parent_code,
                           geometry_status, source_name, source_date::text,
                           provenance::text,
                           encode(ST_AsEWKB(geom), 'hex') AS geometry_ewkb
                    FROM stage2.admin_unit
                    ORDER BY code
                    """
                )
                indicators = await conn.fetch(
                    """
                    SELECT id, label, theme, unit, source_admin_level,
                           reference_year, authority_category, description,
                           source_resource_url, source_file_sha256, acquisition_status
                    FROM stage4.ins_indicator
                    ORDER BY id
                    """
                )
                ins_values = await conn.fetch(
                    """
                    SELECT indicator_id, admin_code, match_status, source_name, value
                    FROM stage4.ins_value
                    ORDER BY indicator_id, admin_code
                    """
                )
        except Exception as exc:
            logger.warning("Could not calculate materialization catalog revision: %s", exc)
            return None

        acquired_indicator_count = sum(
            1 for row in indicators if row["acquisition_status"] == "acquired"
        )
        self.total_items = self._base_total_items + acquired_indicator_count

        payload = {
            "artifacts": [dict(row) for row in artifacts],
            "admin_units": [dict(row) for row in admin_units],
            "ins_indicators": [dict(row) for row in indicators],
            "ins_values": [dict(row) for row in ins_values],
        }
        encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
        return hashlib.sha256(encoded).hexdigest()

    def _restore_completed_manifest(self, catalog_revision: str | None) -> bool:
        if not catalog_revision:
            return False

        manifest_file = self.cache_dir / "manifest.json"
        try:
            manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError, TypeError):
            return False
        if not isinstance(manifest, dict):
            return False

        stages = manifest.get("stages")
        products = manifest.get("products")
        products_by_id: dict[str, dict[str, Any]] = {}
        if isinstance(products, list) and len(products) == len(
            self._manifest_product_expectations
        ):
            for product in products:
                if not isinstance(product, dict):
                    break
                product_id = product.get("product_id")
                if (
                    not isinstance(product_id, str)
                    or product_id not in self._manifest_product_expectations
                    or product_id in products_by_id
                    or type(product.get("expected")) is not int
                    or product["expected"] != self._manifest_product_expectations[product_id]
                    or not self._validate_manifest_product(product)
                ):
                    break
                products_by_id[product_id] = product
        products_complete = products_by_id.keys() == self._manifest_product_expectations.keys()
        if products_complete:
            products_complete = all(
                self._manifest_inventory_matches_tiles(product_id, product, products_by_id)
                for product_id, product in products_by_id.items()
            )
        valid = (
            manifest.get("materializer_version") == MATERIALIZER_VERSION
            and manifest.get("catalog_revision") == catalog_revision
            and manifest.get("status") == "ready"
            and type(manifest.get("total_items")) is int
            and manifest.get("total_items") == self.total_items
            and type(manifest.get("completed_items")) is int
            and manifest.get("completed_items") == self.total_items
            and type(manifest.get("failed_items")) is int
            and manifest.get("failed_items") == 0
            and isinstance(stages, dict)
            and all(stages.get(stage["name"]) == "completed" for stage in STAGES)
            and products_complete
        )
        if not valid:
            return False

        self.catalog_revision = catalog_revision
        self.state = "READY"
        self.current_stage = "WARMING_FIRST_VIEW"
        self.stage_progress = 1.0
        self.overall_progress = 1.0
        self.completed_items = self.total_items
        self.failed_items = 0
        self.message = "Prepared national workspace restored from persistent cache"
        self.stage_statuses = {stage["name"]: "completed" for stage in STAGES}
        self.stage_progresses = {stage["name"]: 1.0 for stage in STAGES}
        logger.info("Restored completed materialization manifest; no tile regeneration required.")
        return True

    def _manifest_raster_cache_key(
        self, product_id: str, products: dict[str, dict[str, Any]]
    ) -> str | None:
        artifact_id, _ = RASTER_MANIFEST_TILE_SPECS[product_id]
        product = products.get(product_id)
        if not isinstance(product, dict) or product.get("artifact_id") != artifact_id:
            return None
        cache_key = product.get("cache_key")
        prefix = f"{artifact_id}_"
        if not isinstance(cache_key, str) or not cache_key.startswith(prefix):
            return None
        digest = cache_key[len(prefix) :]
        if len(digest) != 16 or any(char not in "0123456789abcdef" for char in digest):
            return None
        return cache_key

    def _expected_manifest_tile_paths(
        self,
        product_id: str,
        product: dict[str, Any],
        products: dict[str, dict[str, Any]],
    ) -> set[str] | None:
        if product_id in ADMIN_MANIFEST_TILE_SPECS:
            source, zoom_range = ADMIN_MANIFEST_TILE_SPECS[product_id]
            if product.get("artifact_id") != source:
                return None
            return {
                f"admin-mvt/{source}/{z}/{x}/{y}.pbf"
                for z, x, y in get_tunisia_tiles(*zoom_range)
            }
        if product_id in RASTER_MANIFEST_TILE_SPECS:
            _, zoom_range = RASTER_MANIFEST_TILE_SPECS[product_id]
            cache_key = self._manifest_raster_cache_key(product_id, products)
            if cache_key is None:
                return None
            return {
                f"rasters/{cache_key}/{z}/{x}/{y}.png"
                for z, x, y in get_tunisia_tiles(*zoom_range)
            }
        if product_id == "first-view":
            if product.get("artifact_id") != "mixed-national-first-view":
                return None
            pop_key = self._manifest_raster_cache_key("ghsl-pop-2025", products)
            smod_key = self._manifest_raster_cache_key("ghsl-smod-2025", products)
            if pop_key is None or smod_key is None:
                return None
            return {
                "admin-mvt/stage2-governorates/6/33/24.pbf",
                f"rasters/{pop_key}/6/33/24.png",
                f"rasters/{smod_key}/6/33/24.png",
            }
        return None

    def _manifest_inventory_matches_tiles(
        self,
        product_id: str,
        product: dict[str, Any],
        products: dict[str, dict[str, Any]],
    ) -> bool:
        expected_paths = self._expected_manifest_tile_paths(product_id, product, products)
        if expected_paths is None:
            return False
        inventory_paths: set[str] = set()
        for entry in product["inventory"]:
            path = entry["path"]
            if entry["kind"] == "empty":
                if not path.endswith(".empty"):
                    return False
                path = path[: -len(".empty")]
            if path not in expected_paths:
                return False
            inventory_paths.add(path)
        return inventory_paths == expected_paths

    def _validate_manifest_product(self, product: Any) -> bool:
        if not isinstance(product, dict) or product.get("complete") is not True:
            return False
        numeric_fields = (
            "expected",
            "reused",
            "generated",
            "success_data",
            "valid_empty",
            "failed",
            "storage_size",
        )
        if any(type(product.get(field_name)) is not int for field_name in numeric_fields):
            return False
        expected = product["expected"]
        if (
            expected < 0
            or product["failed"] != 0
            or product["success_data"] + product["valid_empty"] != expected
            or product["reused"] + product["generated"] != expected
        ):
            return False

        inventory = product.get("inventory")
        if not isinstance(inventory, list) or len(inventory) != expected:
            return False
        seen: set[str] = set()
        storage_size = 0
        cache_root = self.cache_dir.resolve()
        for entry in inventory:
            if not isinstance(entry, dict):
                return False
            relative = entry.get("path")
            kind = entry.get("kind")
            size = entry.get("size")
            if (
                not isinstance(relative, str)
                or not relative
                or relative in seen
                or kind not in {"data", "empty"}
                or type(size) is not int
                or size < 0
            ):
                return False
            candidate = (self.cache_dir / relative).resolve()
            if not candidate.is_relative_to(cache_root) or not candidate.is_file():
                return False
            if kind == "data":
                actual_size = candidate.stat().st_size
                if size <= 0 or actual_size != size:
                    return False
                storage_size += actual_size
            elif size != 0 or candidate.read_bytes() != VALID_EMPTY_MARKER:
                return False
            seen.add(relative)
        return storage_size == product["storage_size"]

    async def start(self, pool: asyncpg.Pool | None) -> None:
        async with self._lock:
            if self._task and not self._task.done():
                return

            catalog_revision = await self._catalog_revision(pool)
            restored = await asyncio.to_thread(self._restore_completed_manifest, catalog_revision)
            if restored:
                return

            if catalog_revision:
                await asyncio.to_thread(self._remove_stale_prepared_namespaces, catalog_revision)

            self.catalog_revision = catalog_revision
            self._reset_progress()
            self._task = asyncio.create_task(self._run_materialization(pool))

    def _remove_stale_prepared_namespaces(self, catalog_revision: str) -> None:
        """Remove only generated paths whose semantic identity cannot be proven current."""
        manifest_file = self.cache_dir / "manifest.json"
        identity_matches = False
        try:
            previous = json.loads(manifest_file.read_text(encoding="utf-8"))
            identity_matches = (
                previous.get("materializer_version") == MATERIALIZER_VERSION
                and previous.get("catalog_revision") == catalog_revision
            )
        except (OSError, json.JSONDecodeError, TypeError):
            identity_matches = False

        if identity_matches:
            return

        admin_cache = self.cache_dir / "admin-mvt"
        legacy_nested_rasters = self.cache_dir / "rasters" / "rasters"
        for generated_path in (admin_cache, legacy_nested_rasters):
            if generated_path.is_dir():
                shutil.rmtree(generated_path)

    async def _wait_for_upstream_services(self) -> bool:
        loop = asyncio.get_running_loop()

        def _check_services() -> bool:
            try:
                req_r = urllib.request.Request(f"{self.raster_url}/health/ready")
                with urllib.request.urlopen(req_r, timeout=3) as resp:
                    if resp.status != 200:
                        return False
                req_artifacts = urllib.request.Request(f"{self.raster_url}/approved-artifacts")
                with urllib.request.urlopen(req_artifacts, timeout=3) as resp:
                    artifact_payload = json.loads(resp.read())
                approved = {item.get("id") for item in artifact_payload.get("artifacts", [])}
                if not {
                    "stage4-ghsl-pop-2025-v1",
                    "stage4-ghsl-builts-2025-v1",
                    "stage4-ghsl-smod-2025-v2",
                    "stage4-esa-worldcover-2021-v1",
                }.issubset(approved):
                    return False
            except Exception:
                return False

            try:
                req_m = urllib.request.Request(f"{self.martin_url}/catalog")
                with urllib.request.urlopen(req_m, timeout=3) as resp:
                    if resp.status != 200:
                        return False
                    martin_payload = json.loads(resp.read())
                sources = set(martin_payload.get("tiles", {}))
                if not {
                    "stage2-governorates",
                    "stage2-delegations",
                    "stage2-imadas",
                }.issubset(sources):
                    return False
            except Exception:
                return False

            return True

        for _ in range(30):
            ready = await loop.run_in_executor(None, _check_services)
            if ready:
                logger.info("Upstream services (raster, martin) verified ready.")
                return True
            await asyncio.sleep(1)

        logger.warning("Upstream services check exhausted 30 readiness attempts.")
        return False

    async def _fetch_and_save_tile(
        self,
        url: str,
        target_path: Path,
        sem: asyncio.Semaphore,
        *,
        allow_valid_empty: bool = True,
    ) -> TileResult:
        async with sem:
            loop = asyncio.get_running_loop()

            def _relative(path: Path) -> str:
                return str(path.relative_to(self.cache_dir))

            def _atomic_write(path: Path, data: bytes) -> None:
                path.parent.mkdir(parents=True, exist_ok=True)
                temporary = path.with_name(f".{path.name}.tmp")
                temporary.write_bytes(data)
                temporary.replace(path)

            def _sync_fetch() -> TileResult:
                empty_marker = target_path.with_suffix(f"{target_path.suffix}.empty")
                if target_path.is_file() and target_path.stat().st_size > 0:
                    return TileResult(
                        "reused_data", _relative(target_path), target_path.stat().st_size
                    )
                if empty_marker.is_file() and empty_marker.read_bytes() == VALID_EMPTY_MARKER:
                    return TileResult("reused_empty", _relative(empty_marker))
                for attempt in range(3):
                    try:
                        req = urllib.request.Request(
                            url, headers={"User-Agent": "SmartCapEx-Materializer/0.4"}
                        )
                        with urllib.request.urlopen(req, timeout=10) as resp:
                            if resp.status == 200:
                                data = resp.read()
                                if not data:
                                    raise ValueError("HTTP 200 tile response was empty")
                                _atomic_write(target_path, data)
                                empty_marker.unlink(missing_ok=True)
                                return TileResult(
                                    "generated_data", _relative(target_path), len(data)
                                )
                            if resp.status == 204 and allow_valid_empty:
                                _atomic_write(empty_marker, VALID_EMPTY_MARKER)
                                return TileResult("generated_empty", _relative(empty_marker))
                            raise ValueError(f"unexpected HTTP tile status {resp.status}")
                    except urllib.error.HTTPError as http_err:
                        if http_err.code == 204 and allow_valid_empty:
                            _atomic_write(empty_marker, VALID_EMPTY_MARKER)
                            return TileResult("generated_empty", _relative(empty_marker))
                        if attempt == 2:
                            logger.debug("Tile fetch HTTP error for %s: %s", url, http_err)
                        time.sleep(0.2 * (attempt + 1))
                    except Exception as exc:
                        if attempt == 2:
                            logger.debug("Tile fetch note for %s: %s", url, exc)
                        time.sleep(0.2 * (attempt + 1))
                return TileResult("failed", _relative(target_path))

            return await loop.run_in_executor(None, _sync_fetch)

    def _record_result(self, product: ProductAccounting, result: TileResult) -> None:
        product.record(result)
        if result.outcome == "failed":
            self.failed_items += 1
        else:
            self.completed_items += 1

    async def _materialize_requests(
        self,
        product: ProductAccounting,
        requests: list[tuple[str, Path]],
        sem: asyncio.Semaphore,
        stage_name: str,
    ) -> None:
        tasks = [
            self._fetch_and_save_tile(url, target, sem, allow_valid_empty=True)
            for url, target in requests
        ]
        for done, future in enumerate(asyncio.as_completed(tasks), start=1):
            self._record_result(product, await future)
            self.stage_progresses[stage_name] = done / max(1, len(tasks))
            self.stage_progress = self.stage_progresses[stage_name]
            self._update_overall_progress()
        self.stage_statuses[stage_name] = "completed" if product.complete else "failed"

    def _manifest_payload(self, status: str) -> dict[str, Any]:
        return {
            "materializer_version": MATERIALIZER_VERSION,
            "catalog_revision": self.catalog_revision,
            "status": status,
            "generated_at": datetime.datetime.now(datetime.UTC).isoformat(),
            "total_items": self.total_items,
            "completed_items": self.completed_items,
            "failed_items": self.failed_items,
            "stages": self.stage_statuses,
            "products": [product.to_manifest() for product in self._products.values()],
        }

    async def _write_manifest(self, status: str) -> None:
        manifest_file = self.cache_dir / "manifest.json"
        payload = self._manifest_payload(status)
        loop = asyncio.get_running_loop()

        def _write_atomic() -> None:
            self.cache_dir.mkdir(parents=True, exist_ok=True)
            temporary = manifest_file.with_name(".manifest.json.tmp")
            temporary.write_text(json.dumps(payload, indent=2), encoding="utf-8")
            temporary.replace(manifest_file)

        await loop.run_in_executor(None, _write_atomic)

    async def _run_materialization(self, pool: asyncpg.Pool | None) -> None:
        logger.info("Starting Smart CapEx national workspace preparation...")
        self.state = "MATERIALIZING"
        loop = asyncio.get_running_loop()
        try:
            await loop.run_in_executor(
                None, lambda: self.cache_dir.mkdir(parents=True, exist_ok=True)
            )
            sem = asyncio.Semaphore(6)

            admin_gov_tiles = get_tunisia_tiles(0, 8)
            admin_del_tiles = get_tunisia_tiles(5, 10)
            admin_ima_tiles = get_tunisia_tiles(5, 11)
            pop_tiles = get_tunisia_tiles(0, 11)
            builts_tiles = get_tunisia_tiles(4, 11)
            smod_tiles = get_tunisia_tiles(0, 9)
            wc_tiles = get_tunisia_tiles(6, 12)

            self._products = {
                "admin-governorates": ProductAccounting(
                    "admin-governorates",
                    len(admin_gov_tiles),
                    artifact_id="stage2-governorates",
                    zoom_range=[0, 8],
                    catalog_revision=self.catalog_revision,
                    materializer_version=str(MATERIALIZER_VERSION),
                ),
                "admin-delegations": ProductAccounting(
                    "admin-delegations",
                    len(admin_del_tiles),
                    artifact_id="stage2-delegations",
                    zoom_range=[5, 10],
                    catalog_revision=self.catalog_revision,
                    materializer_version=str(MATERIALIZER_VERSION),
                ),
                "admin-imadas": ProductAccounting(
                    "admin-imadas",
                    len(admin_ima_tiles),
                    artifact_id="stage2-imadas",
                    zoom_range=[5, 11],
                    catalog_revision=self.catalog_revision,
                    materializer_version=str(MATERIALIZER_VERSION),
                ),
                "first-view": ProductAccounting(
                    "first-view",
                    3,
                    artifact_id="mixed-national-first-view",
                    catalog_revision=self.catalog_revision,
                    materializer_version=str(MATERIALIZER_VERSION),
                ),
            }

            self.current_stage = "VERIFYING_ARTIFACTS"
            self.stage_statuses["VERIFYING_ARTIFACTS"] = "running"
            self.message = "Verifying canonical spatial artifacts & upstream services..."
            if not await self._wait_for_upstream_services():
                self.failed_items += 1
                raise RuntimeError("required raster or Martin dependency is unavailable")
            if pool is None:
                self.failed_items += 1
                raise RuntimeError("authoritative PostGIS catalog is unavailable")
            try:
                async with pool.acquire() as conn:
                    rows = await conn.fetch(
                        "SELECT id, dataset_version_id, artifact_type, uri, checksum_sha256, "
                        "crs, metadata FROM catalog.artifact"
                    )
            except Exception as exc:
                self.failed_items += 1
                raise RuntimeError("authoritative artifact catalog verification failed") from exc
            if not rows:
                self.failed_items += 1
                raise RuntimeError("authoritative artifact catalog is empty")
            logger.info("Verified %d database catalog artifacts", len(rows))
            catalog_by_id = {row["id"]: row for row in rows}
            plan_specs = (
                ("ghsl-pop-2025", "stage4-ghsl-pop-2025-v1", (0, 11), (0, 14)),
                ("ghsl-builts-2025", "stage4-ghsl-builts-2025-v1", (4, 11), (4, 16)),
                ("ghsl-smod-2025", "stage4-ghsl-smod-2025-v2", (0, 9), (0, 12)),
                ("esa-worldcover-2021", "stage4-esa-worldcover-2021-v1", (6, 12), (6, 18)),
            )
            plans: dict[str, RasterRenderPlan] = {}
            for overlay_id, artifact_id, prepared_range, display_range in plan_specs:
                row = catalog_by_id.get(artifact_id)
                if row is None:
                    raise RuntimeError(f"required catalog artifact {artifact_id} is missing")
                plan = raster_render_plan_from_catalog(
                    row,
                    overlay_id=overlay_id,
                    prepared_zoom_range=prepared_range,
                    display_zoom_range=display_range,
                )
                plans[overlay_id] = plan
                expected = len(get_tunisia_tiles(*prepared_range))
                self._products[overlay_id] = ProductAccounting(
                    product_id=overlay_id,
                    expected=expected,
                    artifact_id=artifact_id,
                    cache_key=plan.cache_key,
                    zoom_range=list(prepared_range),
                    display_zoom_range=list(display_range),
                    source_checksum=plan.source_checksum,
                    catalog_revision=plan.artifact_catalog_revision,
                    materializer_version=plan.materializer_version,
                    render_profile_version=plan.render_profile_version,
                    render_profile=plan.render_profile,
                    mask_identity=plan.mask_version,
                )
            self.completed_items += 1
            self.stage_progresses["VERIFYING_ARTIFACTS"] = 1.0
            self.stage_progress = 1.0
            self.stage_statuses["VERIFYING_ARTIFACTS"] = "completed"
            self._update_overall_progress()

            self.current_stage = "PREPARING_ADMIN"
            self.stage_statuses["PREPARING_ADMIN"] = "running"
            self.message = (
                "Preparing administrative vector geometry (Governorates, Delegations, Imadas)..."
            )
            admin_target_dir = self.cache_dir / "admin-mvt"
            admin_specs = (
                ("admin-governorates", "stage2-governorates", admin_gov_tiles),
                ("admin-delegations", "stage2-delegations", admin_del_tiles),
                ("admin-imadas", "stage2-imadas", admin_ima_tiles),
            )
            admin_done = 0
            admin_expected = sum(len(tiles) for _, _, tiles in admin_specs)
            for product_id, source, tiles in admin_specs:
                requests = [
                    (
                        f"{self.martin_url}/{source}/{z}/{x}/{y}",
                        admin_target_dir / f"{source}/{z}/{x}/{y}.pbf",
                    )
                    for z, x, y in tiles
                ]
                tasks = [self._fetch_and_save_tile(url, target, sem) for url, target in requests]
                for future in asyncio.as_completed(tasks):
                    self._record_result(self._products[product_id], await future)
                    admin_done += 1
                    self.stage_progresses["PREPARING_ADMIN"] = admin_done / admin_expected
                    self.stage_progress = self.stage_progresses["PREPARING_ADMIN"]
                    self._update_overall_progress()
            self.stage_statuses["PREPARING_ADMIN"] = (
                "completed"
                if all(self._products[product_id].complete for product_id, _, _ in admin_specs)
                else "failed"
            )

            self.current_stage = "PREPARING_INS"
            self.stage_statuses["PREPARING_INS"] = "running"
            self.message = "Validating Census Intelligence (INS RGPH 2024)..."
            try:
                async with pool.acquire() as conn:
                    indicators = await conn.fetch(
                        "SELECT id, label, source_admin_level FROM stage4.ins_indicator "
                        "WHERE acquisition_status = 'acquired' ORDER BY id"
                    )
                    expected_ins = len(indicators)
                    self.total_items += expected_ins
                    if expected_ins == 0:
                        self.failed_items += 1
                        raise RuntimeError(
                            "expected at least one acquired INS indicator, found 0"
                        )
                    ins_failed = 0
                    for idx, indicator in enumerate(indicators):
                        val_count = await conn.fetchval(
                            "SELECT COUNT(*) FROM stage4.ins_value WHERE indicator_id = $1",
                            indicator["id"],
                        )
                        if int(val_count or 0) > 0:
                            self.completed_items += 1
                        else:
                            self.failed_items += 1
                            ins_failed += 1
                        self.stage_progresses["PREPARING_INS"] = (idx + 1) / expected_ins
                        self.stage_progress = self.stage_progresses["PREPARING_INS"]
                        self._update_overall_progress()
            except RuntimeError:
                raise
            except Exception as exc:
                self.failed_items += 1
                raise RuntimeError("INS authoritative value validation failed") from exc
            self.stage_statuses["PREPARING_INS"] = "failed" if ins_failed else "completed"

            self.current_stage = "PREPARING_GHS_POP"
            self.stage_statuses["PREPARING_GHS_POP"] = "running"
            self.message = "Materializing population distribution (~100m) pyramid..."
            pop_plan = plans["ghsl-pop-2025"]
            pop_dir = self.cache_dir / "rasters" / pop_plan.cache_key
            await self._materialize_requests(
                self._products["ghsl-pop-2025"],
                [
                    (
                        f"{self.raster_url}/cog/tiles/WebMercatorQuad/{z}/{x}/{y}.png"
                        f"?{pop_plan.query_string}",
                        pop_dir / f"{z}/{x}/{y}.png",
                    )
                    for z, x, y in pop_tiles
                ],
                sem,
                "PREPARING_GHS_POP",
            )

            self.current_stage = "PREPARING_GHS_BUILT"
            self.stage_statuses["PREPARING_GHS_BUILT"] = "running"
            self.message = "Materializing built-up surface (~100m) pyramid..."
            builts_plan = plans["ghsl-builts-2025"]
            builts_dir = self.cache_dir / "rasters" / builts_plan.cache_key
            await self._materialize_requests(
                self._products["ghsl-builts-2025"],
                [
                    (
                        f"{self.raster_url}/cog/tiles/WebMercatorQuad/{z}/{x}/{y}.png"
                        f"?{builts_plan.query_string}",
                        builts_dir / f"{z}/{x}/{y}.png",
                    )
                    for z, x, y in builts_tiles
                ],
                sem,
                "PREPARING_GHS_BUILT",
            )

            self.current_stage = "PREPARING_GHS_SMOD"
            self.stage_statuses["PREPARING_GHS_SMOD"] = "running"
            self.message = "Materializing settlement classification (1km) pyramid..."
            smod_plan = plans["ghsl-smod-2025"]
            smod_dir = self.cache_dir / "rasters" / smod_plan.cache_key
            await self._materialize_requests(
                self._products["ghsl-smod-2025"],
                [
                    (
                        f"{self.raster_url}/cog/tiles/WebMercatorQuad/{z}/{x}/{y}.png"
                        f"?{smod_plan.query_string}",
                        smod_dir / f"{z}/{x}/{y}.png",
                    )
                    for z, x, y in smod_tiles
                ],
                sem,
                "PREPARING_GHS_SMOD",
            )

            self.current_stage = "PREPARING_WORLDCOVER"
            self.stage_statuses["PREPARING_WORLDCOVER"] = "running"
            self.message = "Materializing ESA WorldCover (10m) baseline..."
            wc_plan = plans["esa-worldcover-2021"]
            wc_dir = self.cache_dir / "rasters" / wc_plan.cache_key
            await self._materialize_requests(
                self._products["esa-worldcover-2021"],
                [
                    (
                        f"{self.raster_url}/cog/tiles/WebMercatorQuad/{z}/{x}/{y}.png"
                        f"?{wc_plan.query_string}",
                        wc_dir / f"{z}/{x}/{y}.png",
                    )
                    for z, x, y in wc_tiles
                ],
                sem,
                "PREPARING_WORLDCOVER",
            )

            self.current_stage = "WARMING_FIRST_VIEW"
            self.stage_statuses["WARMING_FIRST_VIEW"] = "running"
            self.message = "Warming national Tunisia viewport..."
            warm_requests = [
                (
                    f"{self.martin_url}/stage2-governorates/6/33/24",
                    self.cache_dir / "admin-mvt/stage2-governorates/6/33/24.pbf",
                ),
                (
                    f"{self.raster_url}/cog/tiles/WebMercatorQuad/6/33/24.png"
                    f"?{pop_plan.query_string}",
                    pop_dir / "6/33/24.png",
                ),
                (
                    f"{self.raster_url}/cog/tiles/WebMercatorQuad/6/33/24.png"
                    f"?{smod_plan.query_string}",
                    smod_dir / "6/33/24.png",
                ),
            ]
            await self._materialize_requests(
                self._products["first-view"],
                warm_requests,
                sem,
                "WARMING_FIRST_VIEW",
            )

            accounting_closed = self.completed_items + self.failed_items == self.total_items
            all_stages_complete = all(
                self.stage_statuses[stage["name"]] == "completed" for stage in STAGES
            )
            if accounting_closed and all_stages_complete and self.failed_items == 0:
                self.state = "READY"
                self.message = "Smart CapEx national workspace ready"
                manifest_status = "ready"
            else:
                self.state = "DEGRADED"
                self.message = (
                    "National workspace preparation incomplete: "
                    f"{self.failed_items} failed of {self.total_items} expected items"
                )
                manifest_status = "degraded"
            self.overall_progress = 1.0 if accounting_closed else self.overall_progress
            self.stage_progress = self.stage_progresses.get(self.current_stage, 0.0)
            await self._write_manifest(manifest_status)
            logger.info("Smart CapEx national workspace preparation finished: %s", self.state)
        except Exception as exc:
            logger.error("Materialization failed: %s", exc, exc_info=True)
            self.stage_statuses[self.current_stage] = "failed"
            self.state = "FAILED"
            self.message = f"Preparation failure: {exc}"
            try:
                await self._write_manifest("failed")
            except Exception as manifest_exc:
                logger.error("Could not persist failed materialization manifest: %s", manifest_exc)
