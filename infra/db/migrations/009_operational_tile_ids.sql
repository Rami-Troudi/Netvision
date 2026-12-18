-- Martin requires an integer feature id for PostgreSQL MVT sources.
-- Keep the authoritative UUID available as site_id for protected inspection.
DROP VIEW IF EXISTS stage4.operational_site_public;
CREATE OR REPLACE VIEW stage4.operational_site_public AS
SELECT hashtextextended(id::text, 0) AS id,
       id::text AS site_id,
       infrastructure_type, technology_code, operational_status_code,
       capacity, utilization_pct, investment_priority, dataset_revision,
       updated_at, geom
FROM stage4.operational_site;
