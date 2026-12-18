-- Governed road remediation: evidence-level provenance, truthful metrics,
-- role/status preservation, and route-key-scoped selection MVT delivery.

ALTER TABLE stage4.road
    ADD COLUMN IF NOT EXISTS original_subclass text,
    ADD COLUMN IF NOT EXISTS is_link boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS route_status text NOT NULL DEFAULT 'unknown'
        CHECK (route_status IN ('operational', 'under_construction', 'planned', 'unknown'));

ALTER TABLE stage4.road_major
    ADD COLUMN IF NOT EXISTS original_subclass text,
    ADD COLUMN IF NOT EXISTS is_link boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS route_status text NOT NULL DEFAULT 'unknown'
        CHECK (route_status IN ('operational', 'under_construction', 'planned', 'unknown'));

ALTER TABLE stage4.road_regional
    ADD COLUMN IF NOT EXISTS original_subclass text,
    ADD COLUMN IF NOT EXISTS is_link boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS route_status text NOT NULL DEFAULT 'unknown'
        CHECK (route_status IN ('operational', 'under_construction', 'planned', 'unknown'));

ALTER TABLE stage4.road_route_membership
    ADD COLUMN IF NOT EXISTS identity_source text NOT NULL DEFAULT 'unknown'
        CHECK (identity_source IN (
            'overture_structured_route',
            'overture_linked_osm_way_ref',
            'overture_linked_osm_relation',
            'governed_alias_normalization',
            'reviewed_topology_bridge',
            'unknown'
        )),
    ADD COLUMN IF NOT EXISTS source_record_id text,
    ADD COLUMN IF NOT EXISTS source_authority text,
    ADD COLUMN IF NOT EXISTS confidence text NOT NULL DEFAULT 'unknown'
        CHECK (confidence IN ('high', 'medium', 'low', 'unknown')),
    ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'accepted'
        CHECK (review_status IN ('accepted', 'review_required', 'rejected', 'unknown')),
    ADD COLUMN IF NOT EXISTS route_name_is_route_level boolean NOT NULL DEFAULT false;

ALTER TABLE stage4.road_route
    ALTER COLUMN source_authority DROP NOT NULL,
    ALTER COLUMN identity_status SET DEFAULT 'unknown',
    ALTER COLUMN validation_status SET DEFAULT 'PENDING',
    ADD COLUMN IF NOT EXISTS route_status text NOT NULL DEFAULT 'unknown'
        CHECK (route_status IN ('operational', 'under_construction', 'planned', 'unknown')),
    ADD COLUMN IF NOT EXISTS member_geometry_km double precision NOT NULL DEFAULT 0.0,
    ADD COLUMN IF NOT EXISTS unique_geometry_km double precision NOT NULL DEFAULT 0.0,
    ADD COLUMN IF NOT EXISTS link_geometry_km double precision NOT NULL DEFAULT 0.0,
    ADD COLUMN IF NOT EXISTS component_count integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS corridor_length_km double precision;

ALTER TABLE stage4.road_route_segment
    ADD COLUMN IF NOT EXISTS dataset_revision text NOT NULL DEFAULT 'unknown',
    ADD COLUMN IF NOT EXISTS is_link boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS route_status text NOT NULL DEFAULT 'unknown',
    ADD COLUMN IF NOT EXISTS geom_z7 geometry(MULTILINESTRING, 4326),
    ADD COLUMN IF NOT EXISTS geom_z12 geometry(MULTILINESTRING, 4326);

CREATE INDEX IF NOT EXISTS idx_road_route_seg_key_revision
    ON stage4.road_route_segment(route_key, dataset_revision);
CREATE INDEX IF NOT EXISTS idx_road_route_seg_geom_z7
    ON stage4.road_route_segment USING GIST(geom_z7);
CREATE INDEX IF NOT EXISTS idx_road_route_seg_geom_z12
    ON stage4.road_route_segment USING GIST(geom_z12);

ALTER TABLE stage4.road_publication
    ADD COLUMN IF NOT EXISTS source_manifest jsonb NOT NULL DEFAULT '{}'::jsonb;

DROP VIEW IF EXISTS stage4.road_route_public CASCADE;
CREATE VIEW stage4.road_route_public AS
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
    geom
FROM stage4.road_route_segment;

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
          AND (r.revision IS NULL OR r.revision = 'unknown' OR s.dataset_revision = r.revision)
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

COMMENT ON FUNCTION stage4.road_route_selection_v2(integer, integer, integer, json) IS
'{
  "description": "Revision-keyed, route-scoped governed road selection geometry",
  "minzoom": 4,
  "maxzoom": 22,
  "bounds": [7.4, 30.1, 11.7, 37.6],
  "vector_layers": [{
    "id": "road_route_selection_v2",
    "fields": {
      "segment_id": "String",
      "route_key": "String",
      "road_class": "String",
      "is_link": "Boolean",
      "route_status": "String",
      "dataset_revision": "String"
    }
  }]
}';
