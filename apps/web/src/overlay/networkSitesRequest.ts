import type { NetworkSiteCollection } from "../types/network";

// The API marks the site inventory `private, no-store` because it can be
// confidential Orange data, so the browser HTTP cache must not persist it.
// We keep the last validated responses in memory only and revalidate them with
// the API ETag, which lets unchanged inventories come back as 304 without a
// full re-download or re-parse.
const MAX_ENTRIES = 4;

interface CachedSites {
  etag: string;
  data: NetworkSiteCollection;
}

const memoryCache = new Map<string, CachedSites>();

export function networkSitesUrl(apiUrl: string, snapshotMonth?: string | null): string {
  const monthQuery = snapshotMonth ? `?month=${encodeURIComponent(snapshotMonth)}` : "";
  return `${apiUrl}/v1/network/sites${monthQuery}`;
}

/** No network is published on this server (the API answers 404 or 503). */
export class NetworkUnpublishedError extends Error {
  constructor(status: number) {
    super(`Aucun réseau publié (HTTP ${status})`);
    this.name = "NetworkUnpublishedError";
  }
}

export interface NetworkSitesResult {
  data: NetworkSiteCollection;
  revalidated: boolean;
  /** performance.now() when response headers arrived, before JSON parsing. */
  responseReceivedAt: number;
}

export async function fetchNetworkSites(
  apiUrl: string,
  snapshotMonth?: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<NetworkSitesResult> {
  const url = networkSitesUrl(apiUrl, snapshotMonth);
  const cached = memoryCache.get(url);
  const headers: Record<string, string> = {};
  if (cached) headers["If-None-Match"] = cached.etag;

  const response = await fetchImpl(url, { cache: "no-store", headers });
  const responseReceivedAt = performance.now();
  if (response.status === 304 && cached) {
    // Refresh LRU position.
    memoryCache.delete(url);
    memoryCache.set(url, cached);
    return { data: cached.data, revalidated: true, responseReceivedAt };
  }
  if (response.status === 404 || response.status === 503) throw new NetworkUnpublishedError(response.status);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const data = (await response.json()) as NetworkSiteCollection;
  const etag = response.headers.get("ETag");
  if (etag) {
    memoryCache.delete(url);
    memoryCache.set(url, { etag, data });
    while (memoryCache.size > MAX_ENTRIES) {
      const oldest = memoryCache.keys().next().value;
      if (oldest === undefined) break;
      memoryCache.delete(oldest);
    }
  } else {
    memoryCache.delete(url);
  }
  return { data, revalidated: false, responseReceivedAt };
}

export function clearNetworkSitesCache(): void {
  memoryCache.clear();
}
