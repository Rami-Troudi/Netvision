-- Operational infrastructure contract. Production tables intentionally start empty.
-- Synthetic performance fixtures are generated in-browser only with ?diagnostics=1.
CREATE TABLE IF NOT EXISTS stage4.operational_site (
    id uuid PRIMARY KEY,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
    infrastructure_type text NOT NULL,
    technology_code smallint NOT NULL CHECK (technology_code BETWEEN 0 AND 31),
    operational_status_code smallint NOT NULL CHECK (operational_status_code BETWEEN 0 AND 15),
    capacity numeric(14,2) CHECK (capacity >= 0),
    utilization_pct numeric(5,2) CHECK (utilization_pct BETWEEN 0 AND 100),
    investment_priority smallint CHECK (investment_priority BETWEEN 0 AND 5),
    project_reference text,
    elevation_m numeric(8,2),
    dataset_revision text NOT NULL,
    updated_at timestamptz NOT NULL,
    geom geometry(Point, 4326) NOT NULL
);

CREATE INDEX IF NOT EXISTS operational_site_geom_gix
    ON stage4.operational_site USING gist (geom);
CREATE INDEX IF NOT EXISTS operational_site_filter_idx
    ON stage4.operational_site (technology_code, operational_status_code, investment_priority);

COMMENT ON TABLE stage4.operational_site IS
'Governed operational infrastructure delivery contract. Empty until an authorized source is imported.';

CREATE OR REPLACE VIEW stage4.operational_site_public AS
SELECT id, infrastructure_type, technology_code, operational_status_code,
       capacity, utilization_pct, investment_priority, dataset_revision,
       updated_at, geom
FROM stage4.operational_site;

CREATE OR REPLACE VIEW stage4.operational_site_aggregate AS
SELECT hashtextextended(ST_AsText(ST_SnapToGrid(geom, 0.05)), 0) AS id,
       count(*)::integer AS site_count,
       avg(utilization_pct)::numeric(5,2) AS avg_utilization_pct,
       sum(capacity)::numeric(16,2) AS total_capacity,
       max(investment_priority)::smallint AS max_priority,
       max(dataset_revision) AS dataset_revision,
       ST_SetSRID(ST_Centroid(ST_Collect(geom)), 4326)::geometry(Point, 4326) AS geom
FROM stage4.operational_site
GROUP BY ST_SnapToGrid(geom, 0.05);

INSERT INTO catalog.dataset (id, title, source, provenance, license)
VALUES (
    'stage4.operational.infrastructure',
    'Operational infrastructure sites',
    'Authorized operational source required',
    'Replaceable PostGIS contract. No production records are bundled with the repository.',
    'restricted; source-specific terms required before publication'
)
ON CONFLICT (id) DO NOTHING;
