-- Keep documented census-exempt territories visible in the administrative
-- geometry layer without adding them to the current RGPH 2024 statistical roster.
CREATE OR REPLACE VIEW stage2.imadas AS
WITH current_imadas AS (
    SELECT id, code, name_fr, name_ar, parent_code, geometry_status, geom
    FROM stage2.admin_unit
    WHERE admin_level = 'imada'
      AND is_current
      AND geom IS NOT NULL
),
special_imadas AS (
    SELECT
        1000000000000::bigint + substring(h.code FROM 3)::bigint AS id,
        h.code,
        h.name_fr,
        h.name_ar,
        h.parent_code,
        h.geometry_status,
        h.geom
    FROM stage2.admin_unit_history AS h
    WHERE h.revision = 'stage2-admin-2022-provisional-v1'
      AND h.admin_level = 'imada'
      AND h.code IN ('TN175163', 'TN535756', 'TN625553')
      AND h.geom IS NOT NULL
      AND NOT ST_IsEmpty(h.geom)
      AND ST_IsValid(h.geom)
      AND EXISTS (
          SELECT 1
          FROM stage2.admin_unit AS parent
          WHERE parent.code = h.parent_code
            AND parent.admin_level = 'delegation'
            AND parent.is_current
      )
      AND NOT EXISTS (
          SELECT 1
          FROM stage2.admin_unit AS current_unit
          WHERE current_unit.code = h.code
            AND current_unit.admin_level = 'imada'
            AND current_unit.is_current
      )
)
SELECT id, code, name_fr, name_ar, parent_code, geometry_status, geom
FROM current_imadas
UNION ALL
SELECT id, code, name_fr, name_ar, parent_code, geometry_status, geom
FROM special_imadas;

COMMENT ON VIEW stage2.imadas IS
'Publish current RGPH geometry plus three documented 2022 census-exempt special-territory polygons for map rendering only; no INS metrics are inferred for those historical units.';
