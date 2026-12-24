-- Run at every start of the API: it only adds what is missing.
CREATE SCHEMA IF NOT EXISTS netvision;

-- A network that was loaded, with its period and the result of the checks.
CREATE TABLE IF NOT EXISTS netvision.dataset (
    dataset_revision text PRIMARY KEY,
    is_synthetic boolean NOT NULL,
    period_start date NOT NULL,
    period_end date NOT NULL,
    manifest jsonb NOT NULL,
    engine_summary jsonb NOT NULL,
    loaded_at timestamptz NOT NULL DEFAULT now()
);

-- The network on the map.
CREATE TABLE IF NOT EXISTS netvision.active_dataset (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    dataset_revision text NOT NULL REFERENCES netvision.dataset ON DELETE CASCADE,
    activated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS netvision.site (
    dataset_revision text NOT NULL REFERENCES netvision.dataset ON DELETE CASCADE,
    site_id text NOT NULL,
    site_name text,
    governorate_name text,
    delegation_name text,
    longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
    latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
    PRIMARY KEY (dataset_revision, site_id)
);

CREATE TABLE IF NOT EXISTS netvision.cell_config (
    dataset_revision text NOT NULL REFERENCES netvision.dataset ON DELETE CASCADE,
    cell_key text NOT NULL,
    site_id text NOT NULL,
    sector integer NOT NULL CHECK (sector > 0),
    technology text NOT NULL CHECK (technology IN ('4G', '5G')),
    band text NOT NULL,
    azimuth_deg double precision NOT NULL CHECK (azimuth_deg >= 0 AND azimuth_deg < 360),
    tilt_deg double precision NOT NULL,
    height_m double precision NOT NULL,
    power_dbm double precision NOT NULL,
    max_power_dbm double precision NOT NULL,
    bandwidth_mhz double precision NOT NULL CHECK (bandwidth_mhz > 0),
    longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
    latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
    -- Columns that no imported file gave: the page never shows them as measured.
    assumed text[] NOT NULL DEFAULT '{}',
    PRIMARY KEY (dataset_revision, cell_key)
);
CREATE INDEX IF NOT EXISTS cell_config_site ON netvision.cell_config (dataset_revision, site_id);

-- One busy hour a day.
CREATE TABLE IF NOT EXISTS netvision.cell_day_kpi (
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
    FOREIGN KEY (dataset_revision, cell_key) REFERENCES netvision.cell_config ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS netvision.cell_congestion (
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
    exclusion text,
    PRIMARY KEY (dataset_revision, cell_key),
    FOREIGN KEY (dataset_revision, cell_key) REFERENCES netvision.cell_config ON DELETE CASCADE
);

-- What the engine advises for each congested cell.
CREATE TABLE IF NOT EXISTS netvision.recommendation (
    dataset_revision text NOT NULL,
    cell_key text NOT NULL,
    rank integer,
    action_id text,
    family text CHECK (family IN ('OPEX', 'CAPEX')),
    label text,
    recovery_rate double precision,
    recovered_users_month double precision,
    recovered_gb_month double precision,
    helper_cells text[] NOT NULL,
    reason text,
    setting jsonb NOT NULL,
    days_before integer,
    days_after integer,
    days_after_range integer[],
    overloads text[] NOT NULL,
    alternatives jsonb NOT NULL,
    exclusion text,
    PRIMARY KEY (dataset_revision, cell_key),
    FOREIGN KEY (dataset_revision, cell_key) REFERENCES netvision.cell_config ON DELETE CASCADE
);
