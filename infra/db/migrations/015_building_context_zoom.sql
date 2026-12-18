-- Contextual building footprints are deliberately withheld below z15.
-- The representative LOD audit showed substantially larger/slower z14 tiles,
-- while GHSL remains the appropriate lower-zoom built-environment evidence.
ALTER TABLE stage4.building_publication
    ALTER COLUMN min_zoom SET DEFAULT 15;

UPDATE stage4.building_publication
SET min_zoom = 15,
    limitations = jsonb_build_array(
        'Couverture et précision variables selon les sources contributives et les régions.',
        'Les empreintes individuelles sont indicatives à partir de z15 et ne remplacent pas une source locale vérifiée.',
        'Non utilisable comme preuve cadastrale ou de faisabilité rooftop.'
    )
WHERE dataset_id = 'stage4.buildings.overture';
