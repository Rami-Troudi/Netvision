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

export interface AdminDetail extends AdminUnit {
  parent: AdminUnit | null;
  ancestors?: AdminUnit[];
  children: AdminUnit[];
  provenance: Record<string, unknown>;
}

export const TUNISIA_BOUNDS: LngLatBoundsLike = [7.4, 30.1, 11.7, 37.6];

export const adminLevels: AdminLevel[] = ["governorate", "delegation", "imada"];

export const adminLayers = ["governorate-fill", "delegation-fill", "imada-fill"];

export const adminProbeTiles: Record<AdminLevel, string> = {
  governorate: "stage2-governorates/5/16/12",
  delegation: "stage2-delegations/6/33/25",
  imada: "stage2-imadas/9/270/204",
};

export function levelLabel(level: AdminLevel): string {
  return level === "governorate" ? "Gouvernorat" : level === "delegation" ? "Délégation" : "Secteur / Imada";
}
