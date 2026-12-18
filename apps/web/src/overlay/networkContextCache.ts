import type { NetworkSiteContext } from "../types/network";

export const NETWORK_CONTEXT_CACHE_TTL_MS = 5 * 60 * 1_000;

export interface CachedNetworkSiteContext {
  context: NetworkSiteContext;
  cachedAt: number;
}

export interface NetworkContextResponseAuthority {
  aborted: boolean;
  selectedSiteId: string | null;
  requestedSiteId: string;
  currentGeneration: number;
  requestGeneration: number;
}

export function isCurrentNetworkContextResponse(authority: NetworkContextResponseAuthority): boolean {
  return !authority.aborted
    && authority.selectedSiteId === authority.requestedSiteId
    && authority.currentGeneration === authority.requestGeneration;
}

export function isNetworkContextCacheFresh(cachedAt: number, now: number): boolean {
  return now - cachedAt < NETWORK_CONTEXT_CACHE_TTL_MS;
}

/**
 * Small LRU cache for the frozen Stage 5 site context. It deliberately owns
 * no fetch logic: request cancellation and selected-site authority stay in
 * the overlay, while this class keeps memory bounded and hits synchronous.
 */
export class NetworkContextCache {
  private readonly entries = new Map<string, CachedNetworkSiteContext>();

  constructor(
    private readonly limit = 64,
  ) {}

  get(siteId: string): CachedNetworkSiteContext | undefined {
    const value = this.entries.get(siteId);
    if (!value) return undefined;
    this.entries.delete(siteId);
    this.entries.set(siteId, value);
    return value;
  }

  set(siteId: string, value: CachedNetworkSiteContext): void {
    this.entries.delete(siteId);
    this.entries.set(siteId, value);
    while (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}
