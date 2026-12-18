-- Non-overlapping road LOD tables keep national/regional tiles bounded while
-- preserving exact source geometry for z13+ inspection.
CREATE TABLE IF NOT EXISTS stage4.road_major (
    id text PRIMARY KEY,
    source_feature_id text NOT NULL,
    source_provider text NOT NULL,
    source_dataset text NOT NULL,
    source_release text NOT NULL,
    dataset_revision text NOT NULL,
    road_class text NOT NULL,
    road_name text,
    surface text,
    access text,
    is_bridge boolean,
    is_tunnel boolean,
    geom geometry(MULTILINESTRING, 4326) NOT NULL
);

CREATE TABLE IF NOT EXISTS stage4.road_regional
(LIKE stage4.road_major INCLUDING ALL);

CREATE INDEX IF NOT EXISTS road_major_geom_gix ON stage4.road_major USING gist (geom);
CREATE INDEX IF NOT EXISTS road_regional_geom_gix ON stage4.road_regional USING gist (geom);

TRUNCATE stage4.road_major, stage4.road_regional;

INSERT INTO stage4.road_major
SELECT canonical_id,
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
       ST_Multi(ST_CollectionExtract(ST_SimplifyPreserveTopology(geom, 0.0025), 2))
FROM stage4.road
WHERE road_class IN ('motorway', 'trunk', 'primary')
  AND NOT ST_IsEmpty(ST_SimplifyPreserveTopology(geom, 0.0025));

INSERT INTO stage4.road_regional
SELECT canonical_id,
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
       ST_Multi(ST_CollectionExtract(ST_SimplifyPreserveTopology(geom, 0.0005), 2))
FROM stage4.road
WHERE road_class IN ('motorway', 'trunk', 'primary', 'secondary', 'tertiary')
  AND NOT ST_IsEmpty(ST_SimplifyPreserveTopology(geom, 0.0005));

DROP VIEW IF EXISTS stage4.road_major_public CASCADE;
CREATE VIEW stage4.road_major_public AS SELECT * FROM stage4.road_major;

DROP VIEW IF EXISTS stage4.road_regional_public CASCADE;
CREATE VIEW stage4.road_regional_public AS SELECT * FROM stage4.road_regional;
