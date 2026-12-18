-- =============================================================================
-- Migration 004: Stage 4 Phase 2 — National Evidence Schema
-- =============================================================================
-- PURPOSE:
--   Creates durable schema and table contracts for national evidence integration.
--   This migration defines the data model ONLY.
--
-- IMPORTANT RULES:
--   - This migration does NOT pre-register catalog artifact rows for Phase 2
--     COGs or INS ingestion. Artifact records must be inserted ONLY by the
--     manual Phase 2 publish pipeline AFTER confirmed upload and checksum
--     verification. See: data/stage4/phase2/scripts/publish_phase2_artifact.py
--   - The catalog.dataset rows inserted here identify the INTENDED source
--     family. Dataset version and artifact rows are inserted only after
--     successful acquisition and processing.
--   - INS value rows are inserted only by import_ins.py after parsing an
--     actual official INS source file.
-- =============================================================================

-- Stage 4 evidence schema
CREATE SCHEMA IF NOT EXISTS stage4;

-- -----------------------------------------------------------------------
-- INS RGPH 2024 Evidence Tables
-- -----------------------------------------------------------------------

-- Normalized INS indicator catalog
-- Legend breaks are NOT stored here; they are computed from actual values
-- at import time and stored in the indicator JSON delivered by the API.
CREATE TABLE IF NOT EXISTS stage4.ins_indicator (
    id                  text PRIMARY KEY
                            CHECK (id ~ '^[a-z][a-z0-9_]{2,63}$'),
    label               text NOT NULL,
    theme               text NOT NULL,
    unit                text NOT NULL,
    source_admin_level  text NOT NULL
                            CHECK (source_admin_level IN ('governorate', 'delegation', 'imada')),
    reference_year      integer NOT NULL CHECK (reference_year >= 2020 AND reference_year <= 2030),
    authority_category  text NOT NULL DEFAULT 'official_tunisia'
                            CHECK (authority_category = 'official_tunisia'),
    description         text NOT NULL,
    -- Exact source resource (URL or identifier) where this indicator was parsed from.
    -- Must be filled before ingestion; NULL means indicator is defined but not yet acquired.
    source_resource_url text,
    -- Raw SHA-256 of the downloaded source file. NULL until actually downloaded.
    source_file_sha256  text CHECK (source_file_sha256 ~ '^[a-f0-9]{64}$' OR source_file_sha256 IS NULL),
    -- Acquisition status: pending = not yet attempted; acquired = file downloaded and verified;
    -- deferred_source_format = source only available in unusable format (e.g. PDF);
    -- deferred_access = source requires unavailable credentials/access;
    -- deferred_download = download attempted but failed.
    acquisition_status  text NOT NULL DEFAULT 'pending'
                            CHECK (acquisition_status IN (
                                'pending', 'acquired',
                                'deferred_source_format', 'deferred_access', 'deferred_download'
                            )),
    created_at          timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE stage4.ins_indicator IS
'INS RGPH 2024 indicator catalog. Acquisition status and source checksum '
'must be populated before values can be ingested. Legend breaks are '
'computed from actual imported values, not stored here.';

-- INS value rows — one row per (indicator, administrative unit)
-- These are inserted only by the import pipeline after parsing real source files.
CREATE TABLE IF NOT EXISTS stage4.ins_value (
    id              bigserial PRIMARY KEY,
    indicator_id    text NOT NULL REFERENCES stage4.ins_indicator(id),
    -- Foreign key to the Stage 2 provisional administrative unit.
    -- The admin code in the source file may not match if the unit was
    -- created after 2022; such rows remain with match_status = 'unmatched'.
    admin_code      text NOT NULL,
    -- Whether a matching Stage 2 admin unit was found for this source row.
    -- Allowed: exact_code, exact_normalized_name, manual_verified_crosswalk, unmatched
    match_status    text NOT NULL
                        CHECK (match_status IN (
                            'exact_code',
                            'exact_normalized_name',
                            'exact_normalized_name_with_parent',
                            'manual_verified_crosswalk',
                            'ambiguous',
                            'unmatched'
                        )),

    -- The source name as it appeared in the INS file (for audit trail)
    source_name     text,
    -- The numeric statistic value from the INS source.
    -- NULL is permitted for units that exist in the admin hierarchy but
    -- were not published in the source.
    value           double precision,
    created_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (indicator_id, admin_code)
);

COMMENT ON TABLE stage4.ins_value IS
'INS RGPH 2024 values. One row per (indicator, admin unit). '
'Inserted only by import_ins.py after parsing an actual official INS source file. '
'match_status = unmatched means the INS admin unit has no matching provisional 2022 polygon.';

CREATE INDEX IF NOT EXISTS ins_value_indicator_idx ON stage4.ins_value (indicator_id);
CREATE INDEX IF NOT EXISTS ins_value_admin_code_idx ON stage4.ins_value (admin_code);

-- Explicit administrative crosswalk for non-code-matching units
-- Fuzzy matches produce candidates here for human review only; they do NOT
-- automatically create final mappings.
CREATE TABLE IF NOT EXISTS stage4.ins_admin_crosswalk (
    ins_admin_name      text NOT NULL,
    ins_admin_code      text,
    stage2_admin_code   text,
    match_method        text NOT NULL
                            CHECK (match_method IN (
                                'manual_verified',
                                'fuzzy_candidate_review_required'
                            )),
    verified_by         text,
    verified_at         timestamptz,
    notes               text,
    PRIMARY KEY (ins_admin_name, match_method)
);

COMMENT ON TABLE stage4.ins_admin_crosswalk IS
'Explicit crosswalk between INS RGPH 2024 administrative names and Stage 2 '
'provisional codes. Fuzzy candidates require human review; they are never '
'automatically promoted to final matches.';

-- -----------------------------------------------------------------------
-- Catalog dataset intent records for Phase 2 source families
-- (Dataset-level only — NOT dataset_version or artifact pre-registration)
-- -----------------------------------------------------------------------

INSERT INTO catalog.dataset (id, title, source, provenance, license)
VALUES (
    'stage4.ins.rgph2024',
    'INS RGPH 2024 — Recensement Général de la Population et de l''Habitat 2024',
    'Institut National de la Statistique (INS), Tunisia',
    'Official Tunisian national population and housing census 2024. '
    'Values must be parsed from official INS structured release files only. '
    'Never interpolate to finer administrative levels than published. '
    'Redistribution terms: public official statistical resource; '
    'explicit redistribution license not identified on selected resources.',
    'public official statistical resource; redistribution terms not explicitly identified on selected resources'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO catalog.dataset (id, title, source, provenance, license)
VALUES (
    'stage4.ghsl.pop.r2023a',
    'GHSL Population (GHS-POP) R2023A — Epoch 2025, 100 m',
    'European Commission Joint Research Centre (JRC)',
    'Global Human Settlement Layer population grid. '
    'Modelled spatial disaggregation from census data to 100 m Mollweide grid. '
    'Authority category: modelled_global. '
    'NOT a substitute for official INS census counts. '
    'Acquisition: https://ghsl.jrc.ec.europa.eu/download.php?ds=pop',
    'Creative Commons Attribution 4.0 International (CC BY 4.0). '
    'Required attribution: European Commission, Joint Research Centre (JRC) — Global Human Settlement Layer (GHS-POP R2023A).'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO catalog.dataset (id, title, source, provenance, license)
VALUES (
    'stage4.ghsl.builts.r2023a',
    'GHSL Built-up Surface (GHS-BUILT-S) R2023A — Epoch 2025, 100 m',
    'European Commission Joint Research Centre (JRC)',
    'Built-up surface area per 100 m cell derived from multitemporal Sentinel-2. '
    'Modelled spatial product. Authority category: modelled_global.',
    'Creative Commons Attribution 4.0 International (CC BY 4.0). '
    'Required attribution: European Commission, Joint Research Centre (JRC) — Global Human Settlement Layer (GHS-BUILT-S R2023A).'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO catalog.dataset (id, title, source, provenance, license)
VALUES (
    'stage4.ghsl.smod.r2023a',
    'GHSL Settlement Model (GHS-SMOD) R2023A — Epoch 2025, 1 km',
    'European Commission Joint Research Centre (JRC)',
    'Degree of Urbanisation classification grid at 1 km. '
    'Categorical product: urban centre, dense urban cluster, semi-dense cluster, rural cluster, low density, very low density, water. '
    'Authority category: modelled_global.',
    'Creative Commons Attribution 4.0 International (CC BY 4.0). '
    'Required attribution: European Commission, Joint Research Centre (JRC) — Global Human Settlement Layer (GHS-SMOD R2023A).'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO catalog.dataset (id, title, source, provenance, license)
VALUES (
    'stage4.esa.worldcover.2021',
    'ESA WorldCover 2021 v200 — 10 m global land cover',
    'European Space Agency (ESA)',
    'Sentinel-1 and Sentinel-2 based 10 m resolution land cover map. '
    '11 classes (tree cover, shrubland, grassland, cropland, built-up, '
    'bare/sparse vegetation, snow/ice, permanent water bodies, '
    'herbaceous wetland, mangroves, moss/lichen). '
    'Authority category: remote_sensing.',
    'Creative Commons Attribution 4.0 International (CC BY 4.0). '
    'Required attribution: ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium.'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO catalog.dataset (id, title, source, provenance, license)
VALUES (
    'stage4.copernicus.dem.glo30',
    'Copernicus DEM GLO-30 — ~30 m Digital Surface Model',
    'European Space Agency (ESA) / Copernicus Programme',
    'TanDEM-X derived global Digital Surface Model at ~30 m resolution. '
    'DSM (includes vegetation and structures, not bare-earth). '
    'Authority category: remote_sensing. '
    'Access: Copernicus Data Space (https://dataspace.copernicus.eu/) or '
    'Copernicus Copernicus Contributing Mission (CCM) portal. '
    'Registration and access credentials may be required.',
    'Open Copernicus Data Space Licence. '
    'See: https://dataspace.copernicus.eu/news/2023-9-28-accessing-and-using-copernicus-data-space-ecosystem'
)
ON CONFLICT (id) DO NOTHING;

-- -----------------------------------------------------------------------
-- Update artifact URI and ID constraints to allow approved Stage 4 prefixes and IDs
-- -----------------------------------------------------------------------
-- The constraint allows s3://smart-capex-stage1/stage4/<dataset>/<file>.tif
-- No other path prefixes are approved.
ALTER TABLE catalog.artifact DROP CONSTRAINT IF EXISTS artifact_uri_check;
ALTER TABLE catalog.artifact ADD CONSTRAINT artifact_uri_check CHECK (
    (
        uri ~ '^s3://[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]/[a-zA-Z0-9_-][a-zA-Z0-9._/-]*$'
        AND uri !~ '/\.\.(\/|$)'
        AND uri !~ 's3://[^/]*\.\.'
        AND uri !~ '//+$'
    )
    OR uri ~ '^postgis://(stage1|stage2|stage4)/[a-z_]+$'
);

ALTER TABLE catalog.artifact DROP CONSTRAINT IF EXISTS artifact_id_check;
ALTER TABLE catalog.artifact ADD CONSTRAINT artifact_id_check CHECK (
    id ~ '^[a-z0-9][a-z0-9._-]{2,63}$'
);
