-- Values that no imported file gives (tilt, height, power...) are filled with a
-- neutral value and named here, so that the page never shows them as measured.
ALTER TABLE netvision_v3.cell_config
    ADD COLUMN IF NOT EXISTS assumed text[] NOT NULL DEFAULT '{}';
