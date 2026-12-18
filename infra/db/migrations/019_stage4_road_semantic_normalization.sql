-- Migration 019: Road Semantic Normalization & Multi-Route Membership
-- Adds structured route identity, multilingual names, and normalized route memberships.

ALTER TABLE stage4.road
    ADD COLUMN IF NOT EXISTS route_key text,
    ADD COLUMN IF NOT EXISTS route_ref text,
    ADD COLUMN IF NOT EXISTS primary_name text,
    ADD COLUMN IF NOT EXISTS name_fr text,
    ADD COLUMN IF NOT EXISTS name_ar text,
    ADD COLUMN IF NOT EXISTS display_name text;

CREATE INDEX IF NOT EXISTS road_route_key_idx ON stage4.road (route_key);
CREATE INDEX IF NOT EXISTS road_route_ref_idx ON stage4.road (route_ref);

-- Structured route membership table for multi-route segments
CREATE TABLE IF NOT EXISTS stage4.road_route_membership (
    segment_canonical_id text NOT NULL REFERENCES stage4.road(canonical_id) ON DELETE CASCADE,
    route_key text NOT NULL,
    route_ref_raw text,
    route_ref_normalized text,
    route_network text,
    route_name text,
    wikidata text,
    between jsonb,
    source_release text NOT NULL,
    dataset_revision text NOT NULL,
    PRIMARY KEY (segment_canonical_id, route_key)
);

CREATE INDEX IF NOT EXISTS road_route_membership_key_idx ON stage4.road_route_membership (route_key);
CREATE INDEX IF NOT EXISTS road_route_membership_seg_idx ON stage4.road_route_membership (segment_canonical_id);

-- Update road_major table
ALTER TABLE stage4.road_major
    ADD COLUMN IF NOT EXISTS route_key text,
    ADD COLUMN IF NOT EXISTS route_ref text,
    ADD COLUMN IF NOT EXISTS primary_name text,
    ADD COLUMN IF NOT EXISTS name_fr text,
    ADD COLUMN IF NOT EXISTS name_ar text,
    ADD COLUMN IF NOT EXISTS display_name text;

CREATE INDEX IF NOT EXISTS road_major_route_key_idx ON stage4.road_major (route_key);

-- Update road_regional table
ALTER TABLE stage4.road_regional
    ADD COLUMN IF NOT EXISTS route_key text,
    ADD COLUMN IF NOT EXISTS route_ref text,
    ADD COLUMN IF NOT EXISTS primary_name text,
    ADD COLUMN IF NOT EXISTS name_fr text,
    ADD COLUMN IF NOT EXISTS name_ar text,
    ADD COLUMN IF NOT EXISTS display_name text;

CREATE INDEX IF NOT EXISTS road_regional_route_key_idx ON stage4.road_regional (route_key);

-- Recreate public views exposing the new semantic fields
DROP VIEW IF EXISTS stage4.road_public CASCADE;
CREATE VIEW stage4.road_public AS
SELECT canonical_id AS id,
       source_feature_id,
       source_provider,
       source_dataset,
       source_release,
       dataset_revision,
       road_class,
       route_key,
       route_ref,
       primary_name,
       name_fr,
       name_ar,
       COALESCE(display_name, road_name, name_fr, primary_name, name_ar, route_ref, 'Segment routier') AS display_name,
       road_name,
       surface,
       access,
       is_bridge,
       is_tunnel,
       geom
FROM stage4.road;

DROP VIEW IF EXISTS stage4.road_major_public CASCADE;
CREATE VIEW stage4.road_major_public AS
SELECT id,
       source_feature_id,
       road_class,
       route_key,
       route_ref,
       primary_name,
       name_fr,
       name_ar,
       COALESCE(display_name, road_name, name_fr, primary_name, name_ar, route_ref, 'Axe majeur') AS display_name,
       road_name,
       surface,
       access,
       is_bridge,
       is_tunnel,
       geom
FROM stage4.road_major;

DROP VIEW IF EXISTS stage4.road_regional_public CASCADE;
CREATE VIEW stage4.road_regional_public AS
SELECT id,
       source_feature_id,
       road_class,
       route_key,
       route_ref,
       primary_name,
       name_fr,
       name_ar,
       COALESCE(display_name, road_name, name_fr, primary_name, name_ar, route_ref, 'Axe régional') AS display_name,
       road_name,
       surface,
       access,
       is_bridge,
       is_tunnel,
       geom
FROM stage4.road_regional;
