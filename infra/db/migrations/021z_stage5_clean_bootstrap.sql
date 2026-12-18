-- Run before immutable 022, which assumes the old pilot source_revision column.
CREATE SCHEMA IF NOT EXISTS stage5;
CREATE TABLE IF NOT EXISTS stage5.network_site (
    site_id text PRIMARY KEY,
    site_name text NOT NULL,
    geom geometry(Point,4326) NOT NULL,
    coverage_range_m double precision NOT NULL CHECK (coverage_range_m > 0),
    urban_class text NOT NULL,
    source_revision text,
    source_type text NOT NULL DEFAULT 'SYNTHETIC',
    generator_revision text NOT NULL,
    range_model_revision text NOT NULL,
    is_mock boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now()
);
