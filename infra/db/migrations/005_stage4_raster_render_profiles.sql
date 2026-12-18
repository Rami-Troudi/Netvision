-- Stage 4 Phase 2 raster delivery profiles are authoritative catalog metadata.
-- The source values and artifacts are unchanged; this records only deterministic
-- rendering inputs required by TiTiler and prepared-cache identity.

UPDATE catalog.artifact
SET metadata = metadata || jsonb_build_object(
    'materializer_version', '4',
    'render_profile_version', '1',
    'mask_version', 'none',
    'render_metadata', jsonb_build_object(
        'rescale', jsonb_build_array(0, 10),
        'colormap_name', 'blues',
        'colormap', NULL,
        'resampling', 'bilinear',
        'nodata', 0
    )
)
WHERE id = 'stage4-ghsl-pop-2025-v1';

UPDATE catalog.artifact
SET metadata = metadata || jsonb_build_object(
    'materializer_version', '4',
    'render_profile_version', '1',
    'mask_version', 'none',
    'render_metadata', jsonb_build_object(
        'rescale', jsonb_build_array(0, 1100),
        'colormap_name', 'oranges',
        'colormap', NULL,
        'resampling', 'bilinear',
        'nodata', 0
    )
)
WHERE id = 'stage4-ghsl-builts-2025-v1';

UPDATE catalog.artifact
SET metadata = metadata || jsonb_build_object(
    'materializer_version', '4',
    'render_profile_version', '1',
    'mask_version', 'none',
    'render_metadata', jsonb_build_object(
        'rescale', NULL,
        'colormap_name', NULL,
        'colormap', jsonb_build_object(
            '10', '#0077b6',
            '11', '#344e41',
            '12', '#3a5a40',
            '13', '#588157',
            '21', '#eae2b7',
            '22', '#fcbf49',
            '23', '#f77f00',
            '30', '#d90429'
        ),
        'resampling', 'nearest',
        'nodata', NULL
    )
)
WHERE id = 'stage4-ghsl-smod-2025-v2';

UPDATE catalog.artifact
SET metadata = metadata || jsonb_build_object(
    'materializer_version', '4',
    'render_profile_version', '1',
    'mask_version', 'none',
    'render_metadata', jsonb_build_object(
        'rescale', NULL,
        'colormap_name', NULL,
        'colormap', jsonb_build_object(
            '10', '#006400',
            '20', '#ffbb22',
            '30', '#ffff4c',
            '40', '#f096ff',
            '50', '#fa0000',
            '60', '#b4b4b4',
            '70', '#f0f0f0',
            '80', '#0064c8',
            '90', '#0096a0',
            '95', '#00cf75',
            '100', '#fae6a0'
        ),
        'resampling', 'nearest',
        'nodata', NULL
    )
)
WHERE id = 'stage4-esa-worldcover-2021-v1';
