-- Stage 7 completion: one generic, provenance-bearing publication surface for
-- descriptive territorial metrics. NULL remains distinct from zero.
CREATE TABLE IF NOT EXISTS stage4.stage7_metric_public (
    metric_id text NOT NULL,
    admin_code text NOT NULL,
    admin_level text NOT NULL CHECK (admin_level IN ('governorate', 'delegation', 'imada')),
    label text NOT NULL,
    theme text NOT NULL,
    value double precision,
    unit text,
    value_status text NOT NULL CHECK (value_status IN ('available', 'partial', 'unavailable')),
    authority_category text NOT NULL,
    dataset text NOT NULL,
    reference_date text,
    dataset_revision text,
    coverage_ratio double precision CHECK (coverage_ratio IS NULL OR coverage_ratio BETWEEN 0 AND 1),
    limitation text,
    derivation_version text NOT NULL DEFAULT 'unspecified',
    provenance_details jsonb,
    generated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (metric_id, admin_code, derivation_version)
);

CREATE INDEX IF NOT EXISTS stage7_metric_public_admin_idx
    ON stage4.stage7_metric_public (admin_code, theme, label);
