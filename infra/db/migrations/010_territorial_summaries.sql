-- Materialized Phase-2 territorial evidence. Population is intentionally
-- separate from this table because official INS values retain admin semantics.
CREATE TABLE IF NOT EXISTS stage4.territorial_summary_metric (
    admin_code text NOT NULL REFERENCES stage2.admin_unit(code) ON DELETE CASCADE,
    metric_id text NOT NULL,
    label text NOT NULL,
    value double precision,
    unit text,
    authority_category text NOT NULL CHECK (authority_category IN ('modelled_global', 'remote_sensing')),
    dataset text NOT NULL,
    reference_date text,
    dataset_revision text NOT NULL,
    limitation text,
    map_overlay_id text,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (admin_code, metric_id, dataset_revision)
);

CREATE INDEX IF NOT EXISTS territorial_summary_metric_admin_idx
    ON stage4.territorial_summary_metric (admin_code);

COMMENT ON TABLE stage4.territorial_summary_metric IS
'Precomputed zonal summaries for governed Phase-2 raster evidence. Never populated by interactive API requests.';
