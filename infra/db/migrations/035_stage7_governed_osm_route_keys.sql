-- Publish route-wide identity for OSM features only when the explicit OSM
-- reference exactly matches a route in the governed canonical registry.
-- Unmatched references remain segment-only and must not acquire invented
-- route identity in the browser.

CREATE OR REPLACE VIEW stage4.osm_road_major_public AS
SELECT r.id, r.id AS source_feature_id, r.osm_id, r.highway, r.road_class, r.ref,
       r.ref AS route_ref, governed.route_key, COALESCE(r.name_fr, r.name_ar, r.ref) AS primary_name,
       r.name, r.name_fr, r.name_ar, COALESCE(r.name_fr, r.name_ar, r.ref, r.highway) AS display_name,
       r.surface, r.access, r.service, r.tracktype, r.bridge, r.tunnel, r.oneway,
       r.bridge_normalized AS is_bridge, r.tunnel_normalized AS is_tunnel,
       r.oneway_normalized AS is_oneway, r.oneway_direction, r.generalized_class, r.lanes, r.maxspeed, r.geom
FROM stage4.osm_road_major r
LEFT JOIN stage4.road_route governed ON governed.route_key = r.ref;

CREATE OR REPLACE VIEW stage4.osm_road_regional_public AS
SELECT r.id, r.id AS source_feature_id, r.osm_id, r.highway, r.road_class, r.ref,
       r.ref AS route_ref, governed.route_key, COALESCE(r.name_fr, r.name_ar, r.ref) AS primary_name,
       r.name, r.name_fr, r.name_ar, COALESCE(r.name_fr, r.name_ar, r.ref, r.highway) AS display_name,
       r.surface, r.access, r.service, r.tracktype, r.bridge, r.tunnel, r.oneway,
       r.bridge_normalized AS is_bridge, r.tunnel_normalized AS is_tunnel,
       r.oneway_normalized AS is_oneway, r.oneway_direction, r.generalized_class, r.lanes, r.maxspeed, r.geom
FROM stage4.osm_road_regional r
LEFT JOIN stage4.road_route governed ON governed.route_key = r.ref;

CREATE OR REPLACE VIEW stage4.osm_road_detail_public AS
SELECT r.id, r.id AS source_feature_id, r.osm_id, r.highway, r.road_class, r.ref,
       r.ref AS route_ref, governed.route_key, COALESCE(r.name_fr, r.name_ar, r.ref) AS primary_name,
       r.name, r.name_fr, r.name_ar, COALESCE(r.name_fr, r.name_ar, r.ref, r.highway) AS display_name,
       r.surface, r.access, r.service, r.tracktype, r.bridge, r.tunnel, r.oneway,
       r.bridge_normalized AS is_bridge, r.tunnel_normalized AS is_tunnel,
       r.oneway_normalized AS is_oneway, r.oneway_direction, r.generalized_class, r.lanes, r.maxspeed, r.geom
FROM stage4.osm_road r
LEFT JOIN stage4.road_route governed ON governed.route_key = r.ref;

COMMENT ON VIEW stage4.osm_road_major_public IS
  'National OSM road LOD with exact-match canonical route identity from stage4.road_route.';
COMMENT ON VIEW stage4.osm_road_regional_public IS
  'Regional OSM road LOD with exact-match canonical route identity from stage4.road_route.';
COMMENT ON VIEW stage4.osm_road_detail_public IS
  'Detailed OSM roads with exact-match canonical route identity from stage4.road_route.';
