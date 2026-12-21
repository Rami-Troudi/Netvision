import type { OverlayDefinition, OverlayGroup } from "../types/overlay";

export const TITILER_COLORMAP_GRADIENTS: Record<string, string[]> = {
  viridis: ["#440154", "#414487", "#2a788e", "#22a884", "#7ad151", "#fde725"],
  blues: ["#f7fbff", "#deebf7", "#c6dbef", "#9ecae1", "#6baed6", "#4292c6", "#2171b5", "#08519c", "#08306b"],
  oranges: ["#fff5eb", "#fee6ce", "#fdd0a2", "#fdae6b", "#fd8d3c", "#f16913", "#d94801", "#a63603", "#7f2704"],
  gray: ["#000000", "#ffffff"],
  greys: ["#000000", "#ffffff"],
  terrain: ["#333399", "#0066cc", "#0099ff", "#00ffff", "#33cc33", "#ffff00", "#cc6600", "#ffffff"],
};

export const OVERLAY_GROUPS: { id: OverlayGroup; title: string; description: string }[] = [

  {
    id: "demographics",
    title: "Population et société",
    description: "Statistiques officielles du RGPH 2024 et grilles de population à haute résolution",
  },
  {
    id: "settlement",
    title: "Habitat et urbanisation",
    description: "Surface bâtie et degré d’urbanisation (JRC GHSL)",
  },
  {
    id: "environment",
    title: "Environnement physique",
    description: "Occupation du sol et modèles topographiques",
  },
  {
    id: "administration",
    title: "Limites administratives",
    description: "Découpage administratif national hiérarchisé",
  },
  {
    id: "thematic_rasters",
    title: "Rasters techniques",
    description: "Validation raster surfaces delivered via Cloud-Optimized GeoTIFF and TiTiler",
  },
  {
    id: "thematic_vectors",
    title: "Zones vectorielles techniques",
    description: "Polygon vector fixtures for boundary and area rendering validation",
  },
  {
    id: "technical_points",
    title: "Points techniques",
    description: "High-volume WebGL point nodes rendered with deck.gl ScatterplotLayer",
  },
  {
    id: "infrastructure",
    title: "Sites et infrastructures",
    description: "Inventaire opérationnel tuilé et rendu par le GPU",
  },
];

/**
 * Synthetic validation fixtures are development/diagnostic aids. Outside the
 * diagnostics view they must be neither listed nor restorable from stored
 * preferences or saved views, so they can never appear as evidence.
 */
export function isOverlayAvailable(overlay: Pick<OverlayDefinition, "provenance">, diagnosticsEnabled: boolean): boolean {
  return diagnosticsEnabled || overlay.provenance.status !== "synthetic";
}

export const STAGE4_OVERLAYS: readonly OverlayDefinition[] = [
  {
    id: "overture-buildings",
    name: "Empreintes bâties indicatives — Overture",
    group: "infrastructure",
    renderer: "maplibre-vector",
    geometryKind: "polygon",
    minZoom: 15,
    maxZoom: 22,
    orderGroup: "vector-polygon",
    defaultVisible: false,
    defaultOpacity: 0.72,
    inspectable: true,
    bindings: [
      { layerId: "overture-buildings-fill", opacityProperty: "fill-opacity", baseOpacity: 0.22 },
      { layerId: "overture-buildings-line", opacityProperty: "line-opacity", baseOpacity: 0.85 },
    ],
    provenance: {
      source: "Overture Maps Foundation — Overture Buildings",
      authority: "modelled_global",
      versionDate: "2026-08-19.0",
      status: "modelled_global",
      notes: "Source globale modélisée. Couverture et précision variables; non utilisable comme preuve cadastrale ou de faisabilité rooftop.",
    },
    legend: {
      title: "Empreintes bâties",
      kind: "categorical",
      items: [{ label: "Empreinte observée", color: "#f97316", shape: "square" }],
    },
  },
  {
    id: "roads",
    name: "Réseau routier national",
    group: "infrastructure",
    renderer: "maplibre-vector",
    geometryKind: "line",
    minZoom: 4,
    maxZoom: 22,
    orderGroup: "vector-polygon",
    defaultVisible: false,
    defaultOpacity: 0.86,
    inspectable: true,
    bindings: [
      { layerId: "roads-major-casing", opacityProperty: "line-opacity", baseOpacity: 0.78 },
      { layerId: "roads-major-line", opacityProperty: "line-opacity", baseOpacity: 0.9 },
      { layerId: "roads-regional-casing", opacityProperty: "line-opacity", baseOpacity: 0.78 },
      { layerId: "roads-regional-line", opacityProperty: "line-opacity", baseOpacity: 0.9 },
      { layerId: "roads-casing", opacityProperty: "line-opacity", baseOpacity: 0.78 },
      { layerId: "roads-line", opacityProperty: "line-opacity", baseOpacity: 0.9 },
    ],
    provenance: {
      source: "OpenStreetMap Contributors — Géométrie routière nationale (Geofabrik)",
      authority: "open_aggregated",
      versionDate: "2026-08-31",
      status: "modelled_global",
      notes: "Réseau routier contextuel sous licence ODbL 1.0 (© OpenStreetMap contributors). Ne constitue pas une preuve d’accès légal, de servitudes, de portance, ni de faisabilité de raccordement ou déploiement.",
      acquisitionStatus: "acquired",
    },
    legend: {
      title: "Réseau routier contextuel",
      kind: "categorical",
      items: [
        { label: "Autoroute", color: "#e88d2b", shape: "line" },
        { label: "Voie express / Tronc", color: "#f59e0b", shape: "line" },
        { label: "Route principale", color: "#fbbf24", shape: "line" },
        { label: "Route secondaire", color: "#94a3b8", shape: "line" },
        { label: "Route locale / Tertiaire", color: "#cbd5e1", shape: "line" },
      ],
    },
  },
  {
    id: "operational-sites",
    name: "Sites et infrastructures opérationnels",
    group: "infrastructure",
    renderer: "deck-mvt",
    geometryKind: "point",
    minZoom: 4,
    maxZoom: 22,
    orderGroup: "deck-point",
    defaultVisible: false,
    defaultOpacity: 0.95,
    inspectable: true,
    provenance: {
      source: "Source opérationnelle autorisée requise",
      authority: "authoritative",
      versionDate: "non publiée",
      status: "authoritative",
      notes: "Le contrat PostGIS/MVT est prêt; aucune donnée Orange n’est incluse dans le dépôt.",
    },
    legend: {
      title: "Sites opérationnels",
      kind: "categorical",
      items: [
        { label: "Opérationnel", color: "#16a34a", shape: "circle" },
        { label: "Planifié", color: "#ff7900", shape: "circle" },
        { label: "Dégradé", color: "#dc2626", shape: "circle" },
      ],
    },
  },
  // ─── Phase 2 National Evidence Overlays ───────────────────────────────────

  // 1. INS RGPH 2024 Official Census Evidence
  {
    id: "ins-rgph2024",
    name: "Indicateurs INS — RGPH 2024",
    group: "demographics",
    renderer: "maplibre-vector",
    geometryKind: "polygon",
    minZoom: 0,
    maxZoom: 24,
    orderGroup: "admin",
    defaultVisible: false,
    defaultOpacity: 0.8,
    inspectable: true,
    bindings: [
      { layerId: "ins-governorate-fill", opacityProperty: "fill-opacity", baseOpacity: 0.8 },
      { layerId: "ins-delegation-fill", opacityProperty: "fill-opacity", baseOpacity: 0.8 },
      { layerId: "ins-imada-fill", opacityProperty: "fill-opacity", baseOpacity: 0.8 },
    ],

    provenance: {
      source: "Institut National de la Statistique (INS) — RGPH 2024",
      authority: "official_tunisia",
      versionDate: "2024",
      status: "official_tunisia",
      notes: "Statistiques officielles représentées en carte choroplèthe. La granularité d’origine est strictement conservée.",
    },
    legend: {
      title: "Indicateur INS RGPH 2024",
      kind: "continuous",
      unit: "count",
      gradient: ["#eff6ff", "#bfdbfe", "#60a5fa", "#2563eb", "#1e3a8a"],
    },
  },

  // 2. GHSL Population Grid (GHS-POP R2023A Epoch 2025 ~100m)
  {
    id: "ghsl-pop-2025",
    name: "Répartition de la population ~100 m (GHS-POP)",
    group: "demographics",
    renderer: "maplibre-raster",
    geometryKind: "raster",
    minZoom: 0,
    maxZoom: 14,
    orderGroup: "raster-thematic",
    defaultVisible: false,
    defaultOpacity: 0.7,
    inspectable: true,
    rasterRender: {
      legend_range: [0, 60],
      colormap: [
        [[0, 0.000000001], [0, 0, 0, 0]],
        [[0.000000001, 0.1], "#440154"],
        [[0.1, 0.5], "#482878"],
        [[0.5, 1], "#3e4989"],
        [[1, 2], "#31688e"],
        [[2, 5], "#26828e"],
        [[5, 10], "#1f9e89"],
        [[10, 20], "#35b779"],
        [[20, 40], "#6ece58"],
        [[40, 60], "#b5de2b"],
        [[60, 1000], "#fde725"],
      ],
      nodata: -200,
      resampling: "bilinear",
    },
    provenance: {
      source: "European Commission Joint Research Centre (JRC) — GHS-POP R2023A",
      authority: "modelled_global",
      versionDate: "2023 / Epoch 2025",
      status: "modelled_global",
      notes: "Modelled spatial population distribution count per ~100m cell. European Commission reuse conditions — reuse authorised with proper acknowledgment of the source.",
    },
    legend: {
      title: "Répartition de la population (GHS-POP)",
      kind: "continuous",
      min: 0,
      max: 60,
      unit: "habitants/cellule",
      gradient: ["#440154", "#2a788e", "#22a884", "#7ad151", "#fde725"],
    },
  },

  // 3. GHSL Built-up Surface (GHS-BUILT-S R2023A Epoch 2025 ~100m)
  {
    id: "ghsl-pop-dots-2025",
    name: "Population par points (GHS-POP)",
    group: "demographics",
    renderer: "deck-mvt",
    geometryKind: "point",
    minZoom: 6,
    maxZoom: 22,
    orderGroup: "deck-point",
    defaultVisible: false,
    defaultOpacity: 0.82,
    inspectable: true,
    provenance: {
      source: "European Commission JRC — GHS-POP R2023A, époque 2025",
      authority: "modelled_global",
      versionDate: "2023 / époque 2025",
      status: "modelled_global",
      notes: "Symboles statistiques déterministes; les positions ne représentent ni personnes ni ménages réels.",
    },
    legend: {
      title: "Population par points",
      kind: "point",
      items: [{ label: "1 point = unité réglable (100–10 000 habitants)", color: "#c2410c", shape: "circle" }],
    },
  },

  // 3. GHSL Built-up Surface (GHS-BUILT-S R2023A Epoch 2025 ~100m)
  {
    id: "ghsl-builts-2025",
    name: "Surface bâtie ~100 m (GHS-BUILT-S)",
    group: "settlement",
    renderer: "maplibre-raster",
    geometryKind: "raster",
    minZoom: 5,
    maxZoom: 16,
    orderGroup: "raster-thematic",
    defaultVisible: false,
    defaultOpacity: 0.75,
    inspectable: true,
    rasterRender: {
      rescale: [0, 1100],
      colormap_name: "oranges",
      resampling: "bilinear",
    },
    provenance: {
      source: "European Commission Joint Research Centre (JRC) — GHS-BUILT-S R2023A",
      authority: "modelled_global",
      versionDate: "2023 / Epoch 2025",
      status: "modelled_global",
      notes: "Built-up surface area (m² per 100m grid cell) derived from multitemporal Sentinel-2 observations. European Commission reuse conditions — reuse authorised with proper acknowledgment of the source.",
    },
    legend: {
      title: "Surface bâtie (GHS-BUILT-S)",
      kind: "continuous",
      unit: "m²/cell",
      gradient: ["#fff5eb", "#7f2704"],
    },
  },


  // 4. GHSL Settlement Model (GHS-SMOD R2023A Epoch 2025 1km)
  {
    id: "ghsl-smod-2025",
    name: "Degré d’urbanisation 1 km (GHS-SMOD)",
    group: "settlement",
    renderer: "maplibre-raster",
    geometryKind: "raster",
    minZoom: 0,
    maxZoom: 12,
    orderGroup: "raster-thematic",
    defaultVisible: false,
    defaultOpacity: 0.75,
    inspectable: true,
    rasterRender: {
      resampling: "nearest",
      colormap: {
        "30": "#d90429",
        "23": "#f77f00",
        "22": "#fcbf49",
        "21": "#eae2b7",
        "13": "#588157",
        "12": "#3a5a40",
        "11": "#344e41",
        "10": "#0077b6",
      },
    },
    provenance: {
      source: "European Commission Joint Research Centre (JRC) — GHS-SMOD R2023A",
      authority: "modelled_global",
      versionDate: "2023 / Epoch 2025",
      status: "modelled_global",
      notes: "Degree of Urbanisation L2 settlement classification at 1 km resolution. Categorical product with nearest-neighbor resampling. European Commission reuse conditions — reuse authorised with proper acknowledgment of the source.",
    },

    legend: {
      title: "Degré d’urbanisation (SMOD)",
      kind: "categorical",
      items: [
        { label: "Centre urbain", color: "#d90429", shape: "square" },
        { label: "Cluster urbain dense", color: "#f77f00", shape: "square" },
        { label: "Cluster urbain semi-dense", color: "#fcbf49", shape: "square" },
        { label: "Périurbain", color: "#eae2b7", shape: "square" },
        { label: "Cluster rural", color: "#588157", shape: "square" },
        { label: "Rural à faible densité", color: "#3a5a40", shape: "square" },
        { label: "Rural à très faible densité", color: "#344e41", shape: "square" },
        { label: "Eau", color: "#0077b6", shape: "square" },
      ],
    },
  },

  // 5. ESA WorldCover 2021 v200 (10m Land Cover)
  {
    id: "esa-worldcover-2021",
    name: "Occupation du sol 10 m (ESA WorldCover)",
    group: "environment",
    renderer: "maplibre-raster",
    geometryKind: "raster",
    minZoom: 6,
    maxZoom: 18,
    orderGroup: "raster-thematic",
    defaultVisible: false,
    defaultOpacity: 0.8,
    inspectable: true,
    rasterRender: {
      resampling: "nearest",
      colormap: {
        "10": "#006400",
        "20": "#ffbb22",
        "30": "#ffff4c",
        "40": "#f096ff",
        "50": "#fa0000",
        "60": "#b4b4b4",
        "70": "#f0f0f0",
        "80": "#0064c8",
        "90": "#0096a0",
        "95": "#00cf75",
        "100": "#fae6a0",
      },
    },
    provenance: {
      source: "European Space Agency (ESA) — WorldCover 2021 v200",
      authority: "remote_sensing",
      versionDate: "2021",
      status: "remote_sensing",
      notes: "Global 10m land cover map with 11 discrete semantic classes based on Sentinel-1 and Sentinel-2. Nearest-neighbor resampling. CC BY 4.0 license.",
    },
    legend: {
      title: "Occupation du sol (ESA WorldCover 10 m)",
      kind: "categorical",
      items: [
        { label: "Couvert arboré", color: "#006400", shape: "square" },
        { label: "Arbustes", color: "#ffbb22", shape: "square" },
        { label: "Prairies", color: "#ffff4c", shape: "square" },
        { label: "Cultures", color: "#f096ff", shape: "square" },
        { label: "Zone bâtie", color: "#fa0000", shape: "square" },
        { label: "Sol nu / végétation clairsemée", color: "#b4b4b4", shape: "square" },
        { label: "Neige et glace", color: "#f0f0f0", shape: "square" },
        { label: "Eau permanente", color: "#0064c8", shape: "square" },
        { label: "Zone humide herbacée", color: "#0096a0", shape: "square" },
        { label: "Mangroves", color: "#00cf75", shape: "square" },
        { label: "Mousses et lichens", color: "#fae6a0", shape: "square" },
      ],
    },
  },

  // 6. Copernicus DEM GLO-30 (~30m DSM Elevation)
  {
    id: "copernicus-elevation",
    name: "Élévation ~30 m (Copernicus DEM)",
    group: "environment",
    renderer: "maplibre-raster",
    geometryKind: "raster",
    minZoom: 5,
    maxZoom: 16,
    orderGroup: "raster-thematic",
    defaultVisible: false,
    defaultOpacity: 0.65,
    inspectable: true,
    rasterRender: {
      rescale: [0, 1544],
      colormap_name: "terrain",
      resampling: "bilinear",
    },
    provenance: {
      source: "European Space Agency / Copernicus Programme — GLO-30 DSM",
      authority: "remote_sensing",
      versionDate: "2022",
      status: "remote_sensing",
      acquisitionStatus: "acquired",
      notes: "Digital Surface Model at ~30m resolution, from the Copernicus open data bucket on AWS. © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018, provided under COPERNICUS by the European Union and ESA; all rights reserved.",
    },
    legend: {
      title: "Élévation (Copernicus DEM)",
      kind: "continuous",
      min: 0,
      max: 1544,
      unit: "m",
      gradient: ["#2d6a4f", "#74c69d", "#d8f3dc", "#e9c46a", "#e76f51", "#ffffff"],
    },
  },

  // 7. Topographic Hillshade (Derived from GLO-30)
  {
    id: "copernicus-hillshade",
    name: "Ombrage du relief (Copernicus)",
    group: "environment",
    renderer: "maplibre-raster",
    geometryKind: "raster",
    minZoom: 5,
    maxZoom: 16,
    orderGroup: "raster-thematic",
    defaultVisible: false,
    defaultOpacity: 0.5,
    inspectable: false,
    rasterRender: {
      rescale: [0, 255],
      colormap_name: "gray",
      resampling: "bilinear",
    },

    provenance: {
      source: "Smart CapEx / Derived from Copernicus DEM GLO-30",
      authority: "remote_sensing",
      versionDate: "2022",
      status: "remote_sensing",
      acquisitionStatus: "acquired",
      notes: "Relief shading derived from the published Copernicus DEM GLO-30 artifact.",
    },
    legend: {
      title: "Relief Illumination",
      kind: "continuous",
      min: 0,
      max: 255,
      unit: "intensity",
      gradient: ["#000000", "#808080", "#ffffff"],
    },
  },

  // ─── Administrative Boundary Overlays ─────────────────────────────────────

  {
    id: "admin-governorates",
    name: "Gouvernorats",
    group: "administration",
    renderer: "maplibre-vector",
    geometryKind: "polygon",
    minZoom: 0,
    maxZoom: 24,
    orderGroup: "admin",
    defaultVisible: true,
    defaultOpacity: 1.0,
    inspectable: true,
    bindings: [
      { layerId: "governorate-fill", opacityProperty: "fill-opacity", baseOpacity: 0.06 },
      { layerId: "governorate-line", opacityProperty: "line-opacity", baseOpacity: 0.95 },
    ],
    provenance: {
      source: "Découpage administratif — INS RGPH 2024",
      authority: "provisional_derived",
      versionDate: "2024",
      status: "provisional_derived",
      notes: "24 governorates. Provisional derived geometry for prototype testing only. Not official INS RGPH 2024 or JORT geometry.",
    },
    legend: {
      title: "Gouvernorats",
      kind: "categorical",
      items: [
        { label: "Limite de gouvernorat · trait épais", color: "#8f3b1f", shape: "line" },
      ],
    },
  },
  {
    id: "admin-delegations",
    name: "Délégations",
    group: "administration",
    renderer: "maplibre-vector",
    geometryKind: "polygon",
    minZoom: 5,
    maxZoom: 24,
    orderGroup: "admin",
    defaultVisible: false,
    defaultOpacity: 1.0,
    inspectable: true,
    bindings: [
      { layerId: "delegation-fill", opacityProperty: "fill-opacity", baseOpacity: 0.05 },
      { layerId: "delegation-line", opacityProperty: "line-opacity", baseOpacity: 0.9 },
    ],
    provenance: {
      source: "Découpage administratif — INS RGPH 2024",
      authority: "provisional_derived",
      versionDate: "2024",
      status: "provisional_derived",
      notes: "264 delegations. Provisional derived geometry for prototype testing only. Not official INS RGPH 2024 or JORT geometry.",
    },
    legend: {
      title: "Délégations",
      kind: "categorical",
      items: [
        { label: "Limite de délégation · trait fin", color: "#a44a4a", shape: "line" },
      ],
    },
  },
  {
    id: "admin-imadas",
    name: "Secteurs (Imadas / عمادات)",
    group: "administration",
    renderer: "maplibre-vector",
    geometryKind: "polygon",
    minZoom: 8,
    maxZoom: 24,
    orderGroup: "admin",
    defaultVisible: false,
    defaultOpacity: 1.0,
    inspectable: true,
    bindings: [
      { layerId: "imada-fill", opacityProperty: "fill-opacity", baseOpacity: 0.04 },
      { layerId: "imada-line", opacityProperty: "line-opacity", baseOpacity: 0.85 },
    ],
    provenance: {
      source: "Découpage administratif — INS RGPH 2024",
      authority: "provisional_derived",
      versionDate: "2024",
      status: "provisional_derived",
      notes: "2,084 sectors. Provisional derived geometry for prototype testing only. Not official INS RGPH 2024 or JORT geometry.",
    },
    legend: {
      title: "Secteurs (Imadas)",
      kind: "categorical",
      items: [
        { label: "Limite de secteur · pointillés", color: "#b27a1a", shape: "line" },
      ],
    },
  },

  // ─── Technical Fixtures (Phase 1 Baseline) ─────────────────────────────────

  {
    id: "technical-vector-fixture",
    name: "Zones vectorielles techniques (4 régions)",
    group: "thematic_vectors",
    renderer: "maplibre-vector",
    geometryKind: "polygon",
    minZoom: 5,
    maxZoom: 16,
    orderGroup: "vector-polygon",
    defaultVisible: false,
    defaultOpacity: 0.8,
    inspectable: true,
    bindings: [
      { layerId: "technical-vector-fill", opacityProperty: "fill-opacity", baseOpacity: 0.15 },
      { layerId: "technical-vector-line", opacityProperty: "line-opacity", baseOpacity: 0.85 },
    ],
    provenance: {
      source: "Smart CapEx Synthetic Fixture",
      authority: "synthetic",
      versionDate: "2026-08",
      status: "synthetic",
      notes: "Quatre régions polygonales synthétiques au nord et sur le littoral tunisien.",
    },
    legend: {
      title: "Technical Vector Fixture",
      kind: "categorical",
      items: [
        { label: "Category A Area", color: "#2563eb", shape: "square" },
        { label: "Category B Area", color: "#0ea5e9", shape: "square" },
      ],
    },
  },
  {
    id: "technical-raster-fixture",
    name: "Quadrants raster techniques COG (TiTiler)",
    group: "thematic_rasters",
    renderer: "maplibre-raster",
    geometryKind: "raster",
    minZoom: 0,
    maxZoom: 18,
    orderGroup: "raster-thematic",
    defaultVisible: false,
    defaultOpacity: 0.65,
    inspectable: false,
    bindings: [
      { layerId: "technical-raster-fixture", opacityProperty: "raster-opacity", baseOpacity: 0.65 },
    ],
    provenance: {
      source: "stage1-quadrants-cog-v1 (MinIO S3)",
      authority: "synthetic",
      versionDate: "2026-08",
      status: "synthetic",
      notes: "COG synthétique de test à quatre quadrants diffusé par TiTiler.",
    },
    legend: {
      title: "Technical Quadrant COG",
      kind: "continuous",
      min: 1,
      max: 4,
      unit: "quadrant",
      gradient: ["#60a5fa", "#3b82f6", "#2563eb", "#1d4ed8"],
    },
  },
  {
    id: "technical-point-fixture",
    name: "Points techniques (40 nœuds via deck.gl)",
    group: "technical_points",
    renderer: "deck-point",
    geometryKind: "point",
    minZoom: 6,
    maxZoom: 24,
    orderGroup: "deck-point",
    defaultVisible: false,
    defaultOpacity: 0.9,

    inspectable: true,
    provenance: {
      source: "Smart CapEx Synthetic Fixture",
      authority: "synthetic",
      versionDate: "2026-08",
      status: "synthetic",
      notes: "40 synthetic point nodes rendered via interleaved deck.gl ScatterplotLayer.",
    },
    legend: {
      title: "Technical Points (deck.gl)",
      kind: "point",
      items: [
        { label: "Class A Node", color: "#2563eb", shape: "circle" },
        { label: "Class B Node", color: "#10b981", shape: "circle" },
        { label: "Class C Node", color: "#f59e0b", shape: "circle" },
      ],
    },
  },
];

export function isZoomInRange(zoom: number, overlay: OverlayDefinition): boolean {
  const min = overlay.minZoom ?? 0;
  const max = overlay.maxZoom ?? 24;
  return zoom >= min && zoom <= max;
}

export function getZoomBandLabel(minZoom?: number, maxZoom?: number): string {
  const min = minZoom ?? 0;
  const max = maxZoom ?? 24;
  if (min === 0 && max <= 7) return "National (z0-7)";
  if (min >= 6 && max <= 10) return "Régional (z6-10)";
  if (min >= 9) return "Local (z9+)";
  if (min === 0 && max >= 20) return "Toutes échelles";
  return `z${min}-${max}`;
}

export function applyOverlayVisibility(
  map: maplibregl.Map | null,
  overlay: OverlayDefinition,
  visible: boolean,
): void {
  if (!map) return;
  const visibilityStr = visible ? "visible" : "none";

  if (overlay.bindings && overlay.bindings.length > 0) {
    for (const binding of overlay.bindings) {
      if (map.getLayer(binding.layerId)) {
        map.setLayoutProperty(binding.layerId, "visibility", visibilityStr);
      }
    }
  } else if (overlay.renderer === "maplibre-raster") {
    if (map.getLayer(overlay.id)) {
      map.setLayoutProperty(overlay.id, "visibility", visibilityStr);
    }
  }
}

export function applyOverlayOpacity(
  map: maplibregl.Map | null,
  overlay: OverlayDefinition,
  opacity: number,
): void {
  if (!map) return;
  const clampedOpacity = Math.max(0, Math.min(1, opacity));

  if (overlay.bindings && overlay.bindings.length > 0) {
    for (const binding of overlay.bindings) {
      if (map.getLayer(binding.layerId) && binding.opacityProperty) {
        const effectiveOpacity = clampedOpacity * (binding.baseOpacity ?? 1.0);
        map.setPaintProperty(binding.layerId, binding.opacityProperty, effectiveOpacity);
      }
    }
  } else if (overlay.renderer === "maplibre-raster") {
    if (map.getLayer(overlay.id)) {
      map.setPaintProperty(overlay.id, "raster-opacity", clampedOpacity);
    }
  }
}
