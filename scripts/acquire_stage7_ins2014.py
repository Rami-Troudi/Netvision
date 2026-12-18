#!/usr/bin/env python3
"""Acquire the pinned INS RGPH 2014 workbook used by Stage 7 growth metrics."""

from __future__ import annotations

import argparse
import hashlib
import json
import tempfile
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

URL = "https://ins.tn/sites/default/files-ftp3/files/2021-03/fr_population_logement_menages_par_secteurs_2014.xlsx"
EXPECTED_SHA256 = "b58de7635bcdeb5a5d48acf6eeda2223535513a2379d3c836e2b03f428f79fc4"
FILENAME = "ins-rgph2014-secteurs.xlsx"


def sha256(path: Path) -> str:
    return hashlib.file_digest(path.open("rb"), "sha256").hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("external/phase7/ins2014"))
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    target = args.output / FILENAME
    if target.exists() and sha256(target) != EXPECTED_SHA256:
        raise SystemExit(f"existing INS 2014 checksum mismatch: {target}")
    if not target.exists():
        with tempfile.NamedTemporaryFile(dir=args.output, prefix=".ins2014.", delete=False) as stream:
            temporary = Path(stream.name)
        try:
            request = urllib.request.Request(URL, headers={"User-Agent": "Smart-CapEx-Stage7-rebuild/1.0"})
            with urllib.request.urlopen(request, timeout=60) as response, temporary.open("wb") as output:
                output.write(response.read())
            temporary.replace(target)
        finally:
            temporary.unlink(missing_ok=True)
    actual = sha256(target)
    if actual != EXPECTED_SHA256:
        raise SystemExit(f"downloaded INS 2014 checksum mismatch: {actual}")
    (args.output / "acquisition_manifest.json").write_text(json.dumps({
        "schema_version": 1,
        "provider": "INS Tunisia",
        "source_url": URL,
        "release": "RGPH 2014",
        "filename": FILENAME,
        "sha256": actual,
        "bytes": target.stat().st_size,
        "acquired_at": datetime.now(timezone.utc).isoformat(),
        "status": "acquired_and_verified",
    }, indent=2) + "\n", encoding="utf-8")
    print(f"INS 2014 source verified: {target}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
