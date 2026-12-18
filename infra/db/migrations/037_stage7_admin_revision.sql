-- Stage 7 current administrative reconciliation.
-- The current INS RGPH statistical hierarchy and the Ministry/DGAR catalog
-- are both retained as evidence; this table stores the reconciled current
-- publication while stage2.admin_unit_history preserves prior identities.

ALTER TABLE stage2.admin_unit
    ALTER COLUMN geom DROP NOT NULL;

ALTER TABLE stage2.admin_unit
    DROP CONSTRAINT IF EXISTS admin_unit_geometry_status_check;

ALTER TABLE stage2.admin_unit
    ADD CONSTRAINT admin_unit_geometry_status_check CHECK (
        geometry_status IN ('provisional_derived', 'provisional_reconciled', 'unavailable')
    );

ALTER TABLE stage2.admin_unit
    ADD COLUMN IF NOT EXISTS admin_revision text NOT NULL DEFAULT 'stage2-admin-2022-provisional-v1',
    ADD COLUMN IF NOT EXISTS is_current boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS valid_from date,
    ADD COLUMN IF NOT EXISTS valid_to date,
    ADD COLUMN IF NOT EXISTS geometry_provider text,
    ADD COLUMN IF NOT EXISTS geometry_authority text NOT NULL DEFAULT 'provisional_derived';

CREATE INDEX IF NOT EXISTS admin_unit_current_idx
    ON stage2.admin_unit (is_current, admin_revision, admin_level);

CREATE TABLE IF NOT EXISTS stage2.admin_unit_history (
    revision text NOT NULL,
    code text NOT NULL,
    name_fr text NOT NULL,
    name_ar text,
    admin_level text NOT NULL CHECK (admin_level IN ('governorate', 'delegation', 'imada')),
    parent_code text,
    geometry_status text NOT NULL,
    source_name text NOT NULL,
    source_date date NOT NULL,
    provenance jsonb NOT NULL,
    geom geometry(MultiPolygon, 4326),
    valid_from date,
    valid_to date,
    captured_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (revision, code)
);

CREATE INDEX IF NOT EXISTS admin_unit_history_code_idx
    ON stage2.admin_unit_history (code, revision);

COMMENT ON TABLE stage2.admin_unit_history IS
'Versioned administrative identities. Historical 2022 codes remain queryable even when the current RGPH reconciliation changes parents or names.';

ALTER TABLE stage4.ins_value
    ADD COLUMN IF NOT EXISTS admin_revision text NOT NULL DEFAULT 'stage2-admin-2022-provisional-v1';

ALTER TABLE stage4.stage7_metric_public
    ADD COLUMN IF NOT EXISTS admin_revision text NOT NULL DEFAULT 'stage2-admin-2022-provisional-v1';

ALTER TABLE stage4.territorial_summary_metric
    ADD COLUMN IF NOT EXISTS admin_revision text NOT NULL DEFAULT 'stage2-admin-2022-provisional-v1';

UPDATE stage2.admin_unit
SET admin_revision = 'stage2-admin-2022-provisional-v1',
    geometry_provider = COALESCE(geometry_provider, 'supplied_2022_boundary_baseline'),
    geometry_authority = 'provisional_derived',
    is_current = true;

ALTER TABLE stage2.admin_unit
    ALTER COLUMN admin_revision SET DEFAULT 'stage7-admin-rgph2024-reconciled-v1';

ALTER TABLE stage4.ins_value
    ALTER COLUMN admin_revision SET DEFAULT 'stage7-admin-rgph2024-reconciled-v1';

ALTER TABLE stage4.stage7_metric_public
    ALTER COLUMN admin_revision SET DEFAULT 'stage7-admin-rgph2024-reconciled-v1';

ALTER TABLE stage4.territorial_summary_metric
    ALTER COLUMN admin_revision SET DEFAULT 'stage7-admin-rgph2024-reconciled-v1';
