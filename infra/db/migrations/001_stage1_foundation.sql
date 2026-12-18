CREATE EXTENSION IF NOT EXISTS postgis;
CREATE SCHEMA IF NOT EXISTS catalog;
CREATE SCHEMA IF NOT EXISTS stage1;

CREATE TABLE IF NOT EXISTS catalog.dataset (
    id text PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9._-]{2,127}$'),
    title text NOT NULL CHECK (length(title) BETWEEN 3 AND 200),
    source text NOT NULL,
    provenance text NOT NULL,
    license text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS catalog.dataset_version (
    id text PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9._-]{2,127}$'),
    dataset_id text NOT NULL REFERENCES catalog.dataset(id) ON DELETE RESTRICT,
    version text NOT NULL CHECK (length(version) BETWEEN 1 AND 64),
    reference_date text,
    transformation_history jsonb NOT NULL DEFAULT '[]'::jsonb
        CHECK (jsonb_typeof(transformation_history) = 'array'),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (dataset_id, version)
);

CREATE TABLE IF NOT EXISTS catalog.artifact (
    id text PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9-]{2,63}$'),
    dataset_version_id text NOT NULL REFERENCES catalog.dataset_version(id) ON DELETE RESTRICT,
    artifact_type text NOT NULL CHECK (artifact_type IN ('vector-table', 'cog')),
    uri text NOT NULL CHECK (
        uri ~ '^s3://smart-capex-stage1/[a-zA-Z0-9._/-]+$'
        OR uri ~ '^postgis://stage1/[a-z_]+$'
    ),
    checksum_sha256 text CHECK (checksum_sha256 IS NULL OR checksum_sha256 ~ '^[a-f0-9]{64}$'),
    crs text NOT NULL,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS stage1.synthetic_feature (
    id bigint PRIMARY KEY,
    fixture_kind text NOT NULL CHECK (fixture_kind IN ('point', 'line', 'polygon')),
    label text NOT NULL,
    synthetic boolean NOT NULL DEFAULT true CHECK (synthetic),
    geom geometry(Geometry, 4326) NOT NULL
);

CREATE INDEX IF NOT EXISTS synthetic_feature_geom_gix
    ON stage1.synthetic_feature USING gist (geom);

COMMENT ON TABLE stage1.synthetic_feature IS
'{"name":"Stage 1 deterministic diagnostic geometry","description":"Synthetic technical fixture; not Orange or administrative data","attribution":"Smart CapEx Stage 1"}';

INSERT INTO catalog.dataset (id, title, source, provenance, license)
VALUES (
    'stage1.synthetic.diagnostic',
    'Stage 1 deterministic diagnostic fixtures',
    'repository-generated',
    'Generated from version-controlled Stage 1 scripts; synthetic technical data only',
    'project-internal-test-fixture'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO catalog.dataset_version (
    id, dataset_id, version, reference_date, transformation_history
)
VALUES (
    'stage1.synthetic.diagnostic.v1',
    'stage1.synthetic.diagnostic',
    'v1',
    NULL,
    '["deterministic SQL geometry seed", "deterministic quadrant COG generation"]'::jsonb
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO catalog.artifact (
    id, dataset_version_id, artifact_type, uri, checksum_sha256, crs, metadata
)
VALUES
(
    'stage1-synthetic-vector-v1',
    'stage1.synthetic.diagnostic.v1',
    'vector-table',
    'postgis://stage1/synthetic_feature',
    NULL,
    'EPSG:4326',
    '{"synthetic":true,"geometry_types":["point","line","polygon"]}'::jsonb
),
(
    'stage1-quadrants-cog-v1',
    'stage1.synthetic.diagnostic.v1',
    'cog',
    's3://smart-capex-stage1/fixtures/stage1-quadrants-v1.tif',
    NULL,
    'EPSG:4326',
    '{"synthetic":true,"status":"pending deterministic generation"}'::jsonb
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO stage1.synthetic_feature (id, fixture_kind, label, geom)
VALUES
    (1, 'point', 'synthetic-point', ST_SetSRID(ST_Point(9.90, 36.80), 4326)),
    (2, 'line', 'synthetic-line', ST_GeomFromText('LINESTRING(9.84 36.75, 9.96 36.85)', 4326)),
    (3, 'polygon', 'synthetic-polygon', ST_GeomFromText('POLYGON((9.86 36.77, 9.94 36.77, 9.94 36.83, 9.86 36.83, 9.86 36.77))', 4326))
ON CONFLICT (id) DO NOTHING;
