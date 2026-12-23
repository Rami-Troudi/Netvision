import type { MapGeoJSONFeature } from "maplibre-gl";
import type { InspectedFeature } from "../types/overlay";
import type { NetworkSiteContext, NetworkSiteFeature } from "../types/network";
import type { interpretRasterPoint } from "./rasterInspection";

// Builders for the unified inspector payloads. They are pure so the map
// interaction code only decides *what* was clicked, not how it is described.

type RasterPointValue = ReturnType<typeof interpretRasterPoint>;
// MapLibre exposes vector-tile properties as loosely typed values.
type FeatureProperties = MapGeoJSONFeature["properties"];

export function rasterPointInspection(longitude: number, latitude: number, values: RasterPointValue[]): InspectedFeature {
  return {
    id: `raster:${longitude.toFixed(6)},${latitude.toFixed(6)}`,
    title: "Évidence raster à cet endroit",
    featureType: "Échantillonnage scientifique",
    dataset: values.map((value) => value.source).join(" · "),
    source: "COG gouvernés via TiTiler",
    versionDate: values.map((value) => value.revision).join(" · "),
    authority: "remote_sensing",
    geometryStatus: "indicative",
    properties: {
      "Coordonnées": `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`,
      ...Object.fromEntries(values.flatMap((value) => [
        [value.label, value.displayValue],
        [`${value.label} · résolution`, value.resolution],
        [`${value.label} · révision`, value.revision],
      ])),
    },
  };
}

export function localSiteInspection(site: NetworkSiteFeature, datasetRevision: string | null | undefined): InspectedFeature {
  const [longitude, latitude] = site.geometry.coordinates;
  const p = site.properties;
  const isReal = p.source_type === "ORANGE_INVENTORY" || !p.is_synthetic;
  return {
    id: p.site_id,
    title: isReal ? `Site Orange ${p.site_id}` : `Site synthétique ${p.site_id}`,
    featureType: isReal ? "Site Orange (Confidentiel)" : "Site synthétique",
    dataset: isReal ? "Réseau Orange Tunisie" : "Réseau mobile (synthétique)",
    source: isReal ? "Inventaire Orange local" : "Génération synthétique",
    versionDate: datasetRevision ?? "chargement",
    authority: isReal ? "Orange — confidentiel" : "Smart CapEx (synthétique)",
    geometryStatus: isReal ? "authoritative" : "synthetic",
    coordinates: [longitude, latitude],
    properties: {
      "Identifiant site": p.site_id,
      "Nom du site": p.site_name,
      "Réseau": p.technology_profile,
      "Longitude": longitude.toFixed(4) + "° E",
      "Latitude": latitude.toFixed(4) + "° N",
      ...(!isReal && p.coverage_range_m !== undefined
        ? { "Portée simulée": (p.coverage_range_m / 1000).toFixed(2) + " km" }
        : {}),
      ...(isReal
        ? {
            "Statut source": p.source_status ?? "Inconnu",
            "Statut normalisé": p.normalized_status ?? "unknown",
            "Technologies": Object.entries(p.technology_flags ?? {}).filter(([, enabled]) => enabled).map(([key]) => key.replace("has_", "")).join(", ") || "Inconnu",
            "Couches radio": Object.entries(p.band_counts ?? {}).filter(([, count]) => Number(count) > 0).map(([key, count]) => `${key.toUpperCase()}: ${count}`).join(" · ") || "Aucune déclarée",
            "Transmission": p.transmission_type ?? "Inconnu",
            "Capacité transmission (Mbps)": p.transmission_capacity_mbps ?? "Inconnue",
            "Complétude (%)": p.completeness_pct ?? "Inconnue",
          }
        : {}),
      // The API gives the governorate of an operator site as its class; a synthetic site has a real class.
      ...(isReal ? { "Gouvernorat": p.urban_class } : { "Gouvernorat": "Chargement…", "Classe urbaine": p.urban_class }),
      "Contexte enrichi": "Chargement…",
      "Type de source": isReal ? "ORANGE_INVENTORY (CONFIDENTIEL)" : "SYNTHÉTIQUE",
    },
  };
}

export function siteContextInspection(ctx: NetworkSiteContext): InspectedFeature {
  const isReal = !ctx.is_mock;
  return {
    id: ctx.site_id,
    title: isReal ? `Site Orange ${ctx.site_id}` : `Site synthétique ${ctx.site_id}`,
    featureType: isReal ? "Site Orange (Confidentiel)" : "Site synthétique",
    dataset: isReal ? "Réseau Orange Tunisie" : "Réseau mobile (synthétique)",
    source: isReal ? "Inventaire Orange local" : "Génération synthétique",
    versionDate: ctx.context_revision,
    authority: isReal ? "Orange — confidentiel" : "Smart CapEx (synthétique)",
    geometryStatus: isReal ? "authoritative" : "synthetic",
    coordinates: [ctx.longitude, ctx.latitude],
    properties: {
      "Identifiant site": ctx.site_id,
      "Nom du site": ctx.site_name,
      "Réseau": ctx.technology_profile,
      "Longitude": ctx.longitude.toFixed(4) + "° E",
      "Latitude": ctx.latitude.toFixed(4) + "° N",
      ...(!isReal && ctx.coverage_range_m !== undefined
        ? { "Portée simulée": (ctx.coverage_range_m / 1000).toFixed(2) + " km" }
        : {}),
      ...(isReal
        ? {
            "Statut": ctx.status ?? "Inconnu",
            "Mois de l’inventaire": ctx.snapshot_month ?? "Inconnu",
            "Statut source": ctx.source_status ?? "Inconnu",
            "Statut normalisé": ctx.normalized_status ?? "unknown",
            "Technologies": Object.entries(ctx.technology_flags ?? {}).filter(([, enabled]) => enabled).map(([key]) => key.replace("has_", "")).join(", ") || "Inconnu",
            "Couches radio": Object.entries(ctx.band_counts ?? {}).filter(([, count]) => Number(count) > 0).map(([key, count]) => `${key.toUpperCase()}: ${count}`).join(" · ") || "Aucune déclarée",
            "Configuration": Object.entries(ctx.configuration ?? {}).filter(([, count]) => count !== null && count !== undefined).map(([key, count]) => `${key}: ${count}`).join(" · ") || "Inconnue",
            "Transmission": ctx.transmission_type ?? "Inconnue",
            "Capacité transmission (Mbps)": ctx.transmission_capacity_mbps ?? "Inconnue",
            "Infrastructure": Object.entries(ctx.infrastructure_attributes ?? {}).filter(([, value]) => value !== null && value !== undefined && value !== "").map(([key, value]) => `${key}: ${String(value)}`).join(" · ") || "Inconnue",
            "Complétude (%)": ctx.completeness_pct ?? "Inconnue",
          }
        : {}),
      "Gouvernorat": ctx.governorate_name || (isReal ? ctx.urban_class : null),
      "Délégation": ctx.delegation_name || "N/A",
      ...(isReal
        ? { "Type de source": "ORANGE_INVENTORY (CONFIDENTIEL)" }
        : {
            "Population estimée dans l'emprise":
              ctx.population_in_mock_footprint !== null
                ? Math.round(ctx.population_in_mock_footprint).toLocaleString("fr-FR") + " hab."
                : "Indisponible",
            "Surface de l'emprise":
              ctx.mock_footprint_area_km2 !== null
                ? ctx.mock_footprint_area_km2.toFixed(1) + " km²"
                : "Indisponible",
            "Densité de population":
              ctx.population_density_per_km2 !== null
                ? Math.round(ctx.population_density_per_km2).toLocaleString("fr-FR") + " hab./km²"
                : "Indisponible",
            "Part bâtie":
              ctx.built_up_share !== null ? ctx.built_up_share + "%" : "Indisponible",
            "Routes dans l'emprise":
              ctx.road_length_km !== null ? ctx.road_length_km.toFixed(1) + " km" : "Indisponible",
            "Classe urbaine": ctx.urban_class,
            "Type de source": "SYNTHÉTIQUE",
          }),
    },
  };
}

export function technicalAreaInspection(props: FeatureProperties): InspectedFeature {
  return {
    id: (props.id as string) ?? "AREA",
    title: (props.name as string) ?? "Technical Area",
    featureType: "Technical Area",
    dataset: "Stage 4 Technical Vector Fixture",
    source: "MapLibre GeoJSON Vector Layer",
    versionDate: "2026-08",
    authority: "synthetic",
    geometryStatus: "synthetic",
    properties: {
      "Area ID": props.id,
      "Name": props.name,
      "Category": props.category,
      "Surface Area": `${props.areaKm2} km²`,
      "Synthetic": "true",
    },
  };
}

export function buildingInspection(props: FeatureProperties, featureId: string | number | undefined): InspectedFeature {
  return {
    id: String(props.source_feature_id ?? featureId ?? "building"),
    title: "Empreinte bâtie",
    featureType: "Empreinte bâtie",
    dataset: "Overture Buildings — contexte indicatif",
    source: `Overture Buildings — ${props.source_release ?? "2026-08-19.0"}`,
    versionDate: String(props.source_release ?? "2026-08-19.0"),
    authority: "modelled_global",
    geometryStatus: "indicative",
    properties: {
      "Identifiant source": props.source_feature_id,
      "Surface au sol": props.footprint_area_m2 ? `${Number(props.footprint_area_m2).toLocaleString("fr-FR")} m²` : "Non disponible",
      "Fournisseur canonique": props.source_provider || "Overture Maps Foundation",
      "Jeu de données": props.source_dataset || "Overture Buildings",
      "Source contributive": props.upstream_dataset || props.source_provider || "Non documentée",
      "Révision": props.dataset_revision,
      "Rôle": "Contexte bâti modélisé — couverture et précision variables",
      "Limite": "Non utilisable comme preuve cadastrale ou de faisabilité rooftop",
    },
  };
}

export function roadInspection(props: FeatureProperties, roadId: string, roadTitle: string): InspectedFeature {
  return {
    id: roadId,
    title: roadTitle,
    featureType: "Réseau routier",
    dataset: String(props.source_dataset || "Overture Transportation"),
    source: `Overture Transportation — ${props.source_release ?? "2026-08-19.0"}`,
    versionDate: String(props.source_release ?? "2026-08-19.0"),
    authority: "modelled_global",
    geometryStatus: "indicative",
    properties: {
      "Référence d'axe": props.route_key || props.route_ref || "Non assignée",
      "Nom d'usage (FR)": props.name_fr || props.display_name || "Non disponible",
      "Nom en arabe": props.name_ar || "Non disponible",
      "Classe routière": props.road_class || "Non classée",
      "Surface": props.surface || "Non disponible",
      "Accès": props.access || "Non disponible",
      "Pont": props.is_bridge === true ? "Oui" : "Non",
      "Tunnel": props.is_tunnel === true ? "Oui" : "Non",
      "Rôle": "Contexte de transport — pas une preuve d’accès légal ou de coût",
      "Révision": props.dataset_revision,
    },
  };
}
