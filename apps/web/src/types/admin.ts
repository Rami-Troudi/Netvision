import type { LngLatBoundsLike } from "maplibre-gl";

export type AdminLevel = "governorate" | "delegation" | "imada";

export interface AdminUnit {
  code: string;
  name_fr: string;
  name_ar: string | null;
  admin_level: AdminLevel;
  parent_code: string | null;
  geometry_status: "provisional_derived";
  bbox: [number, number, number, number];
}

export const TUNISIA_BOUNDS: LngLatBoundsLike = [7.4, 30.1, 11.7, 37.6];
