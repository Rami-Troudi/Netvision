#!/usr/bin/env python3
"""Measure Martin MVT tile delivery characteristics for representative z14 and z15 areas.

Evaluates tile byte size, feature count, and response latency across dense urban,
coastal, interior, rural, and desert settlements to provide empirical LOD justification.
"""
from __future__ import annotations

import gzip
import json
import math
import time
import urllib.request
from pathlib import Path
from typing import Any

REPRESENTATIVE_LOCATIONS = [
    {"name": "Tunis Centre / Médina (Dense Urban)", "lat": 36.8000, "lon": 10.1800, "category": "dense_urban"},
    {"name": "Sfax Ville (Industrial / Port)", "lat": 34.7400, "lon": 10.7600, "category": "dense_urban"},
    {"name": "Sousse Ville (Coastal Sahel)", "lat": 35.8300, "lon": 10.6400, "category": "coastal_urban"},
    {"name": "Kairouan Centre (Interior City)", "lat": 35.6780, "lon": 10.0960, "category": "interior_city"},
    {"name": "Béja / Medjerda (Rural Agricultural)", "lat": 36.7250, "lon": 9.1810, "category": "rural_agricultural"},
    {"name": "Tataouine / Remada (Sparse Desert)", "lat": 32.9200, "lon": 10.4500, "category": "sparse_desert"},
]


def deg2num(lat_deg: float, lon_deg: float, zoom: int) -> tuple[int, int]:
    lat_rad = math.radians(lat_deg)
    n = 2.0 ** zoom
    xtile = int((lon_deg + 180.0) / 360.0 * n)
    ytile = int((1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n)
    return (xtile, ytile)


def fetch_tile(martin_url: str, zoom: int, x: int, y: int) -> dict[str, Any]:
    url = f"{martin_url}/buildings-v1/{zoom}/{x}/{y}"
    t0 = time.perf_counter()
    req = urllib.request.Request(url, headers={"Accept-Encoding": "gzip"})
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            raw_bytes = resp.read()
            status = resp.status
    except urllib.error.HTTPError as err:
        return {"status": err.code, "bytes": 0, "latency_ms": 0, "error": str(err), "url": url}
    except Exception as exc:
        return {"status": 0, "bytes": 0, "latency_ms": 0, "error": str(exc), "url": url}

    duration_ms = round((time.perf_counter() - t0) * 1000, 2)
    return {
        "status": status,
        "bytes": len(raw_bytes),
        "latency_ms": duration_ms,
        "url": url,
        "zoom": zoom,
        "x": x,
        "y": y,
    }


def main() -> None:
    martin_url = "http://localhost:3000"
    results: list[dict[str, Any]] = []

    print(f"Measuring representative tile delivery against Martin ({martin_url})...", flush=True)

    for loc in REPRESENTATIVE_LOCATIONS:
        for zoom in [14, 15]:
            x, y = deg2num(loc["lat"], loc["lon"], zoom)
            # Warm up once
            fetch_tile(martin_url, zoom, x, y)
            # Measure
            sample = fetch_tile(martin_url, zoom, x, y)
            record = {
                "location": loc["name"],
                "category": loc["category"],
                "zoom": zoom,
                "tile": f"{zoom}/{x}/{y}",
                "bytes": sample["bytes"],
                "kbytes": round(sample["bytes"] / 1024, 2),
                "latency_ms": sample["latency_ms"],
                "http_status": sample["status"],
            }
            results.append(record)
            print(f"[{loc['category']}] {loc['name']} z{zoom} ({zoom}/{x}/{y}): {record['kbytes']} KB, {record['latency_ms']} ms", flush=True)

    out_path = Path("analysis/phase3/building_lod_measurements.json")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps({"measured_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "samples": results}, indent=2) + "\n")
    print(f"\nSaved LOD measurements to {out_path}")


if __name__ == "__main__":
    main()
