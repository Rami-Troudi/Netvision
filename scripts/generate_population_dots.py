#!/usr/bin/env python3
"""Generate deterministic statistical dots from the governed GHS-POP COG.

One base dot represents 100 modelled inhabitants. Thresholds are systematic
over positive source-cell mass in deterministic row-major order within the
governed Tunisia processing geometry. Stable low-discrepancy offsets place symbols
within their source cell and inside Tunisia; they are not people or household locations.
Output is external CSV plus a governed manifest.
"""

from __future__ import annotations

import argparse
import csv
import gzip
import hashlib
import json
import math
from collections.abc import Iterable, Iterator
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

BASE_UNIT = 100
METHOD_VERSION = "ghs-pop-systematic-v2"
BOUNDARY_METHOD = "cell-intersection-point-containment-v2"
BOUNDARY_CELL_POPULATION_POLICY = (
    "Full source-cell GHS-POP mass is accepted for a source cell having positive-area "
    "intersection with the governed Tunisia processing geometry."
)
DEFAULT_BOUNDARY = Path("data/stage4/phase2/work/tunisia-processing-boundary.geojson")


@dataclass(frozen=True)
class PopulationMassCell:
    cell_id: str
    value: float
    west: float
    south: float
    east: float
    north: float
    geometry: Any | None = None


@dataclass(frozen=True)
class PopulationDot:
    ordinal: int
    stable_id: str
    cohort: int
    longitude: float
    latitude: float
    source_cell_id: str
    source_cell_value: float


def van_der_corput(index: int, base: int) -> float:
    result = 0.0
    denominator = 1.0
    while index:
        index, remainder = divmod(index, base)
        denominator *= base
        result += remainder / denominator
    return result


def candidate_offsets(ordinal: int, retry_index: int = 0) -> tuple[float, float]:
    """Generate deterministic (u, v) in [0.01, 0.99] using low-discrepancy sequences."""
    if retry_index == 0:
        u = van_der_corput(ordinal, 2)
        v = van_der_corput(ordinal, 3)
    else:
        u = van_der_corput(ordinal * 31 + retry_index * 17, 2)
        v = van_der_corput(ordinal * 37 + retry_index * 19, 3)
    u = 0.01 + 0.98 * u
    v = 0.01 + 0.98 * v
    return (u, v)


def load_boundary_geometry(path: Path) -> Any:
    """Load and validate a boundary geometry from GeoJSON.

    Supports FeatureCollection, Feature, Polygon, MultiPolygon, GeometryCollection.
    """
    from shapely.geometry import shape
    from shapely.ops import unary_union
    from shapely.validation import make_valid

    if not path.exists():
        raise FileNotFoundError(f"Boundary file not found: {path}")

    data = json.loads(path.read_text(encoding="utf-8"))
    geom_type = data.get("type")
    if geom_type == "FeatureCollection":
        features = data.get("features", [])
        if not features:
            raise ValueError("FeatureCollection has no features")
        geoms = [shape(f["geometry"]) for f in features if f.get("geometry")]
        if not geoms:
            raise ValueError("No valid feature geometries in FeatureCollection")
        geom = unary_union(geoms) if len(geoms) > 1 else geoms[0]
    elif geom_type == "Feature":
        if not data.get("geometry"):
            raise ValueError("Feature has no geometry")
        geom = shape(data["geometry"])
    elif geom_type in ("Polygon", "MultiPolygon", "GeometryCollection"):
        geom = shape(data)
    else:
        raise ValueError(f"Unsupported boundary GeoJSON type: {geom_type}")

    if not geom.is_valid:
        geom = make_valid(geom)
    if geom.is_empty:
        raise ValueError("Boundary geometry is empty")
    return geom


def transform_boundary_to_crs(
    boundary_4326: Any,
    target_crs: str,
    source_crs: str = "EPSG:4326",
) -> Any:
    """Transform boundary geometry to raster CRS once."""
    import pyproj
    from shapely.ops import transform
    from shapely.validation import make_valid

    transformer = pyproj.Transformer.from_crs(source_crs, target_crs, always_xy=True)
    transformed = transform(transformer.transform, boundary_4326)
    if not transformed.is_valid:
        transformed = make_valid(transformed)
    return transformed


def place_dot_in_cell(
    cell_bounds: tuple[float, float, float, float],
    boundary_geom: Any | None,
    prep_boundary: Any | None,
    is_contained: bool,
    ordinal: int,
    max_retries: int = 24,
) -> tuple[float, float]:
    """Deterministically place a dot inside cell bounds and strictly inside boundary.

    Fails closed by raising RuntimeError if an inside-boundary point cannot be placed.
    """
    minx, miny, maxx, maxy = cell_bounds

    if is_contained or boundary_geom is None:
        u, v = candidate_offsets(ordinal, 0)
        return (minx + u * (maxx - minx), miny + v * (maxy - miny))

    from shapely.geometry import Point, box

    for retry in range(max_retries):
        u, v = candidate_offsets(ordinal, retry)
        x = minx + u * (maxx - minx)
        y = miny + v * (maxy - miny)
        pt = Point(x, y)
        if (
            prep_boundary is not None and prep_boundary.contains(pt)
        ) or boundary_geom.intersects(pt):
            return (x, y)

    cell_box = box(minx, miny, maxx, maxy)
    intersection = cell_box.intersection(boundary_geom)
    if not intersection.is_empty and intersection.area > 0.0:
        rep = intersection.representative_point()
        pt = Point(rep.x, rep.y)
        if (
            prep_boundary is not None and prep_boundary.contains(pt)
        ) or boundary_geom.intersects(pt):
            return (rep.x, rep.y)

    raise RuntimeError(
        f"Cannot deterministically place population dot inside boundary for cell bounds {cell_bounds} at ordinal {ordinal}"
    )


def generate_dots(
    cells: Iterable[PopulationMassCell],
    base_unit: int = BASE_UNIT,
    boundary: Any | None = None,
) -> Iterator[PopulationDot]:
    """Stream deterministic population dots from eligible positive-area cells.

    Accumulates mass ONLY from cells that have positive-area intersection with the
    governed boundary. Places dots deterministically within the source cell and inside the boundary.
    """
    if base_unit != BASE_UNIT:
        raise ValueError(f"Governed population base unit is fixed to {BASE_UNIT}")

    prep_boundary = None
    if boundary is not None:
        try:
            import shapely.prepared

            prep_boundary = shapely.prepared.prep(boundary)
        except (ImportError, AttributeError):
            pass

    cumulative = 0.0
    ordinal = 1
    threshold = float(base_unit)

    for cell in cells:
        if not math.isfinite(cell.value) or cell.value <= 0:
            continue

        cell_bounds = (cell.west, cell.south, cell.east, cell.north)
        is_contained = False

        if boundary is not None:
            cell_geom = cell.geometry
            if cell_geom is None:
                try:
                    from shapely.geometry import box

                    cell_geom = box(*cell_bounds)
                except ImportError:
                    pass

            if cell_geom is not None:
                if prep_boundary is not None:
                    if not prep_boundary.intersects(cell_geom):
                        continue
                    if prep_boundary.contains(cell_geom):
                        is_contained = True
                    else:
                        intersection = cell_geom.intersection(boundary)
                        if intersection.is_empty or intersection.area <= 0.0:
                            continue
                        is_contained = False
                elif not boundary.intersects(cell_geom):
                    continue
                else:
                    if boundary.contains(cell_geom):
                        is_contained = True
                    else:
                        intersection = cell_geom.intersection(boundary)
                        if intersection.is_empty or intersection.area <= 0.0:
                            continue
                        is_contained = False

        next_cumulative = cumulative + cell.value
        while threshold <= next_cumulative:
            x, y = place_dot_in_cell(
                cell_bounds=cell_bounds,
                boundary_geom=boundary,
                prep_boundary=prep_boundary,
                is_contained=is_contained,
                ordinal=ordinal,
            )
            yield PopulationDot(
                ordinal=ordinal,
                stable_id=f"ghspop100:{ordinal:012d}",
                cohort=ordinal % 10,
                longitude=round(x, 7),
                latitude=round(y, 7),
                source_cell_id=cell.cell_id,
                source_cell_value=cell.value,
            )
            ordinal += 1
            threshold = float(ordinal * base_unit)
        cumulative = next_cumulative


def visible_for_unit(dot: PopulationDot, unit: int) -> bool:
    if unit not in (100, 500, 1000):
        raise ValueError("unit must be 100, 500, or 1000")
    return dot.ordinal % (unit // BASE_UNIT) == 0


def manifest_counts(
    total_population: float,
    dots: Iterable[PopulationDot],
    base_unit: int = BASE_UNIT,
) -> dict[str, float | int]:
    if base_unit != BASE_UNIT:
        raise ValueError(f"Governed population base unit is fixed to {BASE_UNIT}")
    base_dot_count = 0
    count_100 = 0
    count_500 = 0
    count_1000 = 0
    for dot in dots:
        base_dot_count += 1
        if visible_for_unit(dot, 100):
            count_100 += 1
        if visible_for_unit(dot, 500):
            count_500 += 1
        if visible_for_unit(dot, 1000):
            count_1000 += 1
    represented = base_dot_count * BASE_UNIT
    residual = max(0.0, round(total_population - represented, 6))
    return {
        "source_population": total_population,
        "base_dot_count": base_dot_count,
        "represented_population": represented,
        "residual_population": residual,
        "dot_count_100": count_100,
        "dot_count_500": count_500,
        "dot_count_1000": count_1000,
    }


def sha256_file(path: Path, chunk_size: int = 1024 * 1024) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(chunk_size), b""):
            digest.update(chunk)
    return digest.hexdigest()


def stream_eligible_raster_cells(
    dataset: Any,
    boundary_raster: Any,
    prep_boundary: Any,
) -> Iterator[tuple[str, float, tuple[float, float, float, float], bool]]:
    """Stream eligible positive cells intersecting the boundary in raster CRS."""
    import rasterio.windows
    from shapely.geometry import box

    transform = dataset.transform
    nodata = dataset.nodata
    b_minx, b_miny, b_maxx, b_maxy = boundary_raster.bounds

    for _, window in dataset.block_windows(1):
        win_bounds = rasterio.windows.bounds(window, transform)
        if (
            win_bounds[0] > b_maxx
            or win_bounds[2] < b_minx
            or win_bounds[1] > b_maxy
            or win_bounds[3] < b_miny
        ):
            continue

        values = dataset.read(1, window=window, masked=True)
        rows, cols = (values > 0).nonzero()
        if len(rows) == 0:
            continue

        for local_row, local_col in zip(rows, cols):
            val = float(values[local_row, local_col])
            if (
                not math.isfinite(val)
                or (nodata is not None and val == nodata)
                or val <= 0
            ):
                continue

            row = int(window.row_off + local_row)
            col = int(window.col_off + local_col)
            c_bounds = rasterio.windows.bounds(
                rasterio.windows.Window(col, row, 1, 1), transform
            )

            if (
                c_bounds[0] > b_maxx
                or c_bounds[2] < b_minx
                or c_bounds[1] > b_maxy
                or c_bounds[3] < b_miny
            ):
                continue

            cell_box = box(*c_bounds)
            if not prep_boundary.intersects(cell_box):
                continue

            if prep_boundary.contains(cell_box):
                is_contained = True
            else:
                intersection = cell_box.intersection(boundary_raster)
                if intersection.is_empty or intersection.area <= 0.0:
                    continue
                is_contained = False

            yield (f"r{row}c{col}", val, c_bounds, is_contained)


def process_raster_and_write_dots(
    source_path: Path,
    output_path: Path,
    boundary_path: Path,
    source_revision: str,
) -> dict[str, Any]:
    """Process raster in streaming blocks, write dots, and produce manifest."""
    import pyproj
    import rasterio
    import shapely.prepared

    output_path.parent.mkdir(parents=True, exist_ok=True)
    source_sha = sha256_file(source_path)
    boundary_sha = sha256_file(boundary_path)
    boundary_4326 = load_boundary_geometry(boundary_path)

    with rasterio.open(source_path) as dataset:
        if dataset.crs is None:
            raise ValueError("GHS-POP source CRS is required")
        source_crs = str(dataset.crs)
        nodata = dataset.nodata

        boundary_raster = transform_boundary_to_crs(boundary_4326, source_crs)
        prep_boundary = shapely.prepared.prep(boundary_raster)
        to_4326 = pyproj.Transformer.from_crs(dataset.crs, "EPSG:4326", always_xy=True)

        cumulative = 0.0
        ordinal = 1
        threshold = float(BASE_UNIT)
        total_eligible_population = 0.0
        dot_count = 0
        dot_count_100 = 0
        dot_count_500 = 0
        dot_count_1000 = 0

        fieldnames = [
            "ordinal",
            "stable_id",
            "cohort",
            "longitude",
            "latitude",
            "source_cell_id",
            "source_cell_value",
        ]

        with gzip.open(output_path, "wt", encoding="utf-8", newline="") as stream:
            writer = csv.DictWriter(stream, fieldnames=fieldnames)
            writer.writeheader()

            for cell_id, val, c_bounds, is_contained in stream_eligible_raster_cells(
                dataset, boundary_raster, prep_boundary
            ):
                total_eligible_population += val
                next_cumulative = cumulative + val

                while threshold <= next_cumulative:
                    xr, yr = place_dot_in_cell(
                        cell_bounds=c_bounds,
                        boundary_geom=boundary_raster,
                        prep_boundary=prep_boundary,
                        is_contained=is_contained,
                        ordinal=ordinal,
                    )
                    lon, lat = to_4326.transform(xr, yr)
                    dot = PopulationDot(
                        ordinal=ordinal,
                        stable_id=f"ghspop100:{ordinal:012d}",
                        cohort=ordinal % 10,
                        longitude=round(lon, 7),
                        latitude=round(lat, 7),
                        source_cell_id=cell_id,
                        source_cell_value=val,
                    )
                    writer.writerow(asdict(dot))
                    dot_count += 1
                    dot_count_100 += 1
                    if ordinal % 5 == 0:
                        dot_count_500 += 1
                    if ordinal % 10 == 0:
                        dot_count_1000 += 1

                    ordinal += 1
                    threshold = float(ordinal * BASE_UNIT)

                cumulative = next_cumulative

    output_sha = sha256_file(output_path)
    represented_pop = dot_count * BASE_UNIT
    residual_pop = max(0.0, round(total_eligible_population - represented_pop, 6))

    manifest = {
        "method_version": METHOD_VERSION,
        "source_dataset": "JRC GHS-POP R2023A epoch 2025",
        "source_revision": source_revision,
        "source_sha256": source_sha,
        "source_crs": source_crs,
        "source_nodata": nodata,
        "boundary_path": str(boundary_path),
        "boundary_sha256": boundary_sha,
        "boundary_crs": "EPSG:4326",
        "boundary_method": BOUNDARY_METHOD,
        "boundary_cell_population_policy": BOUNDARY_CELL_POPULATION_POLICY,
        "base_unit": BASE_UNIT,
        "source_population": round(total_eligible_population, 4),
        "base_dot_count": dot_count,
        "represented_population": represented_pop,
        "residual_population": residual_pop,
        "dot_count_100": dot_count_100,
        "dot_count_500": dot_count_500,
        "dot_count_1000": dot_count_1000,
        "output": str(output_path),
        "output_sha256": output_sha,
        "semantics": "Statistical symbols; positions do not represent people or households.",
    }
    manifest_path = output_path.with_suffix(".manifest.json")
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Generate deterministic population dots"
    )
    parser.add_argument(
        "--source", type=Path, required=True, help="Path to GHS-POP COG raster"
    )
    parser.add_argument(
        "--output", type=Path, required=True, help="Path to output .csv.gz file"
    )
    parser.add_argument(
        "--source-revision", required=True, help="Source revision identifier"
    )
    parser.add_argument(
        "--boundary",
        type=Path,
        default=DEFAULT_BOUNDARY,
        help="Path to Tunisia processing boundary GeoJSON",
    )
    args = parser.parse_args()

    manifest = process_raster_and_write_dots(
        source_path=args.source,
        output_path=args.output,
        boundary_path=args.boundary,
        source_revision=args.source_revision,
    )
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    main()
