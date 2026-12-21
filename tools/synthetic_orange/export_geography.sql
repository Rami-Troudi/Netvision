-- Candidate site positions for the synthetic network, with each delegation's
-- census population and area. Points are spread evenly across imadas, which
-- hold similar populations, so dense towns get more candidates per km2 than
-- empty land. Seeded, so the same database always gives the same file.
COPY (
  SELECT d.code AS delegation_code,
         d.parent_code AS governorate_code,
         d.name_fr AS delegation_name,
         g.name_fr AS governorate_name,
         v.value AS population_2024,
         ST_Area(d.geom::geography) / 1e6 AS area_km2,
         ST_X(p.geom) AS lon,
         ST_Y(p.geom) AS lat
  FROM stage2.imadas i
  JOIN stage2.delegations d ON d.code = i.parent_code
  JOIN stage2.governorates g ON g.code = d.parent_code
  LEFT JOIN stage4.ins_value v
    ON v.indicator_id = 'population_total' AND v.admin_code = d.code AND v.value IS NOT NULL
  CROSS JOIN LATERAL ST_Dump(ST_GeneratePoints(i.geom, 80, ('x' || substr(md5(i.code), 1, 7))::bit(28)::int)) p
  WHERE i.geom IS NOT NULL AND NOT ST_IsEmpty(i.geom)
  ORDER BY d.code, i.code
) TO STDOUT WITH CSV HEADER;
