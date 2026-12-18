-- Stage 7 data correctness: keep source-specific building publication and
-- the measured footprint/height coverage geometries separate.
CREATE TABLE IF NOT EXISTS stage4.building_source_coverage (
    source_provider text NOT NULL,
    source_dataset text NOT NULL,
    dataset_revision text NOT NULL,
    coverage_geom geometry(MULTIPOLYGON, 4326) NOT NULL,
    coverage_area_km2 double precision NOT NULL CHECK (coverage_area_km2 >= 0),
    coverage_type text NOT NULL CHECK (coverage_type IN ('footprint', 'height_raster')),
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    generated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (source_provider, source_dataset, dataset_revision, coverage_type)
);

CREATE INDEX IF NOT EXISTS building_source_coverage_geom_gix
    ON stage4.building_source_coverage USING gist (coverage_geom);

CREATE INDEX IF NOT EXISTS building_source_identity_idx
    ON stage4.building (source_provider, source_dataset, dataset_revision);

DROP VIEW IF EXISTS stage4.overture_buildings_public CASCADE;
CREATE VIEW stage4.overture_buildings_public AS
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
FROM stage4.building
WHERE source_provider = 'Overture Maps Foundation';

DROP VIEW IF EXISTS stage4.gba_buildings_public CASCADE;
CREATE VIEW stage4.gba_buildings_public AS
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
FROM stage4.building
WHERE source_provider = 'TUM / Global Building Atlas';
