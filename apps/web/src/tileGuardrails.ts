export const TILE_WEIGHT_GUARDRAILS = {
  compressedBytesWarning: 1_500_000,
  featureCountWarning: 100_000,
} as const;

export interface TileWeightObservation {
  compressedBytes?: number;
  featureCount?: number;
}

export type TileWeightStatus = "OK" | "HEAVY" | "UNKNOWN";

export function classifyTileWeight(observation: TileWeightObservation): TileWeightStatus {
  const compressedHeavy = observation.compressedBytes !== undefined
    && observation.compressedBytes > TILE_WEIGHT_GUARDRAILS.compressedBytesWarning;
  const featureHeavy = observation.featureCount !== undefined
    && observation.featureCount > TILE_WEIGHT_GUARDRAILS.featureCountWarning;
  if (compressedHeavy || featureHeavy) return "HEAVY";
  if (observation.compressedBytes === undefined && observation.featureCount === undefined) return "UNKNOWN";
  return "OK";
}
