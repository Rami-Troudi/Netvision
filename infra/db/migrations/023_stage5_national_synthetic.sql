ALTER TABLE stage5.network_site
    ADD COLUMN dataset_revision text,
    ADD COLUMN generation_reason text CHECK (generation_reason IN
        ('PUBLIC_EVIDENCE','GIS_DEMAND','COVERAGE_INFILL','RURAL_SERVICE')),
    ADD COLUMN evidence_score double precision CHECK (evidence_score BETWEEN 0 AND 1);
ALTER TABLE stage5.network_site ALTER COLUMN generator_revision DROP DEFAULT;
ALTER TABLE stage5.network_site ALTER COLUMN range_model_revision DROP DEFAULT;
CREATE INDEX network_site_revision_idx ON stage5.network_site(dataset_revision);
CREATE TABLE stage5.network_publication (
    dataset_id text PRIMARY KEY,
    dataset_revision text NOT NULL,
    generator_revision text NOT NULL,
    inventory_sha256 text NOT NULL,
    coverage_artifact_id text NOT NULL,
    site_count integer NOT NULL CHECK (site_count > 0),
    manifest jsonb NOT NULL,
    published_at timestamptz NOT NULL DEFAULT now()
);
