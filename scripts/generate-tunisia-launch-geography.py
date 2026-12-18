#!/usr/bin/env python3
"""Generate the launch SVG from governed provisional-derived geography.

The output is decorative. It must not be described as official INS/JORT
administrative authority geometry.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "data/stage2/provisional/governorates.geojson"
OUTPUT = ROOT / "apps/web/src/assets/tunisiaGeography.ts"
WIDTH = 400.0
HEIGHT = 850.0
PADDING = 20.0


def mercator(lon: float, lat: float) -> tuple[float, float]:
    latitude = max(-85.05112878, min(85.05112878, lat))
    return math.radians(lon), math.log(math.tan(math.pi / 4 + math.radians(latitude) / 2))


def geometry_rings(geometry: dict) -> list[list[tuple[float, float]]]:
    polygons = [geometry["coordinates"]] if geometry["type"] == "Polygon" else geometry["coordinates"]
    return [
        [mercator(float(point[0]), float(point[1])) for point in ring]
        for polygon in polygons
        for ring in polygon
        if len(ring) >= 4
    ]


def render() -> str:
    source_bytes = SOURCE.read_bytes()
    collection = json.loads(source_bytes)
    features = collection["features"]
    projected = [
        point
        for feature in features
        for ring in geometry_rings(feature["geometry"])
        for point in ring
    ]
    min_x = min(point[0] for point in projected)
    max_x = max(point[0] for point in projected)
    min_y = min(point[1] for point in projected)
    max_y = max(point[1] for point in projected)
    scale = min(
        (WIDTH - 2 * PADDING) / (max_x - min_x),
        (HEIGHT - 2 * PADDING) / (max_y - min_y),
    )
    offset_x = (WIDTH - (max_x - min_x) * scale) / 2
    offset_y = (HEIGHT - (max_y - min_y) * scale) / 2

    def path_for(rings: list[list[tuple[float, float]]]) -> str:
        paths: list[str] = []
        for ring in rings:
            points = [
                (offset_x + (x - min_x) * scale, offset_y + (max_y - y) * scale)
                for x, y in ring
            ]
            head, *tail = points
            path = f"M{head[0]:.1f},{head[1]:.1f}"
            path += "".join(f"L{x:.1f},{y:.1f}" for x, y in tail)
            paths.append(path + "Z")
        return "".join(paths)

    governorates = [
        {
            "code": feature["properties"]["adm2_pcode"],
            "name": feature["properties"]["adm2_name"],
            "path": path_for(geometry_rings(feature["geometry"])),
        }
        for feature in features
    ]
    digest = hashlib.sha256(source_bytes).hexdigest()
    payload = json.dumps(governorates, ensure_ascii=True, indent=2)
    return (
        "/**\n"
        " * Generated decorative geometry for the launch canvas.\n"
        " * Source: data/stage2/provisional/governorates.geojson (provisional-derived 2022).\n"
        f" * Source SHA-256: {digest}.\n"
        f" * Projection: Web Mercator; viewBox=\"0 0 {int(WIDTH)} {int(HEIGHT)}\"; "
        f"{len(features)} features; no simplification.\n"
        " */\n\n"
        "export interface GovernorateGeometry {\n"
        "  code: string;\n"
        "  name: string;\n"
        "  path: string;\n"
        "}\n\n"
        f"export const TUNISIA_VIEWBOX = \"0 0 {int(WIDTH)} {int(HEIGHT)}\";\n\n"
        f"export const TUNISIA_GOVERNORATES: GovernorateGeometry[] = {payload};\n"
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="Fail if the committed asset is stale")
    args = parser.parse_args()
    generated = render()
    if args.check:
        if OUTPUT.read_text(encoding="utf-8") != generated:
            raise SystemExit("launch geography is stale; regenerate it")
        print("launch geography is reproducible")
        return
    OUTPUT.write_text(generated, encoding="utf-8")
    print(f"generated {OUTPUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
