-- Phase 3B physical evidence: provider-neutral contextual road segments.
-- Empty until the pinned national Overture Transportation extract is imported.
CREATE TABLE IF NOT EXISTS stage4.road (
    canonical_id text PRIMARY KEY,
    source_feature_id text NOT NULL,
    source_provider text NOT NULL DEFAULT 'Overture Maps Foundation',
    source_dataset text NOT NULL DEFAULT 'Overture Transportation — segments routiers',
    source_release text NOT NULL,
    dataset_revision text NOT NULL,
    road_class text NOT NULL CHECK (road_class IN ('motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'local', 'path', 'unknown')),
    road_name text,
    surface text,
    access text,
    is_bridge boolean,
    is_tunnel boolean,
    geom geometry(MULTILINESTRING, 4326) NOT NULL,
    ingested_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (source_provider, source_feature_id, source_release)
);

CREATE INDEX IF NOT EXISTS road_geom_gix ON stage4.road USING gist (geom);
CREATE INDEX IF NOT EXISTS road_revision_idx ON stage4.road (dataset_revision);
CREATE INDEX IF NOT EXISTS road_class_idx ON stage4.road (road_class);

CREATE TABLE IF NOT EXISTS stage4.road_publication (
    dataset_id text PRIMARY KEY,
    source_provider text NOT NULL,
    source_dataset text NOT NULL,
    source_release text NOT NULL,
    dataset_revision text NOT NULL,
    artifact_checksum_sha256 text NOT NULL,
    feature_count integer NOT NULL,
    min_zoom integer NOT NULL DEFAULT 4,
    max_zoom integer NOT NULL DEFAULT 22,
    tile_schema_version text NOT NULL DEFAULT 'v1',
    published_at timestamptz NOT NULL DEFAULT now(),
    provenance text NOT NULL,
    limitations jsonb NOT NULL DEFAULT '[]'::jsonb
);

DROP VIEW IF EXISTS stage4.road_public CASCADE;
CREATE VIEW stage4.road_public AS
SELECT canonical_id AS id,
       source_feature_id,
       source_provider,
       source_dataset,
       source_release,
       dataset_revision,
       road_class,
       road_name,
       surface,
       access,
       is_bridge,
       is_tunnel,
       geom
FROM stage4.road;
