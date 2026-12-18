-- Statistical GHS-POP symbols. Empty until a governed generation manifest is ingested.
CREATE TABLE IF NOT EXISTS stage4.population_dot (
    id text PRIMARY KEY,
    ordinal integer NOT NULL UNIQUE,
    cohort smallint NOT NULL CHECK (cohort BETWEEN 0 AND 9),
    source_cell_id text NOT NULL,
    source_cell_value numeric NOT NULL CHECK (source_cell_value > 0),
    source_dataset text NOT NULL DEFAULT 'JRC GHS-POP R2023A epoch 2025',
    source_revision text NOT NULL,
    dataset_revision text NOT NULL,
    geom geometry(POINT, 4326) NOT NULL,
    generated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS population_dot_geom_gix ON stage4.population_dot USING gist (geom);
CREATE INDEX IF NOT EXISTS population_dot_revision_idx ON stage4.population_dot (dataset_revision);
CREATE INDEX IF NOT EXISTS population_dot_cohort_idx ON stage4.population_dot (cohort);

CREATE TABLE IF NOT EXISTS stage4.population_dot_publication (
    dataset_id text PRIMARY KEY,
    source_revision text NOT NULL,
    dataset_revision text NOT NULL,
    source_checksum_sha256 text NOT NULL,
    output_checksum_sha256 text NOT NULL,
    method_version text NOT NULL,
    base_unit integer NOT NULL CHECK (base_unit = 100),
    source_population numeric NOT NULL,
    base_dot_count integer NOT NULL,
    residual_population numeric NOT NULL,
    published_at timestamptz NOT NULL DEFAULT now()
);

DROP VIEW IF EXISTS stage4.population_dot_public CASCADE;
CREATE VIEW stage4.population_dot_public AS
SELECT id, ordinal, cohort, source_cell_id, source_cell_value, source_dataset,
       source_revision, dataset_revision, geom
FROM stage4.population_dot;
