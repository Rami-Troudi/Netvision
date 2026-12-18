-- Stage 6.2: the default operational site view is one coherent global month.
-- A site-specific latest-state view is intentionally not exposed here.
CREATE OR REPLACE VIEW orange.site_current AS
SELECT s.*
FROM orange.site_snapshot s
WHERE s.snapshot_month = (
    SELECT MAX(latest.snapshot_month)
    FROM orange.site_snapshot latest
    WHERE latest.revision = s.revision
);

CREATE OR REPLACE VIEW orange.site_current_map AS
SELECT s.site_code, s.status, s.governorate, s.delegation, s.sector,
       s.snapshot_month, s.technology, s.quality, s.revision AS dataset_revision,
       ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326)::geometry(Point, 4326) AS geom
FROM orange.site_current s
JOIN orange_meta.active_publication a ON a.revision = s.revision
WHERE s.latitude BETWEEN 30.0 AND 38.0 AND s.longitude BETWEEN 7.0 AND 12.0;

COMMENT ON VIEW orange.site_current IS
  'Confidential physical-site snapshot at the global maximum month per revision.';
