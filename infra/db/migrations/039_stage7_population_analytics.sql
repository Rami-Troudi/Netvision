-- Stage 7 population analytics: canonical, source-revisioned H3 cells.
-- The table is populated from every governed base dot.  It is not a client
-- aggregation of thinned display points or of individual MVT tiles.
CREATE TABLE IF NOT EXISTS stage4.population_h3 (
    dataset_id text NOT NULL,
    source_revision text NOT NULL,
    dataset_revision text NOT NULL,
    h3_resolution smallint NOT NULL CHECK (h3_resolution BETWEEN 0 AND 15),
    h3_index text NOT NULL,
    population_mass numeric NOT NULL CHECK (population_mass >= 0),
    dot_count integer NOT NULL CHECK (dot_count > 0),
    geom geometry(POLYGON, 4326) NOT NULL,
    generated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (dataset_id, dataset_revision, h3_resolution, h3_index)
);

CREATE INDEX IF NOT EXISTS population_h3_geom_gix
    ON stage4.population_h3 USING gist (geom);
CREATE INDEX IF NOT EXISTS population_h3_revision_idx
    ON stage4.population_h3 (dataset_id, dataset_revision, h3_resolution);

CREATE TABLE IF NOT EXISTS stage4.population_h3_publication (
    dataset_id text PRIMARY KEY,
    source_revision text NOT NULL,
    dataset_revision text NOT NULL,
    h3_resolution smallint NOT NULL CHECK (h3_resolution BETWEEN 0 AND 15),
    h3_cell_count integer NOT NULL CHECK (h3_cell_count >= 0),
    input_dot_count integer NOT NULL CHECK (input_dot_count >= 0),
    population_mass numeric NOT NULL CHECK (population_mass >= 0),
    output_checksum_sha256 text NOT NULL CHECK (output_checksum_sha256 ~ '^[a-f0-9]{64}$'),
    method_version text NOT NULL,
    published_at timestamptz NOT NULL DEFAULT now()
);

DROP VIEW IF EXISTS stage4.population_h3_public CASCADE;
CREATE VIEW stage4.population_h3_public AS
SELECT h.h3_index,
       h.h3_resolution,
       h.population_mass,
       h.dot_count,
       h.source_revision,
       h.dataset_revision,
       h.geom
FROM stage4.population_h3 h
JOIN stage4.population_h3_publication p
  ON p.dataset_id = h.dataset_id
 AND p.dataset_revision = h.dataset_revision
 AND p.h3_resolution = h.h3_resolution
WHERE h.dataset_id = 'stage4.ghsl.population-dots';
