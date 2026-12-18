-- Geometry tiles expose only rows with a publishable polygon. Search and
-- metadata endpoints retain unavailable administrative identities separately.
CREATE OR REPLACE VIEW stage2.governorates AS
SELECT id, code, name_fr, name_ar, parent_code, geometry_status, geom
FROM stage2.admin_unit
WHERE admin_level = 'governorate' AND geom IS NOT NULL;

CREATE OR REPLACE VIEW stage2.delegations AS
SELECT id, code, name_fr, name_ar, parent_code, geometry_status, geom
FROM stage2.admin_unit
WHERE admin_level = 'delegation' AND geom IS NOT NULL;

CREATE OR REPLACE VIEW stage2.imadas AS
SELECT id, code, name_fr, name_ar, parent_code, geometry_status, geom
FROM stage2.admin_unit
WHERE admin_level = 'imada' AND geom IS NOT NULL;
