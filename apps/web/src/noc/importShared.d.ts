import type { DayStats, Observation } from "./consoleData";

export interface ImportSlice {
  timestamp: string;
  observations: Record<string, Partial<Observation>>;
  stats: DayStats;
}
export const REFERENCE_SLICE: string;
export function parseCellName(cellName: unknown): { siteName: string; antenna: string; cellNum: number };
export function observationStats(observations: Record<string, Partial<Observation>>): DayStats;
export function mergeSlices(existing: ImportSlice[], incoming: ImportSlice[]): ImportSlice[];
