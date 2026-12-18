#!/usr/bin/env python3
"""Publish a validated synthetic inventory and immutable coverage to existing services.

Only the historical synthetic pilot is replaced. All changes to sites, context and
publication metadata occur in one transaction. Existing governed GIS is read-only.
"""

import csv
import json
import subprocess

from national_radio_common import ANALYSIS, ROOT, disk_guard, sha256, sql


def quote(value):
    return "'" + str(value).replace("'", "''") + "'"


def main():
    disk_guard()
    manifest = json.loads(
        (ANALYSIS / "national_site_generation_manifest.json").read_text()
    )
    inventory = ROOT / "data/mock/current_network/tunisia_sites_v2.csv"
    if sha256(inventory) != manifest["inventory_sha256"]:
        raise RuntimeError("Inventory checksum mismatch")
    validation = json.loads(
        (ANALYSIS / "national_network_data_validation.json").read_text()
    )
    if validation.get("status") != "PASS" or validation.get(
        "inventory_sha256"
    ) != sha256(inventory):
        raise RuntimeError(
            "Missing or stale independent data validation; publication forbidden"
        )
    with inventory.open() as stream:
        sites = list(csv.DictReader(stream))
    if len(sites) != manifest["target_sites"] or len(
        {s["site_id"] for s in sites}
    ) != len(sites):
        raise RuntimeError("Inventory count/identity mismatch")
    artifact = manifest["coverage_artifact"]
    cog = ROOT / artifact["path"]
    if sha256(cog) != artifact["sha256"]:
        raise RuntimeError("Coverage checksum mismatch")
    # The raster service already owns S3 credentials and its client dependency.
    subprocess.run(
        ["docker", "compose", "cp", str(cog), "raster:/tmp/national-network.tif"],
        cwd=ROOT,
        check=True,
    )
    key = "stage5/network/" + artifact["id"] + ".tif"
    upload = """
import boto3, os, hashlib
from pathlib import Path
from botocore.config import Config
path=Path('/tmp/national-network.tif')
checksum=hashlib.file_digest(path.open('rb'),'sha256').hexdigest()
assert checksum == expected
s3=boto3.client('s3',endpoint_url=os.environ['S3_ENDPOINT_URL'],aws_access_key_id=os.environ['S3_ACCESS_KEY'],aws_secret_access_key=os.environ['S3_SECRET_KEY'],region_name='us-east-1',config=Config(signature_version='s3v4'))
bucket=os.environ['S3_BUCKET']
s3.upload_file(str(path),bucket,key,ExtraArgs={'Metadata':{'sha256':checksum}})
assert s3.head_object(Bucket=bucket,Key=key)['Metadata']['sha256']==checksum
print('s3://'+bucket+'/'+key)
"""
    upload = (
        "expected=" + repr(artifact["sha256"]) + "\nkey=" + repr(key) + "\n" + upload
    )
    # Replace only symbolic constants, never user-controlled shell text.
    uploaded = subprocess.run(
        [
            "docker",
            "compose",
            "exec",
            "-T",
            "raster",
            "uv",
            "run",
            "--no-sync",
            "python",
            "-c",
            upload,
        ],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    uri = uploaded.stdout.strip().splitlines()[-1]
    if not uri.startswith("s3://"):
        raise RuntimeError("S3 upload did not return an artifact URI")
    revision = manifest["generator_revision"]
    records = []
    for s in sites:
        records.append(
            "("
            + ",".join(
                [
                    quote(s["site_id"]),
                    quote(s["site_name"]),
                    f"ST_SetSRID(ST_Point({float(s['longitude'])},{float(s['latitude'])}),4326)",
                    str(float(s["coverage_range_m"])),
                    quote(s["urban_class"]),
                    quote(s["source_type"]),
                    quote(revision),
                    quote(s["range_model_revision"]),
                    "true",
                    quote(revision),
                    quote(s["generation_reason"]),
                    str(float(s["evidence_score"])),
                ]
            )
            + ")"
        )
    payload = ",".join(records)
    dataset = "stage5.synthetic.network"
    version = dataset + "." + revision
    metadata = json.dumps(
        {
            "synthetic": True,
            "source_type": "SYNTHETIC_GIS_GENERATED_WITH_PUBLIC_ANCHORS",
            "resolution_m": 100,
            "renderer": "offline-bounded-overlap",
            "inventory_sha256": manifest["inventory_sha256"],
        }
    )
    query = f"""
BEGIN;
SET LOCAL statement_timeout='10min';
CREATE TEMP TABLE incoming_sites (LIKE stage5.network_site INCLUDING DEFAULTS) ON COMMIT DROP;
INSERT INTO incoming_sites(site_id,site_name,geom,coverage_range_m,urban_class,source_type,
 generator_revision,range_model_revision,is_mock,dataset_revision,generation_reason,evidence_score)
VALUES {payload};
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM incoming_sites s WHERE NOT EXISTS(
 SELECT 1 FROM stage2.governorates g WHERE ST_Covers(g.geom,s.geom)))
 THEN RAISE EXCEPTION 'Outside administrative containment'; END IF;
 IF EXISTS(SELECT 1 FROM stage5.network_site WHERE NOT is_mock OR
   (site_id NOT LIKE 'TN-SOU-MOCK-%' AND site_id NOT LIKE 'TN-MOCK-%'))
 THEN RAISE EXCEPTION 'Non-synthetic inventory exists; replacement forbidden'; END IF;
END $$;
DELETE FROM stage5.network_site WHERE is_mock AND
 (site_id LIKE 'TN-SOU-MOCK-%' OR site_id LIKE 'TN-MOCK-%');
INSERT INTO stage5.network_site SELECT * FROM incoming_sites;
CREATE TEMP TABLE footprints ON COMMIT DROP AS SELECT site_id,geom,
 ST_Buffer(geom::geography,coverage_range_m)::geometry AS footprint,
 ST_Area(ST_Buffer(geom::geography,coverage_range_m))/1000000 AS area
 FROM stage5.network_site;
CREATE INDEX ON footprints USING gist(footprint);
INSERT INTO stage5.network_site_context(site_id,population_in_mock_footprint,
 mock_footprint_area_km2,population_density_per_km2,road_length_km,
 governorate_code,governorate_name,delegation_code,delegation_name,urban_class,context_revision)
SELECT s.site_id,pop.n*pub.base_unit,f.area,pop.n*pub.base_unit/f.area,roads.km,
 gov.code,gov.name_fr,del.code,del.name_fr,s.urban_class,{quote(revision)}
FROM stage5.network_site s JOIN footprints f USING(site_id)
CROSS JOIN stage4.population_dot_publication pub
CROSS JOIN LATERAL (SELECT count(*) AS n FROM stage4.population_dot p
 WHERE p.geom && f.footprint AND ST_Intersects(p.geom,f.footprint)) pop
CROSS JOIN LATERAL (SELECT sum(ST_Length(ST_Intersection(r.geom,f.footprint)::geography))/1000 AS km
 FROM stage4.road r WHERE r.geom && f.footprint AND ST_Intersects(r.geom,f.footprint)) roads
LEFT JOIN LATERAL (SELECT code,name_fr FROM stage2.governorates g
 WHERE ST_Covers(g.geom,s.geom) ORDER BY code LIMIT 1) gov ON true
LEFT JOIN LATERAL (SELECT code,name_fr FROM stage2.delegations d
 WHERE ST_Covers(d.geom,s.geom) ORDER BY code LIMIT 1) del ON true
WHERE pub.dataset_id='stage4.ghsl.population-dots';
INSERT INTO catalog.dataset(id,title,source,provenance,license)
VALUES({quote(dataset)},'Réseau mobile synthétique','Public evidence and frozen GIS',
 'Independent deterministic synthetic sites; no operator inventory claimed','internal-prototype')
ON CONFLICT(id) DO NOTHING;
INSERT INTO catalog.dataset_version(id,dataset_id,version,transformation_history)
VALUES({quote(version)},{quote(dataset)},{quote(revision)},
 {quote(json.dumps(["Deterministic constrained site generation", "Offline bounded overlap; no RF"]))}::jsonb)
ON CONFLICT(id) DO NOTHING;
INSERT INTO catalog.artifact(id,dataset_version_id,artifact_type,uri,checksum_sha256,crs,metadata)
VALUES({quote(artifact["id"])},{quote(version)},'cog',{quote(uri)},{quote(artifact["sha256"])},
 'EPSG:32632',{quote(metadata)}::jsonb) ON CONFLICT(id) DO NOTHING;
INSERT INTO stage5.network_publication(dataset_id,dataset_revision,generator_revision,inventory_sha256,
 coverage_artifact_id,site_count,manifest)
VALUES('tunisia-synthetic-current-network',{quote(revision)},{quote(revision)},
 {quote(manifest["inventory_sha256"])},{quote(artifact["id"])},{len(sites)},
 {quote(json.dumps(manifest))}::jsonb)
ON CONFLICT(dataset_id) DO UPDATE SET dataset_revision=EXCLUDED.dataset_revision,
 generator_revision=EXCLUDED.generator_revision,inventory_sha256=EXCLUDED.inventory_sha256,
 coverage_artifact_id=EXCLUDED.coverage_artifact_id,site_count=EXCLUDED.site_count,
 manifest=EXCLUDED.manifest,published_at=now();
COMMIT;
"""
    print(sql(query), flush=True)


if __name__ == "__main__":
    main()
