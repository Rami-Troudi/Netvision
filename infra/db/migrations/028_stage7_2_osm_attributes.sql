-- Stage 7.2: preserve OSM source attributes and truthful null semantics.
ALTER TABLE stage4.osm_road
    ADD COLUMN IF NOT EXISTS name text,
    ADD COLUMN IF NOT EXISTS access text,
    ADD COLUMN IF NOT EXISTS service text,
    ADD COLUMN IF NOT EXISTS tracktype text,
    ADD COLUMN IF NOT EXISTS bridge text,
    ADD COLUMN IF NOT EXISTS tunnel text,
    ADD COLUMN IF NOT EXISTS oneway text,
    ADD COLUMN IF NOT EXISTS bridge_normalized boolean,
    ADD COLUMN IF NOT EXISTS tunnel_normalized boolean,
    ADD COLUMN IF NOT EXISTS oneway_normalized boolean;

ALTER TABLE stage4.osm_road_major
    ADD COLUMN IF NOT EXISTS name text,
    ADD COLUMN IF NOT EXISTS access text,
    ADD COLUMN IF NOT EXISTS service text,
    ADD COLUMN IF NOT EXISTS tracktype text,
    ADD COLUMN IF NOT EXISTS bridge text,
    ADD COLUMN IF NOT EXISTS tunnel text,
    ADD COLUMN IF NOT EXISTS oneway text,
    ADD COLUMN IF NOT EXISTS bridge_normalized boolean,
    ADD COLUMN IF NOT EXISTS tunnel_normalized boolean,
    ADD COLUMN IF NOT EXISTS oneway_normalized boolean;

ALTER TABLE stage4.osm_road_regional
    ADD COLUMN IF NOT EXISTS name text,
    ADD COLUMN IF NOT EXISTS access text,
    ADD COLUMN IF NOT EXISTS service text,
    ADD COLUMN IF NOT EXISTS tracktype text,
    ADD COLUMN IF NOT EXISTS bridge text,
    ADD COLUMN IF NOT EXISTS tunnel text,
    ADD COLUMN IF NOT EXISTS oneway text,
    ADD COLUMN IF NOT EXISTS bridge_normalized boolean,
    ADD COLUMN IF NOT EXISTS tunnel_normalized boolean,
    ADD COLUMN IF NOT EXISTS oneway_normalized boolean;

ALTER TABLE stage4.osm_road_publication
    ADD COLUMN IF NOT EXISTS service_track_count integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS non_motor_count integer NOT NULL DEFAULT 0;

ALTER TABLE stage4.osm_road DROP CONSTRAINT IF EXISTS osm_road_generalized_class_check;

UPDATE stage4.osm_road
SET generalized_class = CASE
    WHEN highway IN ('motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link') THEN 'MAJOR'
    WHEN highway IN ('secondary', 'secondary_link', 'tertiary', 'tertiary_link') THEN 'SECONDARY'
    WHEN highway IN ('residential', 'living_street', 'unclassified', 'road') THEN 'LOCAL'
    WHEN highway IN ('service', 'track') THEN 'SERVICE_TRACK'
    WHEN highway IN ('pedestrian', 'footway', 'path', 'cycleway', 'steps', 'bridleway') THEN 'NON_MOTOR'
    ELSE 'OTHER'
END
WHERE generalized_class = 'ACCESS';

ALTER TABLE stage4.osm_road ADD CONSTRAINT osm_road_generalized_class_check
    CHECK (generalized_class IN ('MAJOR', 'SECONDARY', 'LOCAL', 'SERVICE_TRACK', 'NON_MOTOR', 'OTHER'));

DROP VIEW IF EXISTS stage4.osm_road_detail CASCADE;
CREATE VIEW stage4.osm_road_detail AS
SELECT id, osm_id, highway, road_class, ref, name, name_fr, name_ar,
       surface, access, service, tracktype, bridge, tunnel, oneway,
       bridge_normalized, tunnel_normalized, oneway_normalized,
       lanes, maxspeed, generalized_class, geom
FROM stage4.osm_road;

DROP VIEW IF EXISTS stage4.osm_road_major_public CASCADE;
CREATE VIEW stage4.osm_road_major_public AS
SELECT id, id AS source_feature_id, osm_id, highway, road_class, ref,
       ref AS route_ref, NULL::text AS route_key, COALESCE(name_fr, name_ar, ref) AS primary_name,
       name, name_fr, name_ar, COALESCE(name_fr, name_ar, ref, highway) AS display_name,
       surface, access, service, tracktype, bridge, tunnel, oneway,
       bridge_normalized AS is_bridge, tunnel_normalized AS is_tunnel,
       oneway_normalized AS is_oneway, generalized_class, lanes, maxspeed, geom
FROM stage4.osm_road_major;

DROP VIEW IF EXISTS stage4.osm_road_regional_public CASCADE;
CREATE VIEW stage4.osm_road_regional_public AS
SELECT id, id AS source_feature_id, osm_id, highway, road_class, ref,
       ref AS route_ref, NULL::text AS route_key, COALESCE(name_fr, name_ar, ref) AS primary_name,
       name, name_fr, name_ar, COALESCE(name_fr, name_ar, ref, highway) AS display_name,
       surface, access, service, tracktype, bridge, tunnel, oneway,
       bridge_normalized AS is_bridge, tunnel_normalized AS is_tunnel,
       oneway_normalized AS is_oneway, generalized_class, lanes, maxspeed, geom
FROM stage4.osm_road_regional;

DROP VIEW IF EXISTS stage4.osm_road_detail_public CASCADE;
CREATE VIEW stage4.osm_road_detail_public AS
SELECT id, id AS source_feature_id, osm_id, highway, road_class, ref,
       ref AS route_ref, NULL::text AS route_key, COALESCE(name_fr, name_ar, ref) AS primary_name,
       name, name_fr, name_ar, COALESCE(name_fr, name_ar, ref, highway) AS display_name,
       surface, access, service, tracktype, bridge, tunnel, oneway,
       bridge_normalized AS is_bridge, tunnel_normalized AS is_tunnel,
       oneway_normalized AS is_oneway, generalized_class, lanes, maxspeed, geom
FROM stage4.osm_road;
