-- Height evidence is a separate governed capability from building footprint
-- count. These fields are refreshed by the height import/publish step.
ALTER TABLE stage4.building_publication
    ADD COLUMN IF NOT EXISTS height_known_count integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS height_coverage_ratio double precision,
    ADD COLUMN IF NOT EXISTS height_coverage_area_km2 double precision;

ALTER TABLE stage4.building_publication
    DROP CONSTRAINT IF EXISTS building_publication_height_known_count_check;

ALTER TABLE stage4.building_publication
    ADD CONSTRAINT building_publication_height_known_count_check
    CHECK (height_known_count >= 0 AND height_known_count <= feature_count);

-- Deterministic local morphology publication contract. The publisher only
-- refreshes rows; persistent schema belongs to migrations.
CREATE TABLE IF NOT EXISTS stage4.morphology_local_h3 (
    h3_index text PRIMARY KEY,
    h3_resolution smallint NOT NULL,
    building_count integer NOT NULL,
    footprint_area_m2 double precision NOT NULL,
    cell_area_m2 double precision NOT NULL,
    ground_space_index double precision NOT NULL,
    building_density_per_km2 double precision NOT NULL,
    height_known_count integer NOT NULL DEFAULT 0,
    height_mean_m double precision,
    geom geometry(Polygon, 4326) NOT NULL,
    generated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT morphology_local_h3_area_check CHECK (footprint_area_m2 >= 0),
    CONSTRAINT morphology_local_h3_gsi_check CHECK (ground_space_index >= 0)
);

CREATE INDEX IF NOT EXISTS morphology_local_h3_geom_gix
    ON stage4.morphology_local_h3 USING gist (geom);

CREATE OR REPLACE VIEW stage4.morphology_local_h3_public AS
SELECT h3_index, h3_resolution, building_count,
       ROUND(footprint_area_m2::numeric, 2) AS footprint_area_m2,
       ROUND(ground_space_index::numeric, 4) AS ground_space_index,
       ROUND(building_density_per_km2::numeric, 2) AS building_density_per_km2,
       height_known_count, ROUND(height_mean_m::numeric, 2) AS height_mean_m, geom
FROM stage4.morphology_local_h3;
