export const SATELLITE_PREFLIGHT_TTL_MS = 5 * 60 * 1000;

const STORAGE_KEY = "smart-capex.satellite-preflight.v1";

export interface SatellitePreflightRecord {
  url: string;
  verifiedAt: number;
  expiresAt: number;
  contentType: string;
  payloadBytes: number;
}

function getSessionStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function readSatellitePreflight(
  url: string,
  now = Date.now(),
  storage: Storage | null = getSessionStorage(),
): SatellitePreflightRecord | null {
  if (!storage) return null;
  try {
    const parsed = JSON.parse(storage.getItem(STORAGE_KEY) ?? "null") as Partial<SatellitePreflightRecord> | null;
    if (
      !parsed
      || parsed.url !== url
      || typeof parsed.verifiedAt !== "number"
      || typeof parsed.expiresAt !== "number"
      || parsed.expiresAt <= now
      || typeof parsed.contentType !== "string"
      || !parsed.contentType.startsWith("image/")
      || typeof parsed.payloadBytes !== "number"
      || parsed.payloadBytes <= 100
    ) {
      storage.removeItem(STORAGE_KEY);
      return null;
    }
    return parsed as SatellitePreflightRecord;
  } catch {
    storage.removeItem(STORAGE_KEY);
    return null;
  }
}

export function writeSatellitePreflight(
  record: Omit<SatellitePreflightRecord, "expiresAt">,
  storage: Storage | null = getSessionStorage(),
): SatellitePreflightRecord {
  const stored = { ...record, expiresAt: record.verifiedAt + SATELLITE_PREFLIGHT_TTL_MS };
  storage?.setItem(STORAGE_KEY, JSON.stringify(stored));
  return stored;
}

export function clearSatellitePreflight(storage: Storage | null = getSessionStorage()): void {
  storage?.removeItem(STORAGE_KEY);
}
