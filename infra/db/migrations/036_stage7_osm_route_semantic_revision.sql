-- The governed route-key join changes the vector-tile contract without
-- changing the pinned OSM source artifact. Advance the semantic revision and
-- publication time so every runtime receives a fresh cache identity.

UPDATE stage4.osm_road_publication
SET dataset_revision = CASE
        WHEN dataset_revision ~ '-v[0-9]+$'
            THEN regexp_replace(dataset_revision, '-v[0-9]+$', '-v2')
        ELSE dataset_revision || '-route-v2'
    END,
    published_at = now();
