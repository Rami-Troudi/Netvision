-- Display GHS-POP with its measured distribution instead of a fixed UI domain.
-- The guard leaves the existing profile untouched if provenance is incomplete.
UPDATE catalog.artifact
SET metadata = jsonb_set(
    jsonb_set(
        metadata,
        '{render_metadata,rescale}',
        metadata #> '{statistics,recommended_rescale}',
        true
    ),
    '{render_metadata,colormap_name}',
    '"viridis"'::jsonb,
    true
) || jsonb_build_object('render_profile_version', '2')
WHERE id = 'stage4-ghsl-pop-2025-v1'
  AND jsonb_typeof(metadata #> '{statistics,recommended_rescale}') = 'array'
  AND jsonb_array_length(metadata #> '{statistics,recommended_rescale}') = 2;
