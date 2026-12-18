-- Stage 7 final cartographic remediation: persist the governed scientific
-- palette for each terrain representation. Catalog metadata is authoritative
-- at runtime, so these values must agree with the API fallback definitions.
UPDATE catalog.artifact
SET metadata = jsonb_set(
    jsonb_set(metadata, '{render_metadata,colormap_name}', '"ylorrd"'::jsonb, true),
    '{render_metadata,resampling}', '"bilinear"'::jsonb, true
)
WHERE id = 'stage4-copdem-slope-v1';

UPDATE catalog.artifact
SET metadata = jsonb_set(
    jsonb_set(metadata, '{render_metadata,colormap_name}', '"oranges"'::jsonb, true),
    '{render_metadata,resampling}', '"bilinear"'::jsonb, true
)
WHERE id = 'stage4-copdem-local-relief-v1';

UPDATE catalog.artifact
SET metadata = jsonb_set(
    jsonb_set(metadata, '{render_metadata,colormap_name}', '"magma"'::jsonb, true),
    '{render_metadata,resampling}', '"bilinear"'::jsonb, true
)
WHERE id = 'stage4-copdem-riley-tri-v1';

UPDATE catalog.artifact
SET metadata = jsonb_set(
    jsonb_set(metadata, '{render_metadata,colormap_name}', '"purples"'::jsonb, true),
    '{render_metadata,resampling}', '"bilinear"'::jsonb, true
)
WHERE id = 'stage4-copdem-ruggedness-stddev-v1';
