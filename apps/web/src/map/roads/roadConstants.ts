import type { ExpressionSpecification } from "maplibre-gl";

export const ROAD_MAJOR_SOURCE_ID = "roads-major-source";
export const ROAD_REGIONAL_SOURCE_ID = "roads-regional-source";
export const ROAD_DETAIL_SOURCE_ID = "roads-detail-source";
export const ROAD_SELECTION_SOURCE_ID = "roads-selection-source";

export const ROAD_SOURCE_IDS = [
  ROAD_MAJOR_SOURCE_ID,
  ROAD_REGIONAL_SOURCE_ID,
  ROAD_DETAIL_SOURCE_ID,
  ROAD_SELECTION_SOURCE_ID,
] as const;

export const ROAD_MAJOR_LAYER_ID = "roads-major-line";
export const ROAD_MAJOR_CASING_ID = "roads-major-casing";
export const ROAD_MAJOR_LABEL_ID = "roads-major-label";

export const ROAD_REGIONAL_LAYER_ID = "roads-regional-line";
export const ROAD_REGIONAL_CASING_ID = "roads-regional-casing";
export const ROAD_REGIONAL_LABEL_ID = "roads-regional-label";

export const ROAD_DETAIL_LAYER_ID = "roads-line";
export const ROAD_DETAIL_CASING_ID = "roads-casing";
export const ROAD_DETAIL_LABEL_ID = "roads-label";

export const ROAD_SELECTION_CASING_ID = "roads-selection-casing";
export const ROAD_SELECTION_LINE_ID = "roads-selection-line";

export const ROAD_LINE_LAYER_IDS = [
  ROAD_MAJOR_LAYER_ID,
  ROAD_REGIONAL_LAYER_ID,
  ROAD_DETAIL_LAYER_ID,
] as const;

export const ROAD_CASING_LAYER_IDS = [
  ROAD_MAJOR_CASING_ID,
  ROAD_REGIONAL_CASING_ID,
  ROAD_DETAIL_CASING_ID,
] as const;

export const ROAD_LABEL_LAYER_IDS = [
  ROAD_MAJOR_LABEL_ID,
  ROAD_REGIONAL_LABEL_ID,
  ROAD_DETAIL_LABEL_ID,
] as const;

export const ROAD_SELECTION_LAYER_IDS = [
  ROAD_SELECTION_CASING_ID,
  ROAD_SELECTION_LINE_ID,
] as const;

export const ROAD_ALL_LAYER_IDS = [
  ...ROAD_CASING_LAYER_IDS,
  ...ROAD_LINE_LAYER_IDS,
  ...ROAD_LABEL_LAYER_IDS,
  ...ROAD_SELECTION_LAYER_IDS,
] as const;

export const ROAD_BASE_COLORS: ExpressionSpecification = [
  "match",
  ["get", "road_class"],
  "motorway", "#ea580c",
  "trunk", "#f97316",
  "primary", "#fbbf24",
  "secondary", "#94a3b8",
  "tertiary", "#cbd5e1",
  "local", "#e2e8f0",
  "path", "#a1a1aa",
  "#cbd5e1",
] as unknown as ExpressionSpecification;

export const ROAD_BASE_CASING_COLOR = "#ffffff";
export const ROAD_SELECTED_COLOR = "#f97316";
export const ROAD_SELECTED_CASING_COLOR = "#7c2d12";

/** Canonical road label expression — MUST NEVER be overwritten with ["get", "road_name"] */
export const ROAD_LABEL_TEXT_FIELD: ExpressionSpecification = [
  "coalesce",
  ["get", "route_ref"],
  ["get", "route_key"],
  ["get", "display_name"],
  ["get", "name_fr"],
  ["get", "name_ar"],
] as unknown as ExpressionSpecification;
