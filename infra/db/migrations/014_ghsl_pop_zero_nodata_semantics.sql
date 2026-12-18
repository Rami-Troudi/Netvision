-- GHS-POP stores valid zero-population cells and uses -200 as source nodata.
-- Render zero transparently through an interval palette without redefining it
-- as nodata. Positive display intervals use the measured positive-cell p99.
UPDATE catalog.artifact
SET metadata = metadata
    || jsonb_build_object(
        'render_profile_version', '3',
        'render_metadata', jsonb_build_object(
            'rescale', NULL,
            'legend_range', jsonb_build_array(0, 60),
            'colormap_name', NULL,
            'colormap', jsonb_build_array(
                jsonb_build_array(jsonb_build_array(0, 0.000000001), jsonb_build_array(0, 0, 0, 0)),
                jsonb_build_array(jsonb_build_array(0.000000001, 0.1), '#440154'),
                jsonb_build_array(jsonb_build_array(0.1, 0.5), '#482878'),
                jsonb_build_array(jsonb_build_array(0.5, 1), '#3e4989'),
                jsonb_build_array(jsonb_build_array(1, 2), '#31688e'),
                jsonb_build_array(jsonb_build_array(2, 5), '#26828e'),
                jsonb_build_array(jsonb_build_array(5, 10), '#1f9e89'),
                jsonb_build_array(jsonb_build_array(10, 20), '#35b779'),
                jsonb_build_array(jsonb_build_array(20, 40), '#6ece58'),
                jsonb_build_array(jsonb_build_array(40, 60), '#b5de2b'),
                jsonb_build_array(jsonb_build_array(60, 1000), '#fde725')
            ),
            'resampling', 'bilinear',
            'nodata', -200
        )
    )
    || jsonb_build_object(
        'statistics', COALESCE(metadata -> 'statistics', '{}'::jsonb)
            || jsonb_build_object(
                'positive_sampled_p95', 6.18,
                'positive_sampled_p99', 59.25,
                'positive_sample_size', 183107,
                'positive_sample_method', 'Deterministic 1000 x 1000 bounded audit; percentiles calculated on positive cells only',
                'recommended_positive_rescale', jsonb_build_array(0, 60)
            )
    )
WHERE id = 'stage4-ghsl-pop-2025-v1';
