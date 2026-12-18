-- Stage 6.3: canonical cell-grain radio performance and governed hierarchy.
-- Raw Orange rows remain in orange_raw. These tables contain only deterministic
-- canonical keys, validated/proposed mapping state, and metric-specific values.

CREATE TABLE IF NOT EXISTS orange.cell (
    revision text NOT NULL REFERENCES orange_meta.import_revision(revision) ON DELETE CASCADE,
    cell_key text NOT NULL,
    technology text NOT NULL CHECK (technology IN ('4G', '5G')),
    node_name text NOT NULL,
    cell_name text NOT NULL,
    cell_id text NOT NULL,
    site_code text,
    mapping_status text NOT NULL CHECK (mapping_status IN ('VALIDATED', 'PROPOSED', 'AMBIGUOUS', 'UNMATCHED')),
    mapping_method text NOT NULL,
    source_family text NOT NULL,
    source_id text NOT NULL,
    first_source_row bigint NOT NULL,
    source_record_count integer NOT NULL CHECK (source_record_count > 0),
    PRIMARY KEY (revision, cell_key),
    UNIQUE (revision, technology, node_name, cell_id),
    FOREIGN KEY (revision, site_code) REFERENCES orange.site(revision, site_code) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS orange.cell_performance (
    revision text NOT NULL,
    cell_key text NOT NULL,
    technology text NOT NULL CHECK (technology IN ('4G', '5G')),
    observed_at timestamptz NOT NULL,
    source_id text NOT NULL,
    source_row_number bigint NOT NULL,
    metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
    quality jsonb NOT NULL DEFAULT '{}'::jsonb,
    PRIMARY KEY (revision, cell_key, observed_at, source_id, source_row_number),
    FOREIGN KEY (revision, cell_key) REFERENCES orange.cell(revision, cell_key) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS orange_cell_site_idx
  ON orange.cell(revision, site_code, technology);
CREATE INDEX IF NOT EXISTS orange_cell_mapping_idx
  ON orange.cell(revision, mapping_status, technology);
CREATE INDEX IF NOT EXISTS orange_cell_performance_period_idx
  ON orange.cell_performance(revision, technology, observed_at);
CREATE INDEX IF NOT EXISTS orange_cell_performance_cell_idx
  ON orange.cell_performance(revision, cell_key, observed_at);

COMMENT ON TABLE orange.cell IS
  'Canonical confidential radio-cell identity. Site linkage is governed by node mapping status; unknown remains unknown.';
COMMENT ON TABLE orange.cell_performance IS
  'Canonical cell-grain KPI observations. Site metrics must be reproducible from this table and remain separate from inventory.';
