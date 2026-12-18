#!/usr/bin/env python3
"""Acquire the public Ministry/DGAR references used by Stage 7 reconciliation."""

from __future__ import annotations

import argparse
import hashlib
import json
import tempfile
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

SOURCES = {
    "delegation_counts.html": "https://opendata.interieur.gov.tn/fr/catalog/nombre-de-delegations-par-gouvernorat/downloads.html",
    "delegations.html": "https://opendata.interieur.gov.tn/fr/catalog/delegations-par-gouvernorats-de-la-republique",
    "sector_counts.html": "https://opendata.interieur.gov.tn/fr/catalog/nombre-de-secteurs-par-gouvernorat/downloads.html",
    "sectors_ar.html": "https://opendata.interieur.gov.tn/ar/catalog/secteurs-territoriaux-par-gouvernorat-et-delegation",
}


def sha256(path: Path) -> str:
    return hashlib.file_digest(path.open("rb"), "sha256").hexdigest()


def acquire(url: str, target: Path) -> dict[str, object]:
    if target.exists() and target.stat().st_size > 0:
        return {"filename": target.name, "url": url, "sha256": sha256(target), "bytes": target.stat().st_size, "status": "present_verified"}
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=target.parent, prefix=f".{target.name}.", delete=False) as stream:
        temporary = Path(stream.name)
    try:
        request = urllib.request.Request(url, headers={"User-Agent": "Smart-CapEx-Stage7-rebuild/1.0"})
        with urllib.request.urlopen(request, timeout=60) as response, temporary.open("wb") as output:
            output.write(response.read())
        if temporary.stat().st_size == 0:
            raise RuntimeError(f"empty response from {url}")
        temporary.replace(target)
    except (OSError, urllib.error.URLError, urllib.error.HTTPError) as exc:
        temporary.unlink(missing_ok=True)
        raise RuntimeError(f"could not acquire {url}: {exc}") from exc
    return {"filename": target.name, "url": url, "sha256": sha256(target), "bytes": target.stat().st_size, "status": "acquired"}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("external/phase7/admin/ministry"))
    parser.add_argument("--manifest", type=Path, default=Path("external/phase7/admin/ministry_acquisition_manifest.json"))
    args = parser.parse_args()
    records = []
    for filename, url in SOURCES.items():
        print(f"acquiring {filename}", flush=True)
        records.append(acquire(url, args.output / filename))
    args.manifest.parent.mkdir(parents=True, exist_ok=True)
    args.manifest.write_text(json.dumps({
        "schema_version": 1,
        "provider": "Ministry/DGAR Tunisia open-data catalog",
        "acquired_at": datetime.now(timezone.utc).isoformat(),
        "sources": records,
    }, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {args.manifest}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
