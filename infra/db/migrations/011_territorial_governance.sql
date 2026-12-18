-- Territorial correctness hardening: preserve the INS source hierarchy and
-- govern materialized summary revisions independently from display geometry.
ALTER TABLE stage4.ins_value ADD COLUMN IF NOT EXISTS source_admin_code text;
ALTER TABLE stage4.ins_value ADD COLUMN IF NOT EXISTS source_admin_level text;
ALTER TABLE stage4.ins_value ADD COLUMN IF NOT EXISTS source_parent_code text;
ALTER TABLE stage4.ins_value ADD COLUMN IF NOT EXISTS source_delegation_code text;
ALTER TABLE stage4.ins_value ADD COLUMN IF NOT EXISTS source_governorate_code text;
ALTER TABLE stage4.ins_value ADD COLUMN IF NOT EXISTS mapped_stage2_code text;
ALTER TABLE stage4.ins_value ADD COLUMN IF NOT EXISTS source_revision text;

UPDATE stage4.ins_value
SET source_admin_code = admin_code,
    mapped_stage2_code = CASE WHEN match_status <> 'unmatched' THEN admin_code ELSE NULL END
WHERE source_admin_code IS NULL;

ALTER TABLE stage4.territorial_summary_metric ADD COLUMN IF NOT EXISTS dataset_id text;
ALTER TABLE stage4.territorial_summary_metric ADD COLUMN IF NOT EXISTS artifact_id text;
ALTER TABLE stage4.territorial_summary_metric ADD COLUMN IF NOT EXISTS theme text NOT NULL DEFAULT 'territory';
ALTER TABLE stage4.territorial_summary_metric ADD COLUMN IF NOT EXISTS source_artifact_checksum text;
ALTER TABLE stage4.territorial_summary_metric ADD COLUMN IF NOT EXISTS summary_schema_version text NOT NULL DEFAULT 'v2';
ALTER TABLE stage4.territorial_summary_metric ADD COLUMN IF NOT EXISTS derivation_version text NOT NULL DEFAULT 'territorial-summary-v2';
ALTER TABLE stage4.territorial_summary_metric ADD COLUMN IF NOT EXISTS value_status text NOT NULL DEFAULT 'available';
ALTER TABLE stage4.territorial_summary_metric ADD COLUMN IF NOT EXISTS expected_source_units integer;
ALTER TABLE stage4.territorial_summary_metric ADD COLUMN IF NOT EXISTS contributing_source_units integer;
ALTER TABLE stage4.territorial_summary_metric ADD COLUMN IF NOT EXISTS missing_source_units integer;
ALTER TABLE stage4.territorial_summary_metric ADD COLUMN IF NOT EXISTS coverage_ratio double precision;
ALTER TABLE stage4.territorial_summary_metric ADD COLUMN IF NOT EXISTS dimensions jsonb;
ALTER TABLE stage4.territorial_summary_metric ADD COLUMN IF NOT EXISTS generated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE stage4.territorial_summary_metric DROP CONSTRAINT IF EXISTS territorial_summary_metric_status_check;
ALTER TABLE stage4.territorial_summary_metric ADD CONSTRAINT territorial_summary_metric_status_check
  CHECK (value_status IN ('available', 'partial', 'stale', 'unavailable'));

CREATE INDEX IF NOT EXISTS territorial_summary_metric_revision_idx
  ON stage4.territorial_summary_metric (dataset_id, artifact_id, dataset_revision, metric_id);
