-- Draw provisional governorate boundaries internally; leave the national edge to the basemap.
CREATE OR REPLACE VIEW stage2.governorate_internal_boundaries AS
WITH governorates AS (
    SELECT code, ST_MakeValid(geom) AS geom
    FROM stage2.governorates
    WHERE code IS NOT NULL
      AND geom IS NOT NULL
), shared_boundaries AS (
    SELECT
        ROW_NUMBER() OVER (ORDER BY left_unit.code, right_unit.code)::bigint AS id,
        left_unit.code AS code,
        right_unit.code AS neighbor_code,
        ST_Multi(
            ST_CollectionExtract(
                ST_Intersection(
                    ST_Boundary(left_unit.geom),
                    ST_Boundary(right_unit.geom)
                ),
                2
            )
        ) AS geom
    FROM governorates AS left_unit
    JOIN governorates AS right_unit
      ON left_unit.code < right_unit.code
     AND ST_Intersects(left_unit.geom, right_unit.geom)
)
SELECT id, code, neighbor_code, geom
FROM shared_boundaries
WHERE NOT ST_IsEmpty(geom)
  AND ST_Length(geom) > 0;
