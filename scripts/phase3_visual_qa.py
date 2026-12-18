#!/usr/bin/env python3
"""Build a compact satellite + Overture footprint visual-QA set.

Projects footprints using AOI-specific render bounds, constrains footprints
to the accepted Tunisia processing geometry, and records structured generation
and review states.
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import urllib.request
from pathlib import Path
from typing import Any




def imagery_url(bounds: tuple[float, float, float, float], width: int = 400, height: int = 300) -> str:
    bbox = ",".join(f"{value:.6f}" for value in bounds)
    return (
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export"
        f"?bbox={bbox}&bboxSR=4326&imageSR=4326&size={width},{height}&format=jpg&f=image"
    )


def pixel(coord: tuple[float, float], bounds: tuple[float, float, float, float], width: int = 400, height: int = 300) -> tuple[int, int]:
    minx, miny, maxx, maxy = bounds
    x = round((coord[0] - minx) / (maxx - minx) * (width - 1))
    y = round((maxy - coord[1]) / (maxy - miny) * (height - 1))
    return (x, y)


def build_aoi_list(
    gov_path: Path = Path("data/stage2/provisional/governorates.geojson"),
    suspicious_path: Path = Path("analysis/phase3/suspicious_built_without_footprints.csv"),
    boundary_path: Path = Path("data/stage4/phase2/work/tunisia-processing-boundary.geojson"),
) -> list[dict[str, Any]]:
    from shapely.geometry import box

    gov_data = json.loads(gov_path.read_text())
    aois: list[dict[str, Any]] = []

    # 24 governorate centers
    for feature in gov_data["features"]:
        props = feature["properties"]
        lon, lat = float(props["center_lon"]), float(props["center_lat"])
        geom = box(lon - 0.0125, lat - 0.009, lon + 0.0125, lat + 0.009)
        aois.append({
            "id": f"gov-{props['adm2_pcode']}",
            "label": props["adm2_name"],
            "context": "governorate-center",
            "lon": lon,
            "lat": lat,
            "geometry": geom,
            "bounds": tuple(geom.bounds),
            "governorate": props["adm2_name"],
        })

    # Top 8 suspicious cells
    if suspicious_path.exists():
        suspicious_rows = list(csv.DictReader(suspicious_path.open()))[:8]
        for index, row in enumerate(suspicious_rows, start=1):
            lon, lat = float(row["lon"]) + 0.125, float(row["lat"]) + 0.125
            geom = box(lon - 0.0125, lat - 0.009, lon + 0.0125, lat + 0.009)
            gov_name = row["governorate"]
            if gov_name == "UNASSIGNED":
                gov_name = "Zone frontière (non assignée)"
            aois.append({
                "id": f"suspicious-{index:02d}",
                "label": f"Cellule GHSL suspecte {index:02d}",
                "context": "ghsl-built-positive-under-10-footprints",
                "lon": lon,
                "lat": lat,
                "geometry": geom,
                "bounds": tuple(geom.bounds),
                "governorate": gov_name,
            })

    return aois


def main() -> None:
    import pyarrow.parquet as pq
    from PIL import Image, ImageDraw
    from shapely import from_wkb
    from shapely.geometry import box, shape
    from shapely.strtree import STRtree

    parser = argparse.ArgumentParser(description="Generate visual QA imagery for Phase 3A buildings")
    parser.add_argument("--source", type=Path, required=True, help="Overture GeoParquet extract")
    parser.add_argument("--out", type=Path, default=Path("analysis/phase3/visual_qa"), help="Output directory")
    parser.add_argument("--boundary", type=Path, default=Path("data/stage4/phase2/work/tunisia-processing-boundary.geojson"), help="Tunisia boundary")
    parser.add_argument("--skip-download", action="store_true", help="Skip re-downloading existing imagery")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)

    boundary_data = json.loads(args.boundary.read_text())
    boundary = shape(
        boundary_data["features"][0]["geometry"]
        if boundary_data.get("type") == "FeatureCollection"
        else boundary_data
    )

    aois = build_aoi_list()

    # Step 1: Fetch satellite base imagery for all AOIs
    for aoi in aois:
        bounds = aoi["bounds"]
        image_path = args.out / f"{aoi['id']}.jpg"
        if args.skip_download and image_path.exists():
            image = Image.open(image_path).convert("RGB")
        else:
            url = imagery_url(bounds)
            try:
                raw_bytes = urllib.request.urlopen(url, timeout=30).read()
                image = Image.open(io.BytesIO(raw_bytes)).convert("RGB")
            except Exception as exc:
                print(f"Warning: Failed to download imagery for {aoi['id']}: {exc}, using placeholder")
                image = Image.new("RGB", (400, 300), (30, 41, 59))
        aoi["footprint_count"] = 0
        aoi["image_file"] = f"{aoi['id']}.jpg"
        aoi["_image"] = image

    # Step 2: Overlay footprints using STRICT AOI-SPECIFIC bounds
    aoi_tree = STRtree([aoi["geometry"] for aoi in aois])
    parquet = pq.ParquetFile(args.source)
    for batch in parquet.iter_batches(batch_size=100_000, columns=["geometry", "bbox"]):
        data = batch.to_pydict()
        for raw_geometry, bbox in zip(data["geometry"], data["bbox"]):
            if not bbox:
                continue
            feature_box = box(bbox["xmin"], bbox["ymin"], bbox["xmax"], bbox["ymax"])
            intersecting_aoi_indices = aoi_tree.query(feature_box, predicate="intersects")
            if len(intersecting_aoi_indices) == 0:
                continue

            geometry = from_wkb(raw_geometry)
            # Ensure footprint intersects accepted Tunisia boundary
            if not geometry.intersects(boundary):
                continue

            for aoi_index in intersecting_aoi_indices:
                aoi = aois[int(aoi_index)]
                target = aoi["geometry"]
                if not geometry.intersects(target):
                    continue
                if aoi["footprint_count"] >= 2500:
                    continue

                image = aoi["_image"]
                draw = ImageDraw.Draw(image, "RGBA")
                polygons = list(geometry.geoms) if geometry.geom_type == "MultiPolygon" else [geometry]
                for polygon in polygons:
                    # CRITICAL FIX: use aoi["bounds"] specific to THIS aoi, never a stale global variable
                    coords = [pixel(point, aoi["bounds"], width=400, height=300) for point in polygon.exterior.coords]
                    draw.line(coords, fill=(255, 121, 0, 220), width=2)
                aoi["footprint_count"] += 1

    # Step 3: Save individual images
    for aoi in aois:
        image = aoi.pop("_image")
        image.save(args.out / str(aoi["image_file"]), quality=90)

    # Step 4: Generate grid sheets (4 per sheet)
    sheets: list[str] = []
    for offset in range(0, len(aois), 4):
        group = aois[offset:offset + 4]
        sheet = Image.new("RGB", (800, 660), "white")
        draw = ImageDraw.Draw(sheet)
        for pos, aoi in enumerate(group):
            image = Image.open(args.out / str(aoi["image_file"])).convert("RGB")
            x, y = (pos % 2) * 400, (pos // 2) * 330
            sheet.paste(image, (x, y))
            draw.rectangle((x, y, x + 399, y + 299), outline=(255, 121, 0), width=2)
            draw.text((x + 8, y + 306), f"{aoi['label']} · {aoi['footprint_count']} footprints", fill=(15, 23, 42))
        sheet_name = f"sheet-{offset // 4 + 1:02d}.jpg"
        sheet.save(args.out / sheet_name, quality=90)
        sheets.append(sheet_name)

    # Step 5: Read existing review status if available to preserve manual annotations
    existing_reviews: dict[str, dict[str, Any]] = {}
    manifest_file = args.out / "aoi_manifest.json"
    if manifest_file.exists():
        try:
            prev_data = json.loads(manifest_file.read_text())
            for item in prev_data.get("aois", []):
                if "id" in item and item.get("review_status") not in (None, "pending_manual_review", "unreviewed"):
                    existing_reviews[item["id"]] = {
                        "review_status": item.get("review_status"),
                        "review_details": item.get("review_details", {}),
                    }
        except Exception:
            pass

    manifest_aois = []
    for aoi in aois:
        item = {key: value for key, value in aoi.items() if key != "geometry"}
        item.update({
            "imagery_provider": "Esri World Imagery",
            "generation_status": "generated",
            "review_status": existing_reviews.get(aoi["id"], {}).get("review_status", "unreviewed"),
            "review_details": existing_reviews.get(aoi["id"], {}).get("review_details", {
                "obvious_alignment_problem": False,
                "obvious_missing_cluster": False,
                "obvious_false_footprint_pattern": False,
                "fragmentation_or_merging_issue": False,
                "imagery_limitation": False,
                "notes": "",
            }),
        })
        manifest_aois.append(item)

    manifest_payload = {
        "count": len(manifest_aois),
        "aois": manifest_aois,
        "method": "ArcGIS World Imagery export with Overture WKB footprint outlines projected using per-AOI bounding boxes",
        "sheets": sheets,
    }
    manifest_file.write_text(json.dumps(manifest_payload, indent=2) + "\n")
    print(json.dumps({"aois": len(aois), "sheets": len(sheets), "output": str(args.out)}, indent=2))


if __name__ == "__main__":
    main()
