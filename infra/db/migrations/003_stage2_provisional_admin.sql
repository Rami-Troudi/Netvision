CREATE SCHEMA IF NOT EXISTS stage2;

CREATE TABLE IF NOT EXISTS stage2.admin_unit (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code text NOT NULL UNIQUE CHECK (code ~ '^TN[0-9]{2,6}$'),
    name_fr text NOT NULL CHECK (length(name_fr) > 0),
    name_ar text,
    admin_level text NOT NULL CHECK (admin_level IN ('governorate', 'delegation', 'imada')),
    parent_code text,
    geometry_status text NOT NULL DEFAULT 'provisional_derived'
        CHECK (geometry_status = 'provisional_derived'),
    source_name text NOT NULL,
    source_date date NOT NULL,
    provenance jsonb NOT NULL CHECK (jsonb_typeof(provenance) = 'object'),
    geom geometry(MultiPolygon, 4326) NOT NULL,
    CONSTRAINT admin_unit_parent_shape CHECK (
        (admin_level = 'governorate' AND parent_code IS NULL)
        OR (admin_level IN ('delegation', 'imada') AND parent_code IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS admin_unit_geom_gix ON stage2.admin_unit USING gist (geom);
CREATE INDEX IF NOT EXISTS admin_unit_parent_idx ON stage2.admin_unit (parent_code);
CREATE INDEX IF NOT EXISTS admin_unit_level_idx ON stage2.admin_unit (admin_level);
CREATE INDEX IF NOT EXISTS admin_unit_name_fr_idx ON stage2.admin_unit (lower(name_fr));
CREATE INDEX IF NOT EXISTS admin_unit_name_ar_idx ON stage2.admin_unit (name_ar);

CREATE OR REPLACE VIEW stage2.governorates AS
SELECT id, code, name_fr, name_ar, parent_code, geometry_status, geom
FROM stage2.admin_unit WHERE admin_level = 'governorate';

CREATE OR REPLACE VIEW stage2.delegations AS
SELECT id, code, name_fr, name_ar, parent_code, geometry_status, geom
FROM stage2.admin_unit WHERE admin_level = 'delegation';

CREATE OR REPLACE VIEW stage2.imadas AS
SELECT id, code, name_fr, name_ar, parent_code, geometry_status, geom
FROM stage2.admin_unit WHERE admin_level = 'imada';

COMMENT ON TABLE stage2.admin_unit IS
'Stage 2 provisional derived administrative geometry for visualization engineering; not official INS/JORT geometry.';

ALTER TABLE catalog.artifact DROP CONSTRAINT IF EXISTS artifact_uri_check;
ALTER TABLE catalog.artifact ADD CONSTRAINT artifact_uri_check CHECK (
    (
        uri ~ '^s3://[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]/[a-zA-Z0-9_-][a-zA-Z0-9._/-]*$'
        AND uri !~ '/\.\.?(/|$)'
        AND uri !~ 's3://[^/]*\.\.'
        AND uri !~ '//+$'
    )
    OR uri ~ '^postgis://(stage1|stage2)/[a-z_]+$'
);

INSERT INTO catalog.dataset (id, title, source, provenance, license)
VALUES (
    'stage2.tunisia.admin.provisional',
    'Tunisia provisional administrative geometry',
    'supplied tun_admin_boundaries.geojson.zip',
    'Provisional visualization baseline derived from the supplied 2022 GeoJSON; INS, Ministry, JORT and OTC are reconciliation references, not claims about polygon authority',
    'source terms not supplied; internal Stage 2 prototype use'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO catalog.dataset_version (id, dataset_id, version, reference_date, transformation_history)
VALUES (
    'stage2.tunisia.admin.provisional.v1',
    'stage2.tunisia.admin.provisional',
    'v1',
    '2022-11-15',
    '["verified source archive SHA-256", "selected ADM2/ADM3/ADM4", "mapshaper 0.6.113 clean and topology-preserving simplification", "loaded as provisional_derived EPSG:4326 geometry"]'::jsonb
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO catalog.artifact (id, dataset_version_id, artifact_type, uri, checksum_sha256, crs, metadata)
VALUES (
    'stage2-admin-provisional-v1',
    'stage2.tunisia.admin.provisional.v1',
    'vector-table',
    'postgis://stage2/admin_unit',
    NULL,
    'OGC:CRS84 stored as EPSG:4326',
    '{"geometry_status":"provisional_derived","expected_counts":{"governorate":24,"delegation":264,"imada":2084}}'::jsonb
)
ON CONFLICT (id) DO NOTHING;
