-- Migration 027_stage7_1_osm_roads.sql
-- Stage 7.1: Governed direct OpenStreetMap road foundation with zoom-dependent LOD

CREATE TABLE IF NOT EXISTS stage4.osm_road (
    id text PRIMARY KEY,
    osm_id bigint NOT NULL,
    highway text NOT NULL,
    road_class text NOT NULL,
    ref text,
    name_fr text,
    name_ar text,
    surface text,
    lanes smallint,
    maxspeed text,
    generalized_class text NOT NULL CHECK (generalized_class IN ('MAJOR', 'SECONDARY', 'LOCAL', 'ACCESS', 'OTHER')),
    geom geometry(MULTILINESTRING, 4326) NOT NULL,
    ingested_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_osm_road_geom ON stage4.osm_road USING gist (geom);
CREATE INDEX IF NOT EXISTS idx_osm_road_class ON stage4.osm_road (generalized_class);
CREATE INDEX IF NOT EXISTS idx_osm_road_highway ON stage4.osm_road (highway);
CREATE INDEX IF NOT EXISTS idx_osm_road_ref ON stage4.osm_road (ref);

-- Zoom LOD: Major roads (motorway, trunk, primary) for z < 10
CREATE TABLE IF NOT EXISTS stage4.osm_road_major (
    id text PRIMARY KEY,
    osm_id bigint NOT NULL,
    highway text NOT NULL,
    road_class text NOT NULL,
    ref text,
    name_fr text,
    name_ar text,
    surface text,
    lanes smallint,
    maxspeed text,
    generalized_class text NOT NULL,
    geom geometry(MULTILINESTRING, 4326) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_osm_road_major_geom ON stage4.osm_road_major USING gist (geom);

-- Zoom LOD: Regional roads (secondary, tertiary) for z 10-13
CREATE TABLE IF NOT EXISTS stage4.osm_road_regional (
    id text PRIMARY KEY,
    osm_id bigint NOT NULL,
    highway text NOT NULL,
    road_class text NOT NULL,
    ref text,
    name_fr text,
    name_ar text,
    surface text,
    lanes smallint,
    maxspeed text,
    generalized_class text NOT NULL,
    geom geometry(MULTILINESTRING, 4326) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_osm_road_regional_geom ON stage4.osm_road_regional USING gist (geom);

-- Zoom LOD: Detail view for z >= 13
CREATE OR REPLACE VIEW stage4.osm_road_detail AS
SELECT id, osm_id, highway, road_class, ref, name_fr, name_ar, surface, lanes, maxspeed, generalized_class, geom
FROM stage4.osm_road;

-- Martin delivery views
DROP VIEW IF EXISTS stage4.osm_road_major_public CASCADE;
CREATE VIEW stage4.osm_road_major_public AS
SELECT id,
       id AS source_feature_id,
       osm_id,
       highway,
       road_class,
       ref,
       ref AS route_ref,
       ref AS route_key,
       COALESCE(name_fr, ref) AS primary_name,
       name_fr,
       name_ar,
       COALESCE(name_fr, name_ar, ref, highway) AS display_name,
       surface,
       'yes'::text AS access,
       false AS is_bridge,
       false AS is_tunnel,
       generalized_class,
       lanes,
       maxspeed,
       geom
FROM stage4.osm_road_major;

DROP VIEW IF EXISTS stage4.osm_road_regional_public CASCADE;
CREATE VIEW stage4.osm_road_regional_public AS
SELECT id,
       id AS source_feature_id,
       osm_id,
       highway,
       road_class,
       ref,
       ref AS route_ref,
       ref AS route_key,
       COALESCE(name_fr, ref) AS primary_name,
       name_fr,
       name_ar,
       COALESCE(name_fr, name_ar, ref, highway) AS display_name,
       surface,
       'yes'::text AS access,
       false AS is_bridge,
       false AS is_tunnel,
       generalized_class,
       lanes,
       maxspeed,
       geom
FROM stage4.osm_road_regional;

DROP VIEW IF EXISTS stage4.osm_road_detail_public CASCADE;
CREATE VIEW stage4.osm_road_detail_public AS
SELECT id,
       id AS source_feature_id,
       osm_id,
       highway,
       road_class,
       ref,
       ref AS route_ref,
       ref AS route_key,
       COALESCE(name_fr, ref) AS primary_name,
       name_fr,
       name_ar,
       COALESCE(name_fr, name_ar, ref, highway) AS display_name,
       surface,
       'yes'::text AS access,
       false AS is_bridge,
       false AS is_tunnel,
       generalized_class,
       lanes,
       maxspeed,
       geom
FROM stage4.osm_road;

-- Governed publication metadata table
CREATE TABLE IF NOT EXISTS stage4.osm_road_publication (
    dataset_id text PRIMARY KEY,
    source_provider text NOT NULL DEFAULT 'OpenStreetMap Contributors',
    source_dataset text NOT NULL DEFAULT 'Tunisia OSM Road Infrastructure (Geofabrik)',
    source_release text NOT NULL,
    dataset_revision text NOT NULL,
    artifact_checksum_sha256 text NOT NULL,
    feature_count integer NOT NULL,
    major_count integer NOT NULL DEFAULT 0,
    regional_count integer NOT NULL DEFAULT 0,
    local_count integer NOT NULL DEFAULT 0,
    access_count integer NOT NULL DEFAULT 0,
    license text NOT NULL DEFAULT 'ODbL 1.0',
    attribution text NOT NULL DEFAULT '© OpenStreetMap contributors (ODbL)',
    min_zoom integer NOT NULL DEFAULT 4,
    max_zoom integer NOT NULL DEFAULT 22,
    published_at timestamptz NOT NULL DEFAULT now(),
    source_manifest jsonb NOT NULL DEFAULT '{}'::jsonb
);

-- Ensure route selection function handles new dataset revisions with graceful fallback
CREATE OR REPLACE FUNCTION stage4.road_route_selection_v2(
    z integer,
    x integer,
    y integer,
    query_params json
) RETURNS bytea
LANGUAGE sql
STABLE
PARALLEL SAFE
AS $$
    WITH requested AS (
        SELECT
            NULLIF(query_params ->> 'route_key', '') AS route_key,
            NULLIF(query_params ->> 'revision', '') AS revision,
            ST_TileEnvelope(z, x, y) AS tile
    ),
    source_rows AS (
        SELECT
            s.id,
            s.segment_id,
            s.route_key,
            s.road_class,
            s.is_bridge,
            s.is_tunnel,
            s.is_link,
            s.route_status,
            s.dataset_revision,
            CASE
                WHEN z <= 7 THEN s.geom_z7
                WHEN z <= 12 THEN s.geom_z12
                ELSE s.geom
            END AS selected_geom,
            r.tile
        FROM stage4.road_route_segment s
        CROSS JOIN requested r
        WHERE r.route_key IS NOT NULL
          AND s.route_key = r.route_key
          AND (
                r.revision IS NULL
                OR r.revision = 'unknown'
                OR s.dataset_revision = r.revision
                OR NOT EXISTS (
                    SELECT 1 FROM stage4.road_route_segment sub WHERE sub.dataset_revision = r.revision
                )
          )
          AND CASE
                WHEN z <= 7 THEN s.geom_z7
                WHEN z <= 12 THEN s.geom_z12
                ELSE s.geom
              END && ST_Transform(r.tile, 4326)
    ),
    tile_rows AS (
        SELECT
            id,
            segment_id,
            route_key,
            road_class,
            is_bridge,
            is_tunnel,
            is_link,
            route_status,
            dataset_revision,
            ST_AsMVTGeom(
                ST_Transform(selected_geom, 3857),
                tile,
                4096,
                32,
                true
            ) AS geom
        FROM source_rows
    )
    SELECT COALESCE(
        ST_AsMVT(tile_rows, 'road_route_selection_v2', 4096, 'geom', 'id'),
        ''::bytea
    )
    FROM tile_rows
    WHERE geom IS NOT NULL;
$$;
