-- Stage 7.2: preserve building height evidence without inventing heights.
ALTER TABLE stage4.building
    ADD COLUMN IF NOT EXISTS height_m double precision,
    ADD COLUMN IF NOT EXISTS height_source text,
    ADD COLUMN IF NOT EXISTS height_quality text;

ALTER TABLE stage4.building
    DROP CONSTRAINT IF EXISTS building_height_m_check;

ALTER TABLE stage4.building
    ADD CONSTRAINT building_height_m_check
    CHECK (height_m IS NULL OR height_m >= 0);

DROP VIEW IF EXISTS stage4.building_public CASCADE;
CREATE VIEW stage4.building_public AS
SELECT canonical_id AS id,
       source_feature_id,
       source_provider,
       source_dataset,
       source_release,
       upstream_dataset,
       dataset_revision,
       footprint_area_m2,
       height_m,
       height_source,
       height_quality,
       geom
FROM stage4.building;
