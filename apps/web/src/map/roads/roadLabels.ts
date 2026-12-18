/**
 * Helpers for road title formatting and strict data-driven route key extraction.
 */

const ROAD_REFERENCE_PATTERN = /\b(?:RN|RR|GP|MC|A|X|Z|N|P|C|R|RL|CW)\s*[-/]?\s*\d{1,4}[A-Za-z]?\b/giu;

export function extractRoadRef(properties: Record<string, unknown>): string | null {
  const explicit = properties.route_ref ?? properties.route_key ?? properties.ref;
  if (explicit && typeof explicit === "string" && explicit.trim().length > 0) {
    return explicit.trim().toUpperCase().replace(/[\s-]/g, "");
  }
  const textCandidates = [properties.road_name, properties.name, properties.primary_name];
  for (const text of textCandidates) {
    if (typeof text === "string") {
      const matches = text.match(ROAD_REFERENCE_PATTERN);
      if (matches && matches.length > 0) {
        return matches.map((m) => m.replace(/[\s-]/g, "").toUpperCase()).join("/");
      }
    }
  }
  return null;
}

export function roadRouteKey(properties: Record<string, unknown>): string | null {
  const key = properties.route_key;
  if (key && typeof key === "string" && key.trim().length > 0) {
    return key.trim().toUpperCase().replace(/[\s-]/g, "");
  }
  return null;
}

export function formatRoadTitle(properties: Record<string, unknown>): string {
  const routeRef = properties.route_ref ?? properties.route_key;
  const nameFr = properties.name_fr ?? properties.display_name;
  const nameAr = properties.name_ar;
  const primaryName = properties.primary_name ?? properties.road_name;

  if (routeRef && nameFr && routeRef !== nameFr) {
    return `${routeRef} — ${nameFr}`;
  }
  if (routeRef) {
    return String(routeRef);
  }
  if (nameFr) {
    return String(nameFr);
  }
  if (nameAr) {
    return String(nameAr);
  }
  if (primaryName) {
    return String(primaryName);
  }
  return "Nom non renseigné";
}

export function canonicalRoadName(properties: Record<string, unknown>): string {
  const ref = extractRoadRef(properties);
  if (ref) return ref;
  const nameFr = properties.name_fr ?? properties.display_name ?? properties.road_name ?? properties.name;
  if (nameFr && typeof nameFr === "string" && nameFr.trim().length > 0) {
    return nameFr.trim();
  }
  return "Segment routier";
}
