-- Phase 3A: provider-neutral, non-cadastral building footprints.
-- The table is empty until the pinned Overture release is explicitly ingested.
CREATE TABLE IF NOT EXISTS stage4.building (
    canonical_id text PRIMARY KEY,
    source_feature_id text NOT NULL,
    source_provider text NOT NULL DEFAULT 'Overture Maps Foundation',
    source_dataset text NOT NULL DEFAULT 'Overture Buildings',
    source_release text NOT NULL,
    upstream_dataset text,
    dataset_revision text NOT NULL,
    footprint_area_m2 double precision NOT NULL CHECK (footprint_area_m2 >= 0),
    geom geometry(MULTIPOLYGON, 4326) NOT NULL,
    ingested_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (source_provider, source_feature_id, source_release)
);

ALTER TABLE stage4.building ADD COLUMN IF NOT EXISTS upstream_dataset text;

CREATE INDEX IF NOT EXISTS building_geom_gix ON stage4.building USING gist (geom);
CREATE INDEX IF NOT EXISTS building_revision_idx ON stage4.building (dataset_revision);

-- Persisted publication metadata to avoid scanning millions of rows on metadata calls.
CREATE TABLE IF NOT EXISTS stage4.building_publication (
    dataset_id text PRIMARY KEY,
    source_provider text NOT NULL,
    source_dataset text NOT NULL,
    source_release text NOT NULL,
    dataset_revision text NOT NULL,
    artifact_checksum_sha256 text NOT NULL,
    feature_count integer NOT NULL,
    min_zoom integer NOT NULL DEFAULT 14,
    max_zoom integer NOT NULL DEFAULT 22,
    tile_schema_version text NOT NULL DEFAULT 'v1',
    published_at timestamptz NOT NULL DEFAULT now(),
    provenance text NOT NULL,
    limitations jsonb NOT NULL DEFAULT '[]'::jsonb
);

DROP VIEW IF EXISTS stage4.building_public CASCADE;
CREATE VIEW stage4.building_public AS
SELECT canonical_id AS id,
       source_feature_id,
       source_provider,
       source_dataset,
       source_release,
       upstream_dataset,
       dataset_revision,
       footprint_area_m2,
       geom
FROM stage4.building;
