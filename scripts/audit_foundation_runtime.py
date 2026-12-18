"""Read-only certification of the current Compose publication and HTTPS runtime."""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
import subprocess
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import urlopen

import asyncpg
import boto3

from certify_road_foundation import collect
from compare_road_normalization import local_database_url

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = "https://desktop-n2rrmr6.tail004e70.ts.net"


def command(*args):
    return subprocess.check_output(args, text=True).strip()


def service_ip(service):
    cid = command("docker", "compose", "ps", "-q", service)
    return command("docker", "inspect", "-f", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", cid)


async def main():
    runtime = {"generated_at": datetime.now(UTC).isoformat(),
               "checkout_commit": command("git", "rev-parse", "HEAD"), "public_url": PUBLIC}
    conn = await asyncpg.connect(local_database_url())
    try:
        terrain = dict(await conn.fetchrow("SELECT id,uri,checksum_sha256 FROM catalog.artifact WHERE id='stage4-copdem-terrain-rgb-v1'"))
        source = dict(await conn.fetchrow("SELECT id,uri,checksum_sha256 FROM catalog.artifact WHERE id='stage4-copdem-glo30-v1'"))
        publication = dict(await conn.fetchrow("SELECT dataset_revision,source_manifest,feature_count FROM stage4.road_publication WHERE dataset_id='stage4.roads.overture'"))
        publication["source_manifest"] = json.loads(publication["source_manifest"])
        runtime["road_publication"] = publication
        runtime["road_provenance"] = {r["identity_source"]: r["count"] for r in await conn.fetch("SELECT identity_source,count(*) FROM stage4.road_route_membership GROUP BY identity_source")}
        runtime["route_distribution"] = {r["route_key"]: r["count"] for r in await conn.fetch("SELECT route_key,count(*) FROM stage4.road_route_membership GROUP BY route_key")}
        runtime["component_counts"] = {table: await conn.fetchval(f"SELECT count(*) FROM {table}") for table in (
            "stage2.governorates", "stage2.delegations", "stage2.imadas", "stage4.population_dot", "stage4.building")}
        runtime["catalog_artifacts"] = [dict(row) for row in await conn.fetch(
            "SELECT id,dataset_version_id,checksum_sha256 FROM catalog.artifact ORDER BY id")]
    finally:
        await conn.close()
    cid = command("docker", "compose", "ps", "-q", "api")
    env = dict(item.split("=", 1) for item in json.loads(command("docker", "inspect", "-f", "{{json .Config.Env}}", cid)))
    client = boto3.client("s3", endpoint_url=env["S3_ENDPOINT_URL"].replace("minio", service_ip("minio")),
                          aws_access_key_id=env["S3_ACCESS_KEY"], aws_secret_access_key=env["S3_SECRET_KEY"],
                          region_name=env.get("S3_REGION", "us-east-1"))
    for name, artifact in (("terrain", terrain), ("terrain_source", source)):
        uri = urlparse(artifact["uri"])
        response = client.get_object(Bucket=uri.netloc, Key=uri.path.lstrip("/"))
        digest = hashlib.sha256()
        size = 0
        for chunk in response["Body"].iter_chunks(1024 * 1024):
            digest.update(chunk)
            size += len(chunk)
        runtime[name] = {**artifact, "object_sha256": digest.hexdigest(), "object_size_bytes": size,
                         "catalog_matches_object": digest.hexdigest() == artifact["checksum_sha256"]}
        if not runtime[name]["catalog_matches_object"]:
            raise RuntimeError("Catalog/object checksum mismatch")
    runtime["http"] = {}
    for path in ("/", "/health/live", "/health/ready"):
        with urlopen(PUBLIC + path, timeout=30) as response:
            runtime["http"][path] = response.status
    with urlopen(PUBLIC + "/config.js", timeout=30) as response:
        config = response.read().decode()
    match = re.search(r'__SMART_CAPEX_BUILD__\s*=\s*"([^"]+)"', config)
    runtime["frontend_build_revision"] = match[1] if match else None
    runtime["api_build_revision"] = env.get("BUILD_SHA")
    target = ROOT / "analysis/phase4/foundation_runtime_audit.json"
    target.write_text(json.dumps(runtime, indent=2, sort_keys=True) + "\n")
    certification = await collect(local_database_url(), "http://127.0.0.1:3000",
                                  ROOT / "data/stage4/phase2/work/tunisia-processing-boundary.geojson")
    certification["runtime_commit"] = runtime["frontend_build_revision"]
    certification["data_revision"] = publication["dataset_revision"]
    (ROOT / "analysis/phase4/road_runtime_certification.json").write_text(json.dumps(certification, indent=2) + "\n")
    print(json.dumps({"certification": certification["status"], "terrain": runtime["terrain"],
                      "http": runtime["http"], "frontend_build_revision": runtime["frontend_build_revision"]}))
    if certification["status"] != "pass":
        raise SystemExit(1)


if __name__ == "__main__":
    asyncio.run(main())
