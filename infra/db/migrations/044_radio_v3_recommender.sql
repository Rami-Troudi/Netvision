-- V3 Radio: per-cell sector configuration, backend congestion assessment,
-- neighbour candidates and OPEX/CAPEX recommendations. Confidential: these
-- tables live in the orange schema and are removed with their revision.

CREATE TABLE IF NOT EXISTS orange.cell_config (
    revision text NOT NULL,
    cell_key text NOT NULL,
    band text,
    layer text,
    duplex text CHECK (duplex IS NULL OR duplex IN ('FDD', 'TDD')),
    sector integer,
    azimuth_deg double precision CHECK (azimuth_deg IS NULL OR (azimuth_deg >= 0 AND azimuth_deg < 360)),
    bandwidth_mhz double precision,
    tilt_mech_deg double precision,
    tilt_elec_deg double precision,
    height_m double precision,
    max_power_dbm double precision,
    rs_power_dbm double precision,
    config_source text NOT NULL,
    PRIMARY KEY (revision, cell_key),
    FOREIGN KEY (revision, cell_key) REFERENCES orange.cell(revision, cell_key) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS orange.radio_cell_assessment (
    revision text NOT NULL,
    cell_key text NOT NULL,
    technology text NOT NULL CHECK (technology IN ('4G', '5G')),
    window_start date NOT NULL,
    window_end date NOT NULL,
    days_observed integer NOT NULL CHECK (days_observed >= 0),
    congested_days integer NOT NULL CHECK (congested_days >= 0),
    chronic boolean NOT NULL,
    priority text CHECK (priority IS NULL OR priority IN ('P0', 'P1', 'P2')),
    prb_p95 double precision,
    headroom_pct double precision,
    congested_prb double precision,
    congested_throughput_mbps double precision,
    congested_users double precision,
    ue_affected double precision,
    gb_lost_month double precision,
    ta_median_m double precision,
    cqi_median double precision,
    overshoot boolean NOT NULL DEFAULT false,
    coverage_limited boolean NOT NULL DEFAULT false,
    core_limited boolean NOT NULL DEFAULT false,
    PRIMARY KEY (revision, cell_key),
    FOREIGN KEY (revision, cell_key) REFERENCES orange.cell(revision, cell_key) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS orange.radio_neighbour (
    revision text NOT NULL,
    cell_key text NOT NULL,
    neighbour_cell_key text NOT NULL,
    relation text NOT NULL CHECK (relation IN ('sister_band', 'same_site_sector', 'first_tier', 'facing')),
    distance_m double precision NOT NULL,
    neighbour_prb_p95 double precision,
    has_headroom boolean NOT NULL,
    PRIMARY KEY (revision, cell_key, neighbour_cell_key, relation),
    FOREIGN KEY (revision, cell_key) REFERENCES orange.cell(revision, cell_key) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS orange.radio_recommendation (
    revision text NOT NULL,
    cell_key text NOT NULL,
    action text NOT NULL CHECK (action IN ('downtilt', 'power_reduction', 'facing_uptilt', 'inter_band_lb',
        'neighbour_offload', 'add_band', 'add_sector', 'new_site')),
    kind text NOT NULL CHECK (kind IN ('OPEX', 'CAPEX')),
    horizon text NOT NULL CHECK (horizon IN ('short', 'medium', 'long')),
    is_primary boolean NOT NULL,
    recovery_rate double precision NOT NULL,
    ue_recovered double precision,
    gb_recovered_month double precision,
    after_prb double precision,
    clears_congestion boolean NOT NULL,
    national_rank integer,
    rationale jsonb NOT NULL DEFAULT '{}'::jsonb,
    PRIMARY KEY (revision, cell_key, action),
    FOREIGN KEY (revision, cell_key) REFERENCES orange.cell(revision, cell_key) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS orange_radio_assessment_chronic_idx
  ON orange.radio_cell_assessment(revision, chronic, priority);
CREATE INDEX IF NOT EXISTS orange_radio_recommendation_rank_idx
  ON orange.radio_recommendation(revision, is_primary, national_rank);

COMMENT ON TABLE orange.cell_config IS
  'Per-cell band, sector, azimuth and OMC settings (tilt, height, power). Synthetic revisions carry engineering defaults.';
COMMENT ON TABLE orange.radio_cell_assessment IS
  'Busy-hour congestion over the last 28 days per cell: D1 days, chronic flag (5 of 28), P0/P1 priority, UE/GB at stake, exclusion flags.';
COMMENT ON TABLE orange.radio_neighbour IS
  'Geometric neighbour candidates: sister bands, same-site sectors, first-tier sectors facing the cell, and the facing sector for uptilt.';
COMMENT ON TABLE orange.radio_recommendation IS
  'Eligible cahier actions per chronic cell with expected recovery; the primary action is the shortest-horizon one that clears congestion.';
