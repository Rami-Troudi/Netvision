-- Stage 6.1 local confidential Orange foundation. No source data is bundled.
CREATE SCHEMA IF NOT EXISTS orange_meta;
CREATE SCHEMA IF NOT EXISTS orange_raw;
CREATE SCHEMA IF NOT EXISTS orange;

CREATE TABLE IF NOT EXISTS orange_meta.import_revision (
    revision text PRIMARY KEY,
    ingested_at timestamptz NOT NULL DEFAULT now(),
    source_period_start timestamptz,
    source_period_end timestamptz,
    source_file_count integer NOT NULL CHECK (source_file_count >= 0),
    source_record_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
    source_checksums_sha256 jsonb NOT NULL DEFAULT '{}'::jsonb,
    validation_status text NOT NULL CHECK (validation_status IN ('VALIDATING', 'PASSED', 'FAILED')),
    validation_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
    activated_at timestamptz
);

CREATE TABLE IF NOT EXISTS orange_meta.active_publication (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    revision text NOT NULL REFERENCES orange_meta.import_revision(revision),
    activated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS orange_raw.site_inventory (
    revision text NOT NULL REFERENCES orange_meta.import_revision(revision) ON DELETE CASCADE,
    source_id text NOT NULL,
    row_number bigint NOT NULL,
    site_code text,
    snapshot_month date,
    source_values jsonb NOT NULL,
    ingested_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (revision, source_id, row_number)
);

CREATE TABLE IF NOT EXISTS orange_raw.kpi_4g (
    revision text NOT NULL REFERENCES orange_meta.import_revision(revision) ON DELETE CASCADE,
    source_id text NOT NULL,
    row_number bigint NOT NULL,
    observed_at timestamptz,
    node_name text,
    cell_name text,
    local_cell_id text,
    integrity numeric,
    source_values jsonb NOT NULL,
    ingested_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (revision, source_id, row_number)
);

CREATE TABLE IF NOT EXISTS orange_raw.kpi_5g (
    revision text NOT NULL REFERENCES orange_meta.import_revision(revision) ON DELETE CASCADE,
    source_id text NOT NULL,
    row_number bigint NOT NULL,
    observed_at timestamptz,
    node_name text,
    cell_name text,
    nr_cell_id text,
    integrity numeric,
    source_values jsonb NOT NULL,
    ingested_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (revision, source_id, row_number)
);

CREATE TABLE IF NOT EXISTS orange.site (
    revision text NOT NULL REFERENCES orange_meta.import_revision(revision) ON DELETE CASCADE,
    site_code text NOT NULL,
    first_seen_month date,
    last_seen_month date,
    PRIMARY KEY (revision, site_code)
);

CREATE TABLE IF NOT EXISTS orange.site_snapshot (
    revision text NOT NULL,
    site_code text NOT NULL,
    snapshot_month date NOT NULL,
    status text,
    governorate text,
    delegation text,
    sector text,
    latitude double precision,
    longitude double precision,
    technology jsonb NOT NULL DEFAULT '{}'::jsonb,
    frequency_layers jsonb NOT NULL DEFAULT '{}'::jsonb,
    configuration jsonb NOT NULL DEFAULT '{}'::jsonb,
    transmission jsonb NOT NULL DEFAULT '{}'::jsonb,
    infrastructure jsonb NOT NULL DEFAULT '{}'::jsonb,
    quality jsonb NOT NULL DEFAULT '{}'::jsonb,
    source_row_count integer NOT NULL DEFAULT 1,
    PRIMARY KEY (revision, site_code, snapshot_month),
    FOREIGN KEY (revision, site_code) REFERENCES orange.site(revision, site_code) ON DELETE CASCADE,
    CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
    CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180)
);

CREATE TABLE IF NOT EXISTS orange.site_commercial (
    revision text NOT NULL,
    site_code text NOT NULL,
    snapshot_month date NOT NULL,
    customer_base jsonb NOT NULL DEFAULT '{}'::jsonb,
    churn jsonb NOT NULL DEFAULT '{}'::jsonb,
    gross_additions jsonb NOT NULL DEFAULT '{}'::jsonb,
    usage jsonb NOT NULL DEFAULT '{}'::jsonb,
    privacy_transformed_proxies jsonb NOT NULL DEFAULT '{}'::jsonb,
    PRIMARY KEY (revision, site_code, snapshot_month),
    FOREIGN KEY (revision, site_code, snapshot_month)
      REFERENCES orange.site_snapshot(revision, site_code, snapshot_month) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS orange.node_site_mapping (
    revision text NOT NULL REFERENCES orange_meta.import_revision(revision) ON DELETE CASCADE,
    technology text NOT NULL CHECK (technology IN ('4G', '5G')),
    node_name text NOT NULL,
    site_code text,
    mapping_status text NOT NULL CHECK (mapping_status IN ('VALIDATED', 'PROPOSED', 'AMBIGUOUS', 'UNMATCHED')),
    mapping_method text NOT NULL,
    evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
    PRIMARY KEY (revision, technology, node_name),
    FOREIGN KEY (revision, site_code) REFERENCES orange.site(revision, site_code) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS orange.site_performance (
    revision text NOT NULL,
    site_code text NOT NULL,
    technology text NOT NULL CHECK (technology IN ('4G', '5G')),
    observed_at timestamptz NOT NULL,
    metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
    aggregation_quality jsonb NOT NULL DEFAULT '{}'::jsonb,
    source_cell_count integer NOT NULL CHECK (source_cell_count > 0),
    PRIMARY KEY (revision, site_code, technology, observed_at),
    FOREIGN KEY (revision, site_code) REFERENCES orange.site(revision, site_code) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS orange_snapshot_location_idx
  ON orange.site_snapshot(revision, snapshot_month);
CREATE INDEX IF NOT EXISTS orange_4g_node_time_idx ON orange_raw.kpi_4g(revision, node_name, observed_at);
CREATE INDEX IF NOT EXISTS orange_5g_node_time_idx ON orange_raw.kpi_5g(revision, node_name, observed_at);

CREATE OR REPLACE VIEW orange.site_current AS
SELECT DISTINCT ON (s.revision, s.site_code) s.*
FROM orange.site_snapshot s
ORDER BY s.revision, s.site_code, s.snapshot_month DESC;

CREATE OR REPLACE VIEW orange.site_current_map AS
SELECT s.site_code, s.status, s.governorate, s.delegation, s.sector,
       s.snapshot_month, s.technology, s.quality, s.revision AS dataset_revision,
       ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326)::geometry(Point, 4326) AS geom
FROM orange.site_current s
JOIN orange_meta.active_publication a ON a.revision = s.revision
WHERE s.latitude BETWEEN 30.0 AND 38.0 AND s.longitude BETWEEN 7.0 AND 12.0;

CREATE OR REPLACE VIEW orange.site_aggregate_map AS
SELECT hashtextextended(ST_AsText(ST_SnapToGrid(geom, 0.05)), 0) AS id,
       count(*)::integer AS site_count, max(dataset_revision) AS dataset_revision,
       ST_SetSRID(ST_Centroid(ST_Collect(geom)), 4326)::geometry(Point, 4326) AS geom
FROM orange.site_current_map
GROUP BY ST_SnapToGrid(geom, 0.05);

COMMENT ON SCHEMA orange_raw IS 'Local confidential source evidence; never exposed through public APIs or telemetry.';
COMMENT ON VIEW orange.site_current_map IS 'Confidential site-level publication only; cells are never map entities.';
