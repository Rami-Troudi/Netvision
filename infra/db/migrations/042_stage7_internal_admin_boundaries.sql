-- Publish only edges shared by administrative units. The basemap remains the
-- authoritative renderer for Tunisia's national boundary.
CREATE MATERIALIZED VIEW stage2.administrative_internal_boundaries AS
WITH units AS (
    SELECT 'delegation'::text AS admin_level, ST_MakeValid(geom) AS geom
    FROM stage2.delegations
    WHERE geom IS NOT NULL
      AND NOT ST_IsEmpty(geom)
    UNION ALL
    SELECT 'imada'::text AS admin_level, ST_MakeValid(geom) AS geom
    FROM stage2.imadas
    WHERE geom IS NOT NULL
      AND NOT ST_IsEmpty(geom)
), dissolved AS (
    SELECT
        admin_level,
        ST_UnaryUnion(ST_Collect(ST_Boundary(geom))) AS all_edges,
        ST_Boundary(ST_UnaryUnion(ST_Collect(geom))) AS outside_edges
    FROM units
    GROUP BY admin_level
), shared_edges AS (
    SELECT
        admin_level,
        ST_Multi(
            ST_CollectionExtract(ST_Difference(all_edges, outside_edges), 2)
        ) AS geom
    FROM dissolved
)
SELECT
    CASE admin_level WHEN 'delegation' THEN 1 ELSE 2 END::bigint AS id,
    admin_level,
    geom
FROM shared_edges
WHERE NOT ST_IsEmpty(geom)
  AND ST_Length(geom) > 0;

CREATE UNIQUE INDEX administrative_internal_boundaries_id_idx
    ON stage2.administrative_internal_boundaries (id);
CREATE INDEX administrative_internal_boundaries_geom_idx
    ON stage2.administrative_internal_boundaries USING GIST (geom);

COMMENT ON MATERIALIZED VIEW stage2.administrative_internal_boundaries IS
'Shared delegation and imada edges only; national outlines are intentionally omitted in favor of the basemap.';
