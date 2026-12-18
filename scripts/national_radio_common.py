"""Shared IO for the internal national synthetic-network workflow."""

import hashlib
import json
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REFERENCE = ROOT / "data/reference/radio"
ANALYSIS = ROOT / "analysis/phase5"


def disk_guard():
    for path in (ROOT, Path("/mnt/d")):
        if path.exists() and shutil.disk_usage(path).free < 6 * 1024**3:
            raise RuntimeError(f"Disk reserve below 6 GiB: {path}")


def sha256(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(value, indent=2, ensure_ascii=False, allow_nan=False) + "\n"
    )


def sql(query):
    """Use the existing local container connection without handling credentials."""
    result = subprocess.run(
        [
            "docker",
            "compose",
            "exec",
            "-T",
            "postgres",
            "psql",
            "-X",
            "-v",
            "ON_ERROR_STOP=1",
            "-U",
            "smart_capex",
            "-d",
            "smart_capex",
            "-At",
        ],
        input=query,
        text=True,
        capture_output=True,
        cwd=ROOT,
        check=False,
    )
    if result.returncode:
        raise RuntimeError(result.stderr.strip())
    return result.stdout.strip()


def sql_json(query):
    return json.loads(sql(query))
