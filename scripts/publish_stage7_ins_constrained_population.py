#!/usr/bin/env python3
"""Build and publish an INS-constrained 2024 population COG.

GHS-POP supplies only the within-imada spatial weights. Official INS RGPH 2024
imada totals remain authoritative and are conserved independently for every
territory. The derived raster is intentionally published as a separate product.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import time
from pathlib import Path

import asyncpg
import numpy as np
import rasterio
from rasterio.features import rasterize
from rasterio.warp import transform_geom

ARTIFACT_ID = "stage7-ins-population-constrained-2024-v1"
DATASET_ID = "stage7.ins.population.constrained"
VERSION_ID = f"{DATASET_ID}.v1"
S3_KEY = "stage7/population/ins_constrained_population_2024.tif"
NODATA = -200.0


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def constrain_population(
    weights: np.ndarray,
    labels: np.ndarray,
    targets: dict[int, float],
    *,
    built_weights: np.ndarray | None = None,
    building_weights: np.ndarray | None = None,
    nodata: float = NODATA,
) -> tuple[np.ndarray, dict[int, dict[str, float | int | str]]]:
    """Scale defensible positive weights to each territory's official total.

    Population weights have priority. Built-up square metres are the governed
    fallback. A building-weight surface is accepted only when supplied by the
    caller; no implicit building count or uniform-area fallback exists.
    """
    if weights.shape != labels.shape:
        raise ValueError("weights and labels must have identical shapes")
    if built_weights is not None and built_weights.shape != labels.shape:
        raise ValueError("built_weights and labels must have identical shapes")
    if building_weights is not None and building_weights.shape != labels.shape:
        raise ValueError("building_weights and labels must have identical shapes")
    output = np.full(weights.shape, nodata, dtype=np.float32)
    audit: dict[int, dict[str, float | int | str]] = {}
    safe_weights = np.where(np.isfinite(weights) & (weights > 0), weights, 0.0)
    safe_built = (
        np.where(np.isfinite(built_weights) & (built_weights > 0), built_weights, 0.0)
        if built_weights is not None else None
    )
    safe_building = (
        np.where(np.isfinite(building_weights) & (building_weights > 0), building_weights, 0.0)
        if building_weights is not None else None
    )

    for label, target in sorted(targets.items()):
        cells = labels == label
        cell_count = int(np.count_nonzero(cells))
        if cell_count == 0:
            audit[label] = {"status": "unavailable", "cells": 0, "target": float(target), "output": 0.0, "difference": -float(target)}
            continue
        local_weights = safe_weights[cells].astype(np.float64, copy=False)
        weight_sum = float(local_weights.sum(dtype=np.float64))
        if weight_sum > 0:
            scaled = local_weights * (float(target) / weight_sum)
            method = "ghs_pop_weighted"
        elif safe_built is not None:
            local_built = safe_built[cells].astype(np.float64, copy=False)
            built_sum = float(local_built.sum(dtype=np.float64))
            if built_sum > 0:
                scaled = local_built * (float(target) / built_sum)
                method = "ghs_built_weighted"
            else:
                scaled = None
        else:
            scaled = None
        if scaled is None and safe_building is not None:
            local_building = safe_building[cells].astype(np.float64, copy=False)
            building_sum = float(local_building.sum(dtype=np.float64))
            if building_sum > 0:
                scaled = local_building * (float(target) / building_sum)
                method = "building_weighted"
        if scaled is None:
            audit[label] = {
                "status": "unavailable",
                "method": "unavailable",
                "cells": cell_count,
                "target": float(target),
                "output": 0.0,
                "difference": -float(target),
            }
            continue

        scaled32 = scaled.astype(np.float32)
        # Put the float32 rounding residual into the strongest cell so the COG
        # preserves the official total to practical floating-point tolerance.
        strongest = int(np.argmax(scaled32))
        scaled32[strongest] = np.float32(scaled32[strongest] + (float(target) - float(scaled32.sum(dtype=np.float64))))
        output[cells] = scaled32
        output_sum = float(output[cells].sum(dtype=np.float64))
        audit[label] = {
            "status": "available",
            "method": method,
            "cells": cell_count,
            "target": float(target),
            "output": output_sum,
            "difference": output_sum - float(target),
        }
    return output, audit


async def load_imadas(connection: asyncpg.Connection) -> list[dict[str, object]]:
    rows = await connection.fetch(
        """
        SELECT a.code,
               ST_AsGeoJSON(ST_MakeValid(a.geom)) AS geometry,
               MAX(v.value) FILTER (WHERE v.indicator_id = 'population_total') AS population_total
        FROM stage2.admin_unit a
        LEFT JOIN stage4.ins_value v
          ON (v.admin_code = a.code OR 'TN' || v.admin_code = a.code)
         AND v.indicator_id = 'population_total'
         AND v.admin_revision = 'stage7-admin-rgph2024-reconciled-v1'
        WHERE a.admin_level = 'imada'
        GROUP BY a.code, a.geom
        ORDER BY a.code
        """
    )
    return [dict(row) for row in rows]


def build_raster(
    source_path: Path,
    output_path: Path,
    imadas: list[dict[str, object]],
    audit_path: Path,
    built_source_path: Path | None = None,
    building_source_path: Path | None = None,
) -> dict[str, object]:
    from rio_cogeo.cogeo import cog_translate
    from rio_cogeo.profiles import cog_profiles

    with rasterio.open(source_path) as source:
        weights = source.read(1).astype(np.float64, copy=False)
        invalid = (~np.isfinite(weights)) | (weights == source.nodata)
        weights[invalid] = 0.0
        built_weights = None
        building_weights = None
        for weight_path, target_name in ((built_source_path, "built_weights"), (building_source_path, "building_weights")):
            if weight_path is None or not weight_path.exists():
                continue
            with rasterio.open(weight_path) as weight_source:
                if weight_source.shape != source.shape or weight_source.transform != source.transform or weight_source.crs != source.crs:
                    raise ValueError(f"{target_name} raster grid does not match GHS-POP source")
                values = weight_source.read(1).astype(np.float64, copy=False)
                values[(~np.isfinite(values)) | (values == weight_source.nodata)] = 0.0
            if target_name == "built_weights":
                built_weights = values
            else:
                building_weights = values
        geometries: list[tuple[dict[str, object], int]] = []
        targets: dict[int, float] = {}
        codes: dict[int, str] = {}
        missing_totals: list[str] = []
        missing_geometry: list[str] = []
        unavailable_geometry_targets: dict[str, float] = {}
        for label, row in enumerate(imadas, start=1):
            population = row["population_total"]
            if population is None:
                missing_totals.append(str(row["code"]))
                continue
            if row["geometry"] is None:
                missing_geometry.append(str(row["code"]))
                unavailable_geometry_targets[str(row["code"])] = float(population)
                continue
            geometry = json.loads(str(row["geometry"]))
            transformed = transform_geom("EPSG:4326", source.crs, geometry, precision=2)
            geometries.append((transformed, label))
            targets[label] = float(population)
            codes[label] = str(row["code"])

        labels = rasterize(
            geometries,
            out_shape=(source.height, source.width),
            transform=source.transform,
            fill=0,
            dtype="int32",
            all_touched=False,
        )
        constrained, audit_by_label = constrain_population(
            weights, labels, targets, built_weights=built_weights, building_weights=building_weights
        )
        profile = source.profile.copy()
        profile.update(dtype="float32", nodata=NODATA, count=1, compress="deflate", predictor=3, tiled=True)
        intermediate = output_path.with_suffix(".intermediate.tif")
        with rasterio.open(intermediate, "w", **profile) as target:
            target.write(constrained, 1)

    cog_translate(
        intermediate,
        output_path,
        cog_profiles.get("deflate"),
        in_memory=False,
        quiet=True,
        overview_resampling="average",
        config={"GDAL_NUM_THREADS": "ALL_CPUS"},
    )
    intermediate.unlink(missing_ok=True)

    audits = {codes[label]: values for label, values in audit_by_label.items()}
    unavailable = sorted(
        set(missing_geometry)
        | {code for code, values in audits.items() if values["status"] != "available"}
    )
    official_population_total = sum(targets.values()) + sum(unavailable_geometry_targets.values())
    published_official_population_total = sum(
        float(values["target"]) for values in audits.values() if values["status"] == "available"
    )
    max_abs_difference = max((abs(float(values["difference"])) for values in audits.values()), default=0.0)
    summary: dict[str, object] = {
        "artifact_id": ARTIFACT_ID,
        "method": "official INS RGPH 2024 imada totals constrained by governed positive spatial weights",
        "allocation_hierarchy": ["ghs_pop_weighted", "ghs_built_weighted", "building_weighted", "unavailable"],
        "allocation_method_counts": {
            method: (
                sum(values.get("method") == method for values in audits.values())
                + (len(missing_geometry) if method == "unavailable" else 0)
            )
            for method in ("ghs_pop_weighted", "ghs_built_weighted", "building_weighted", "unavailable")
        },
        "source_weight_role": "within-imada spatial allocation only",
        "territories_total": len(imadas),
        "territories_published": sum(values["status"] == "available" for values in audits.values()),
        "missing_official_totals": missing_totals,
        "territories_without_geometry": missing_geometry,
        "territories_without_raster_cells": unavailable,
        "official_population_total": official_population_total,
        "published_official_population_total": published_official_population_total,
        "unavailable_official_population_total": official_population_total - published_official_population_total,
        "raster_population_total": sum(float(values["output"]) for values in audits.values()),
        "max_abs_imada_difference": max_abs_difference,
        "tolerance": "max(0.01 inhabitants, 1e-6 of each official total)",
        "territories": audits,
    }
    failures = [
        code for code, values in audits.items()
        if values["status"] == "available"
        and abs(float(values["difference"])) > max(0.01, float(values["target"]) * 1e-6)
    ]
    if failures:
        raise RuntimeError(f"Mass-conservation audit failed: differences={failures[:10]}")
    audit_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    return summary


async def publish_catalog(connection: asyncpg.Connection, output_path: Path, summary: dict[str, object]) -> str:
    bucket = os.environ.get("S3_BUCKET", "smart-capex-stage1")
    checksum = sha256_file(output_path)
    local_store = os.environ.get("RASTER_LOCAL_STORE")
    if local_store:
        import shutil

        target = Path(local_store) / bucket / S3_KEY
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(output_path, target)
    else:
        import boto3
        from botocore.config import Config

        client = boto3.client(
            "s3",
            endpoint_url=os.environ["S3_ENDPOINT_URL"],
            aws_access_key_id=os.environ["S3_ACCESS_KEY"],
            aws_secret_access_key=os.environ["S3_SECRET_KEY"],
            region_name="us-east-1",
            config=Config(signature_version="s3v4", retries={"max_attempts": 3}),
        )
        client.upload_file(str(output_path), bucket, S3_KEY, ExtraArgs={"Metadata": {"sha256": checksum}})
    uri = f"s3://{bucket}/{S3_KEY}"
    metadata = {
        "storage_uri": uri,
        "artifact_sha256": checksum,
        "resolution": "100 m",
        "unit": "inhabitants/cell",
        "authority_category": "derived_official_tunisia",
        "official_constraint": "INS RGPH 2024 population_total at imada grain",
        "spatial_weight": "GHS-POP R2023A epoch 2025 positive-cell distribution",
        "admin_revision": "stage7-admin-rgph2024-reconciled-v1",
        "allocation_hierarchy": summary["allocation_hierarchy"],
        "allocation_method_counts": summary["allocation_method_counts"],
        "mass_conservation": {key: summary[key] for key in ("territories_published", "official_population_total", "raster_population_total", "max_abs_imada_difference", "tolerance")},
        "render_metadata": {"rescale": [0, 60], "colormap_name": "viridis", "colormap": None, "resampling": "bilinear", "nodata": NODATA},
        "published_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    async with connection.transaction():
        await connection.execute(
            """INSERT INTO catalog.dataset (id, title, source, provenance, license)
               VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (id) DO UPDATE SET title=EXCLUDED.title, source=EXCLUDED.source,
                 provenance=EXCLUDED.provenance, license=EXCLUDED.license""",
            DATASET_ID,
            "Population 2024 contrainte aux totaux INS par imada",
            "INS RGPH 2024 + European Commission JRC GHS-POP R2023A",
            "INS totals conserved per imada; GHS-POP used only as intra-imada spatial weights",
            "Derived product; source reuse conditions apply",
        )
        await connection.execute(
            """INSERT INTO catalog.dataset_version (id, dataset_id, version, reference_date, transformation_history)
               VALUES ($1, $2, 'v1', '2024', $3::jsonb)
               ON CONFLICT (id) DO UPDATE SET reference_date=EXCLUDED.reference_date,
                 transformation_history=EXCLUDED.transformation_history""",
            VERSION_ID,
            DATASET_ID,
            json.dumps([{"step": "dasymetric_constraint", "official_grain": "imada", "weight_surface": "GHS-POP R2023A epoch 2025", "mass_conservation": True}]),
        )
        await connection.execute(
            """INSERT INTO catalog.artifact (id, dataset_version_id, artifact_type, uri, checksum_sha256, crs, metadata)
               VALUES ($1, $2, 'cog', $3, $4, 'ESRI:54009', $5::jsonb)
               ON CONFLICT (id) DO UPDATE SET uri=EXCLUDED.uri, checksum_sha256=EXCLUDED.checksum_sha256,
                 crs=EXCLUDED.crs, metadata=EXCLUDED.metadata""",
            ARTIFACT_ID,
            VERSION_ID,
            uri,
            checksum,
            json.dumps(metadata),
        )
    return checksum


async def run(args: argparse.Namespace) -> None:
    connection = await asyncpg.connect(os.environ["DATABASE_URL"])
    try:
        imadas = await load_imadas(connection)
        summary = build_raster(
            args.source, args.output, imadas, args.audit,
            built_source_path=args.built_source,
            building_source_path=args.building_source,
        )
        checksum = await publish_catalog(connection, args.output, summary) if args.publish else sha256_file(args.output)
    finally:
        await connection.close()
    print(json.dumps({key: summary[key] for key in summary if key != "territories"}, indent=2, ensure_ascii=False))
    print(f"COG: {args.output} (sha256={checksum})")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, default=Path("data/stage4/phase2/final/stage4-ghsl-pop-2025-v1.tif"))
    parser.add_argument("--built-source", type=Path, default=Path("data/stage4/phase2/final/stage4-ghsl-builts-2025-v1.tif"))
    parser.add_argument("--building-source", type=Path, default=None)
    parser.add_argument("--output", type=Path, default=Path("external/phase7/derived/ins_constrained_population_2024.tif"))
    parser.add_argument("--audit", type=Path, default=Path("external/phase7/derived/ins_constrained_population_2024.audit.json"))
    parser.add_argument("--publish", action="store_true")
    args = parser.parse_args()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.audit.parent.mkdir(parents=True, exist_ok=True)
    return args


if __name__ == "__main__":
    asyncio.run(run(parse_args()))
