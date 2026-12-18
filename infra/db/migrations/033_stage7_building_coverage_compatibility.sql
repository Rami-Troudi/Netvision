-- Compatibility for the legacy populated coverage table: make the governed
-- source/revision/type identity unique without deleting its retained ids.
CREATE UNIQUE INDEX IF NOT EXISTS building_source_coverage_identity_uidx
    ON stage4.building_source_coverage (source_provider, source_dataset, dataset_revision, coverage_type);

ALTER TABLE stage4.building_source_coverage
    ALTER COLUMN metadata SET DEFAULT '{}'::jsonb;
