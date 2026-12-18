-- Stage 5 Network Model and Context Contract
-- Schema definition for synthetic and authorized network infrastructure.
CREATE SCHEMA IF NOT EXISTS stage5;

CREATE TABLE IF NOT EXISTS stage5.network_site (
    site_id text PRIMARY KEY,
    site_name text NOT NULL,
    geom geometry(Point, 4326) NOT NULL,
    coverage_range_m double precision NOT NULL CHECK (coverage_range_m > 0),
    urban_class text NOT NULL,
    source_type text NOT NULL DEFAULT 'SYNTHETIC',
    generator_revision text NOT NULL DEFAULT 'sousse-mock-v1',
    range_model_revision text NOT NULL DEFAULT 'sousse-mock-sites-v1-2026-09-03',
    is_mock boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- Ensure idempotence for environments where table was previously initialized
ALTER TABLE stage5.network_site ADD COLUMN IF NOT EXISTS source_type text NOT NULL DEFAULT 'SYNTHETIC';
ALTER TABLE stage5.network_site ADD COLUMN IF NOT EXISTS generator_revision text NOT NULL DEFAULT 'sousse-mock-v1';
ALTER TABLE stage5.network_site ALTER COLUMN source_revision DROP NOT NULL;
ALTER TABLE stage5.network_site ADD COLUMN IF NOT EXISTS range_model_revision text NOT NULL DEFAULT 'sousse-mock-sites-v1-2026-09-03';

CREATE INDEX IF NOT EXISTS network_site_geom_gix ON stage5.network_site USING gist (geom);
CREATE INDEX IF NOT EXISTS network_site_urban_class_idx ON stage5.network_site (urban_class);
CREATE INDEX IF NOT EXISTS network_site_source_type_idx ON stage5.network_site (source_type);

CREATE TABLE IF NOT EXISTS stage5.network_site_context (
    site_id text PRIMARY KEY REFERENCES stage5.network_site(site_id) ON DELETE CASCADE,
    population_in_mock_footprint double precision,
    mock_footprint_area_km2 double precision NOT NULL CHECK (mock_footprint_area_km2 > 0),
    population_density_per_km2 double precision,
    built_up_area_km2 double precision,
    built_up_share double precision,
    road_length_km double precision,
    governorate_code text,
    governorate_name text,
    delegation_code text,
    delegation_name text,
    urban_class text NOT NULL,
    context_revision text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- Context metrics must be nullable to prevent zero-fabrication when data is uncomputed or unavailable
ALTER TABLE stage5.network_site_context ALTER COLUMN population_in_mock_footprint DROP NOT NULL;
ALTER TABLE stage5.network_site_context ALTER COLUMN population_density_per_km2 DROP NOT NULL;
ALTER TABLE stage5.network_site_context ALTER COLUMN road_length_km DROP NOT NULL;

CREATE INDEX IF NOT EXISTS network_site_context_gov_idx ON stage5.network_site_context (governorate_code);
CREATE INDEX IF NOT EXISTS network_site_context_del_idx ON stage5.network_site_context (delegation_code);
