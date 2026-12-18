#!/usr/bin/env python3
"""Acquire the official INS RGPH 2024 enrichment workbooks.

The downloaded workbooks are external inputs.  This script records their
identity and provenance in a small JSON manifest while keeping the raw files
outside Git.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import time
import urllib.error
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path

SOURCE_PAGE = "https://www.ins.tn/enquetes/recensement-general-de-la-population-et-de-lhabitat-2024-analyses-thematiques"
WORKBOOKS = {
    "Nombre de Logements par Secteurs.xlsx": "https://www.ins.tn/sites/default/files-ftp3/files/2025-11/Nombre%20de%20Logements%20par%20Secteurs.xlsx",
    "Nombre de menages par Secteurs.xlsx": "https://www.ins.tn/sites/default/files-ftp3/files/2025-11/Nombre%20de%20m%C3%A9nages%20par%20Secteurs.xlsx",
    "Pourcentage logements date construction.xlsx": "https://www.ins.tn/sites/default/files-ftp3/files/2025-09/Pourcentage%20des%20logements%20par%20date%20de%20fin%20de%20construction%20de%20logement_Final.xlsx",
    "Pourcentage logements mode occupation.xlsx": "https://www.ins.tn/sites/default/files-ftp3/files/2025-09/Pourcentage%20des%20logements%20par%20mode%20d%27occupation%20de%20logement_Final.xlsx",
    "Pourcentage logements nombre pieces.xlsx": "https://www.ins.tn/sites/default/files-ftp3/files/2025-09/Pourcentage%20des%20logements%20par%20nombre%20de%20pi%C3%A8ces%20dans%20le%20logement_Final_0.xlsx",
    "Pourcentage logements superficie.xlsx": "https://www.ins.tn/sites/default/files-ftp3/files/2025-09/Pourcentage%20des%20logements%20par%20superficie%20couverte%20du%20logement-Final.xlsx",
    "Pourcentage logements type.xlsx": "https://www.ins.tn/sites/default/files-ftp3/files/2025-09/Pourcentage%20des%20logements%20par%20type%20de%20logement_Final.xlsx",
    "Pourcentage logements raccordement.xlsx": "https://www.ins.tn/sites/default/files-ftp3/files/2025-09/Pourcentage%20des%20logements%20par%20type%20de%20raccordement-Final.xlsx",
    "Pourcentage menages biens equipement.xlsx": "https://www.ins.tn/sites/default/files-ftp3/files/2025-09/Pourcentage%20des%20m%C3%A9nages%20par%20les%20biens%20d%27%C3%A9quipement%20que%20poss%C3%A8dent%20le%20m%C3%A9nage_Final.xlsx",
}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def acquire_one(url: str, target: Path, timeout: int) -> dict[str, object]:
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists() and zipfile.is_zipfile(target):
        return {
            "filename": target.name,
            "source_url": url,
            "final_url": url,
            "http_status": None,
            "size_bytes": target.stat().st_size,
            "sha256": sha256(target),
            "acquisition_seconds": 0.0,
            "acquired_at": datetime.now(timezone.utc).isoformat(),
            "status": "present_verified",
            "publication_revision": None,
        }

    partial = target.with_name(f".{target.name}.part")
    offset = partial.stat().st_size if partial.exists() else 0
    headers = {"User-Agent": "Smart-CapEx-Stage7/1.0 (+official-INS-audit)"}
    if offset:
        headers["Range"] = f"bytes={offset}-"
    request = urllib.request.Request(url, headers=headers)
    started = time.monotonic()
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            final_url = response.geturl()
            status = getattr(response, "status", 200)
            resumed = offset > 0 and status == 206
            with partial.open("ab" if resumed else "wb") as output:
                while chunk := response.read(1024 * 1024):
                    output.write(chunk)
    except urllib.error.HTTPError as error:
        raise RuntimeError(
            f"INS acquisition failed: HTTP {error.code} for {url}; "
            f"partial download retained at {partial}"
        ) from error
    except urllib.error.URLError as error:
        raise RuntimeError(
            f"INS acquisition failed: {error.reason} for {url}; "
            f"partial download retained at {partial}"
        ) from error
    if status not in {200, 206}:
        raise RuntimeError(
            f"INS acquisition failed: HTTP {status} for {url}; "
            f"partial download retained at {partial}"
        )
    if not zipfile.is_zipfile(partial):
        raise RuntimeError(f"INS acquisition returned a non-XLSX payload for {url}; partial download retained at {partial}")
    partial.replace(target)
    return {
        "filename": target.name,
        "source_url": url,
        "final_url": final_url,
        "http_status": status,
        "size_bytes": target.stat().st_size,
        "sha256": sha256(target),
        "acquisition_seconds": round(time.monotonic() - started, 3),
        "status": "resumed_and_verified" if offset and status == 206 else "acquired_and_verified",
        "acquired_at": datetime.now(timezone.utc).isoformat(),
        "publication_revision": final_url.rsplit("/", 2)[-2]
        if "/files/" in final_url
        else None,
    }


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Acquire official INS RGPH 2024 enrichment workbooks"
    )
    parser.add_argument("--output", type=Path, default=Path("external/phase7/ins"))
    parser.add_argument("--manifest", type=Path)
    parser.add_argument("--timeout", type=int, default=60)
    parser.add_argument(
        "--continue-on-error",
        action="store_true",
        help="record an individual source failure and continue with remaining workbooks",
    )
    args = parser.parse_args()
    manifest_path = args.manifest or args.output / "acquisition_manifest.json"
    records = []
    for filename, url in WORKBOOKS.items():
        print(f"acquiring {filename}", flush=True)
        try:
            records.append(acquire_one(url, args.output / filename, args.timeout))
        except RuntimeError as error:
            if not args.continue_on_error:
                raise
            records.append(
                {
                    "filename": filename,
                    "source_url": url,
                    "status": "failed",
                    "error": str(error),
                    "acquired_at": datetime.now(timezone.utc).isoformat(),
                }
            )
            print(f"  failed: {error}", flush=True)
    manifest = {
        "schema_version": 1,
        "source_authority": "INS Tunisia",
        "source_page": SOURCE_PAGE,
        "acquired_at": datetime.now(timezone.utc).isoformat(),
        "workbooks": records,
    }
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(f"wrote {manifest_path}")


if __name__ == "__main__":
    main()
