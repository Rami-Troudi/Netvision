-- Store the OSM country relation as a provenance-bearing clip mask. It can
-- include offshore water, so it must never be used to paint the land mask.
CREATE TABLE stage2.admin_national_boundary (
    country_code text PRIMARY KEY CHECK (country_code = 'TN'),
    source_relation_id bigint NOT NULL CHECK (source_relation_id > 0),
    source_snapshot_date date,
    source_provider text NOT NULL,
    source_url text NOT NULL,
    source_checksum_sha256 text NOT NULL
        CHECK (source_checksum_sha256 ~ '^[a-f0-9]{64}$'),
    provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
    geom geometry(MultiPolygon, 4326) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (NOT ST_IsEmpty(geom) AND ST_IsValid(geom))
);

CREATE INDEX admin_national_boundary_geom_idx
    ON stage2.admin_national_boundary USING GIST (geom);

COMMENT ON TABLE stage2.admin_national_boundary IS
'Community-mapped OSM country relation used only to clip administrative polygons; not an official delimitation and not a land-mask fill source.';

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
        COALESCE(boundary_clip.geom, h.geom)::geometry(MultiPolygon, 4326) AS geom
    FROM stage2.admin_unit_history AS h
    LEFT JOIN LATERAL (
        SELECT ST_Multi(ST_CollectionExtract(
            ST_MakeValid(ST_Intersection(h.geom, boundary.geom)), 3
        )) AS geom
        FROM stage2.admin_national_boundary AS boundary
        WHERE boundary.country_code = 'TN'
    ) AS boundary_clip ON TRUE
    WHERE h.revision = 'stage2-admin-2022-provisional-v1'
      AND h.admin_level = 'imada'
      AND h.code IN ('TN175163', 'TN535756', 'TN625553')
      AND h.geom IS NOT NULL
      AND NOT ST_IsEmpty(h.geom)
      AND ST_IsValid(h.geom)
      AND (boundary_clip.geom IS NULL OR (
          NOT ST_IsEmpty(boundary_clip.geom)
          AND ST_IsValid(boundary_clip.geom)
      ))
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
'Current RGPH geometry plus three documented census-exempt, map-only historical territories; both use the OSM national relation only as a clip, never as a land-fill mask.';
