-- Add boundary provenance columns to population dot publication metadata.
ALTER TABLE stage4.population_dot_publication
    ADD COLUMN IF NOT EXISTS boundary_checksum_sha256 text,
    ADD COLUMN IF NOT EXISTS boundary_method text,
    ADD COLUMN IF NOT EXISTS boundary_cell_population_policy text;
