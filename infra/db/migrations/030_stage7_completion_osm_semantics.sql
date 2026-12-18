-- Stage 7 Completion: repair every existing OSM road row from canonical tags.
-- This is deliberately data-preserving: raw tags remain authoritative and the
-- generalized class is recalculated, never inferred from its previous value.

ALTER TABLE stage4.osm_road
    ADD COLUMN IF NOT EXISTS oneway_direction text;
ALTER TABLE stage4.osm_road_major
    ADD COLUMN IF NOT EXISTS oneway_direction text;
ALTER TABLE stage4.osm_road_regional
    ADD COLUMN IF NOT EXISTS oneway_direction text;

CREATE OR REPLACE FUNCTION stage4.osm_generalized_class(highway_value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT CASE lower(trim(highway_value))
        WHEN 'motorway' THEN 'MAJOR' WHEN 'motorway_link' THEN 'MAJOR'
        WHEN 'trunk' THEN 'MAJOR' WHEN 'trunk_link' THEN 'MAJOR'
        WHEN 'primary' THEN 'MAJOR' WHEN 'primary_link' THEN 'MAJOR'
        WHEN 'secondary' THEN 'SECONDARY' WHEN 'secondary_link' THEN 'SECONDARY'
        WHEN 'tertiary' THEN 'SECONDARY' WHEN 'tertiary_link' THEN 'SECONDARY'
        WHEN 'residential' THEN 'LOCAL' WHEN 'living_street' THEN 'LOCAL'
        WHEN 'unclassified' THEN 'LOCAL' WHEN 'road' THEN 'LOCAL'
        WHEN 'service' THEN 'SERVICE_TRACK' WHEN 'track' THEN 'SERVICE_TRACK'
        WHEN 'pedestrian' THEN 'NON_MOTOR' WHEN 'footway' THEN 'NON_MOTOR'
        WHEN 'path' THEN 'NON_MOTOR' WHEN 'cycleway' THEN 'NON_MOTOR'
        WHEN 'steps' THEN 'NON_MOTOR' WHEN 'bridleway' THEN 'NON_MOTOR'
        ELSE 'OTHER'
    END
$$;

ALTER TABLE stage4.osm_road DROP CONSTRAINT IF EXISTS osm_road_generalized_class_check;
UPDATE stage4.osm_road
SET generalized_class = stage4.osm_generalized_class(highway),
    oneway_normalized = CASE lower(trim(oneway))
        WHEN '-1' THEN true WHEN 'yes' THEN true WHEN 'true' THEN true WHEN '1' THEN true
        WHEN 'no' THEN false WHEN 'false' THEN false WHEN '0' THEN false ELSE NULL END,
    oneway_direction = CASE lower(trim(oneway))
        WHEN '-1' THEN 'reverse' WHEN 'yes' THEN 'forward' WHEN 'true' THEN 'forward' WHEN '1' THEN 'forward'
        WHEN 'no' THEN 'both' WHEN 'false' THEN 'both' WHEN '0' THEN 'both' ELSE NULL END;
ALTER TABLE stage4.osm_road ADD CONSTRAINT osm_road_generalized_class_check
    CHECK (generalized_class IN ('MAJOR', 'SECONDARY', 'LOCAL', 'SERVICE_TRACK', 'NON_MOTOR', 'OTHER'));

UPDATE stage4.osm_road_major AS lod
SET generalized_class = source.generalized_class,
    oneway_normalized = source.oneway_normalized,
    oneway_direction = source.oneway_direction
FROM stage4.osm_road AS source WHERE source.id = lod.id;
UPDATE stage4.osm_road_regional AS lod
SET generalized_class = source.generalized_class,
    oneway_normalized = source.oneway_normalized,
    oneway_direction = source.oneway_direction
FROM stage4.osm_road AS source WHERE source.id = lod.id;

DROP VIEW IF EXISTS stage4.osm_road_detail CASCADE;
CREATE VIEW stage4.osm_road_detail AS
SELECT id, osm_id, highway, road_class, ref, name, name_fr, name_ar, surface,
       access, service, tracktype, bridge, tunnel, oneway,
       bridge_normalized, tunnel_normalized, oneway_normalized, oneway_direction,
       lanes, maxspeed, generalized_class, geom
FROM stage4.osm_road;

DROP VIEW IF EXISTS stage4.osm_road_major_public CASCADE;
CREATE VIEW stage4.osm_road_major_public AS
SELECT id, id AS source_feature_id, osm_id, highway, road_class, ref,
       ref AS route_ref, NULL::text AS route_key, COALESCE(name_fr, name_ar, ref) AS primary_name,
       name, name_fr, name_ar, COALESCE(name_fr, name_ar, ref, highway) AS display_name,
       surface, access, service, tracktype, bridge, tunnel, oneway,
       bridge_normalized AS is_bridge, tunnel_normalized AS is_tunnel,
       oneway_normalized AS is_oneway, oneway_direction, generalized_class, lanes, maxspeed, geom
FROM stage4.osm_road_major;

DROP VIEW IF EXISTS stage4.osm_road_regional_public CASCADE;
CREATE VIEW stage4.osm_road_regional_public AS
SELECT id, id AS source_feature_id, osm_id, highway, road_class, ref,
       ref AS route_ref, NULL::text AS route_key, COALESCE(name_fr, name_ar, ref) AS primary_name,
       name, name_fr, name_ar, COALESCE(name_fr, name_ar, ref, highway) AS display_name,
       surface, access, service, tracktype, bridge, tunnel, oneway,
       bridge_normalized AS is_bridge, tunnel_normalized AS is_tunnel,
       oneway_normalized AS is_oneway, oneway_direction, generalized_class, lanes, maxspeed, geom
FROM stage4.osm_road_regional;

DROP VIEW IF EXISTS stage4.osm_road_detail_public CASCADE;
CREATE VIEW stage4.osm_road_detail_public AS
SELECT id, id AS source_feature_id, osm_id, highway, road_class, ref,
       ref AS route_ref, NULL::text AS route_key, COALESCE(name_fr, name_ar, ref) AS primary_name,
       name, name_fr, name_ar, COALESCE(name_fr, name_ar, ref, highway) AS display_name,
       surface, access, service, tracktype, bridge, tunnel, oneway,
       bridge_normalized AS is_bridge, tunnel_normalized AS is_tunnel,
       oneway_normalized AS is_oneway, oneway_direction, generalized_class, lanes, maxspeed, geom
FROM stage4.osm_road;
