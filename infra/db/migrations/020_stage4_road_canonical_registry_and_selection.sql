-- Migration 020: Canonical Road Route Registry, Alias Model, and Dedicated Selection MVT Sources

ALTER TABLE stage4.road
    ADD COLUMN IF NOT EXISTS route_identity_source text DEFAULT 'unassigned',
    ADD COLUMN IF NOT EXISTS name_latin text;

ALTER TABLE stage4.road_major
    ADD COLUMN IF NOT EXISTS route_identity_source text DEFAULT 'unassigned',
    ADD COLUMN IF NOT EXISTS name_latin text;

ALTER TABLE stage4.road_regional
    ADD COLUMN IF NOT EXISTS route_identity_source text DEFAULT 'unassigned',
    ADD COLUMN IF NOT EXISTS name_latin text;

-- 1. Canonical Road Route Registry Table
CREATE TABLE IF NOT EXISTS stage4.road_route (
    route_key text PRIMARY KEY,
    route_ref text NOT NULL,
    route_family text NOT NULL,
    route_number integer,
    route_name text,
    route_name_fr text,
    route_name_ar text,
    network text,
    source_authority text,
    source_dataset text,
    source_release text,
    identity_status text DEFAULT 'governed',
    coverage_km double precision DEFAULT 0.0,
    segment_count integer DEFAULT 0,
    validation_status text DEFAULT 'PENDING'
);

-- 2. Route Alias Table
CREATE TABLE IF NOT EXISTS stage4.road_route_alias (
    id serial PRIMARY KEY,
    route_key text NOT NULL REFERENCES stage4.road_route(route_key) ON DELETE CASCADE,
    alias text NOT NULL,
    alias_type text NOT NULL,
    source text,
    authority text,
    confidence text DEFAULT 'high',
    created_at timestamptz DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_route_alias UNIQUE (route_key, alias)
);

CREATE INDEX IF NOT EXISTS idx_road_route_alias_key ON stage4.road_route_alias(route_key);
CREATE INDEX IF NOT EXISTS idx_road_route_alias_val ON stage4.road_route_alias(alias);

-- 3. Dedicated Route Segment Selection Table (for multi-route & continuous highlighting)
CREATE TABLE IF NOT EXISTS stage4.road_route_segment (
    id bigserial PRIMARY KEY,
    segment_id text NOT NULL,
    route_key text NOT NULL REFERENCES stage4.road_route(route_key) ON DELETE CASCADE,
    road_class text NOT NULL,
    is_bridge boolean DEFAULT false,
    is_tunnel boolean DEFAULT false,
    geom geometry(MULTILINESTRING, 4326) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_road_route_seg_key ON stage4.road_route_segment(route_key);
CREATE INDEX IF NOT EXISTS idx_road_route_seg_class ON stage4.road_route_segment(road_class);
CREATE INDEX IF NOT EXISTS idx_road_route_seg_geom ON stage4.road_route_segment USING GIST(geom);

-- 4. Vector Tile Selection Public Views
DROP VIEW IF EXISTS stage4.road_route_public CASCADE;
CREATE VIEW stage4.road_route_public AS
SELECT
    id,
    segment_id,
    route_key,
    road_class,
    is_bridge,
    is_tunnel,
    geom
FROM stage4.road_route_segment;

-- 5. Updated Public Base Views
DROP VIEW IF EXISTS stage4.road_public CASCADE;
CREATE VIEW stage4.road_public AS
SELECT
    r.canonical_id AS id,
    r.source_feature_id,
    r.road_class,
    r.route_key,
    r.route_ref,
    r.display_name,
    r.name_fr,
    r.name_ar,
    r.name_latin,
    r.primary_name,
    r.road_name,
    r.surface,
    r.access,
    r.is_bridge,
    r.is_tunnel,
    r.route_identity_source,
    r.dataset_revision,
    r.geom
FROM stage4.road r;

DROP VIEW IF EXISTS stage4.road_major_public CASCADE;
CREATE VIEW stage4.road_major_public AS
SELECT
    r.id,
    r.source_feature_id,
    r.road_class,
    r.route_key,
    r.route_ref,
    r.display_name,
    r.name_fr,
    r.name_ar,
    r.name_latin,
    r.primary_name,
    r.road_name,
    r.surface,
    r.access,
    r.is_bridge,
    r.is_tunnel,
    r.route_identity_source,
    r.dataset_revision,
    r.geom
FROM stage4.road_major r;

DROP VIEW IF EXISTS stage4.road_regional_public CASCADE;
CREATE VIEW stage4.road_regional_public AS
SELECT
    r.id,
    r.source_feature_id,
    r.road_class,
    r.route_key,
    r.route_ref,
    r.display_name,
    r.name_fr,
    r.name_ar,
    r.name_latin,
    r.primary_name,
    r.road_name,
    r.surface,
    r.access,
    r.is_bridge,
    r.is_tunnel,
    r.route_identity_source,
    r.dataset_revision,
    r.geom
FROM stage4.road_regional r;
