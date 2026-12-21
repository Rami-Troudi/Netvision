-- NetVision V3 radio core: per-cell configuration snapshot, busy-hour KPIs,
-- congestion classification and rule-based recommendations.
-- Filled by scripts/load_v3_dataset.py from the synthetic generator (public)
-- or from a private Orange adapter on the Orange host. Hidden answer keys of
-- synthetic datasets are never loaded here.
CREATE SCHEMA IF NOT EXISTS netvision_v3;

CREATE TABLE IF NOT EXISTS netvision_v3.dataset (
    dataset_revision text PRIMARY KEY,
    is_synthetic boolean NOT NULL,
    period_start date NOT NULL,
    period_end date NOT NULL,
    manifest jsonb NOT NULL DEFAULT '{}'::jsonb,
    engine_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
    loaded_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS netvision_v3.active_dataset (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    dataset_revision text NOT NULL REFERENCES netvision_v3.dataset(dataset_revision)
        ON DELETE CASCADE,
    activated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS netvision_v3.site (
    dataset_revision text NOT NULL REFERENCES netvision_v3.dataset(dataset_revision)
        ON DELETE CASCADE,
    site_id text NOT NULL,
    site_name text,
    urban_class text,
    governorate_code text,
    governorate_name text,
    delegation_code text,
    delegation_name text,
    geom geometry(Point, 4326) NOT NULL,
    PRIMARY KEY (dataset_revision, site_id)
);
CREATE INDEX IF NOT EXISTS v3_site_governorate_idx
    ON netvision_v3.site (dataset_revision, governorate_code);

CREATE TABLE IF NOT EXISTS netvision_v3.cell_config (
    dataset_revision text NOT NULL REFERENCES netvision_v3.dataset(dataset_revision)
        ON DELETE CASCADE,
    cell_key text NOT NULL,
    site_id text NOT NULL,
    sector integer NOT NULL CHECK (sector > 0),
    technology text NOT NULL CHECK (technology IN ('4G', '5G')),
    band text NOT NULL,
    azimuth_deg double precision NOT NULL CHECK (azimuth_deg >= 0 AND azimuth_deg < 360),
    tilt_deg double precision NOT NULL,
    height_m double precision,
    power_dbm double precision,
    max_power_dbm double precision,
    bandwidth_mhz double precision NOT NULL CHECK (bandwidth_mhz > 0),
    geom geometry(Point, 4326) NOT NULL,
    PRIMARY KEY (dataset_revision, cell_key)
);
CREATE INDEX IF NOT EXISTS v3_cell_config_site_idx
    ON netvision_v3.cell_config (dataset_revision, site_id);
CREATE INDEX IF NOT EXISTS v3_cell_config_geom_gix ON netvision_v3.cell_config USING gist (geom);

CREATE TABLE IF NOT EXISTS netvision_v3.cell_day_kpi (
    dataset_revision text NOT NULL,
    cell_key text NOT NULL,
    day date NOT NULL,
    prb double precision,
    throughput_kbps double precision,
    users double precision,
    traffic_gb double precision,
    cqi double precision,
    ta_p90_m double precision,
    s1_success double precision,
    rrc_success double precision,
    congested boolean NOT NULL,
    PRIMARY KEY (dataset_revision, cell_key, day),
    FOREIGN KEY (dataset_revision, cell_key)
        REFERENCES netvision_v3.cell_config(dataset_revision, cell_key) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS netvision_v3.cell_congestion (
    dataset_revision text NOT NULL,
    cell_key text NOT NULL,
    days_observed integer NOT NULL,
    days_congested integer NOT NULL,
    chronic boolean NOT NULL,
    priority text CHECK (priority IN ('P0', 'P1')),
    mean_prb_congested double precision,
    lost_users_month double precision NOT NULL,
    lost_gb_month double precision NOT NULL,
    median_cqi double precision,
    median_ta_p90_m double precision,
    exclusion text CHECK (exclusion IN ('coverage_limited', 'core_limited')),
    PRIMARY KEY (dataset_revision, cell_key),
    FOREIGN KEY (dataset_revision, cell_key)
        REFERENCES netvision_v3.cell_config(dataset_revision, cell_key) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS v3_cell_congestion_chronic_idx
    ON netvision_v3.cell_congestion (dataset_revision, chronic, priority);

CREATE TABLE IF NOT EXISTS netvision_v3.recommendation (
    dataset_revision text NOT NULL,
    cell_key text NOT NULL,
    rank integer,
    action_id text,
    family text CHECK (family IN ('OPEX', 'CAPEX')),
    label text,
    recovery_rate double precision,
    feasibility double precision,
    recovered_users_month double precision,
    recovered_gb_month double precision,
    helper_cells text[] NOT NULL DEFAULT '{}',
    reason text,
    alternatives jsonb NOT NULL DEFAULT '[]'::jsonb,
    exclusion text,
    -- Load-coupling simulation of the recommended action (default parameters).
    sim_params jsonb,
    sim_target_days_before integer,
    sim_target_days_after integer,
    sim_net_users_month double precision,
    sim_net_gb_month double precision,
    sim_newly_congested text[] NOT NULL DEFAULT '{}',
    sim_converged boolean,
    sim_iterations integer,
    -- Advised action: every applicable action simulated, best one kept
    -- (solves in >= 50 % of ensemble runs without new congestion, OPEX first).
    advised_action_id text,
    advised_label text,
    advised_family text CHECK (advised_family IN ('OPEX', 'CAPEX')),
    advised_days_after integer,
    advised_net_users_month double precision,
    advised_p_solved double precision,
    advised_newly_congested text[] NOT NULL DEFAULT '{}',
    PRIMARY KEY (dataset_revision, cell_key),
    FOREIGN KEY (dataset_revision, cell_key)
        REFERENCES netvision_v3.cell_config(dataset_revision, cell_key) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS v3_recommendation_rank_idx
    ON netvision_v3.recommendation (dataset_revision, rank);

COMMENT ON SCHEMA netvision_v3 IS
  'NetVision V3 radio core. Synthetic datasets are flagged in netvision_v3.dataset.is_synthetic.';
