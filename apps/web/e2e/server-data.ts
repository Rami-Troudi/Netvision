import { test, type APIRequestContext, type ConsoleMessage, type Page } from "@playwright/test";

// The repository ships no territorial data, so most servers have only a radio
// network. Tests that need more ask here and are skipped, with the reason, on
// a server that has not published it. An API that is down or answers something
// unexpected is an error, never a reason to skip.

const MISSING = {
  boundaries: "no administrative boundaries",
  census: "no census indicators",
  roads: "no roads",
  populationDots: "no population dots",
  siteInventory: "no site inventory",
  simulatedCoverage: "no synthetic site inventory with simulated coverage",
  tileServices: "no running vector and raster tile services",
  satellite: "no satellite imagery",
};
type Need = keyof typeof MISSING | `raster:${string}`;

async function getJson(request: APIRequestContext, path: string): Promise<Record<string, unknown>> {
  const response = await request.get(path);
  if (!response.ok()) throw new Error(`${path} answered ${response.status()}`);
  return await response.json() as Record<string, unknown>;
}

const isPublished = async (request: APIRequestContext, path: string) => (await getJson(request, path)).status === "available";

/** The published inventory, or null when the server says that there is none. */
async function siteInventory(request: APIRequestContext): Promise<Record<string, unknown> | null> {
  const response = await request.get("/api/v1/network/sites");
  if (response.status() === 404 || response.status() === 503) return null;
  if (!response.ok()) throw new Error(`/api/v1/network/sites answered ${response.status()}`);
  return await response.json() as Record<string, unknown>;
}

/** False only when the proxy has no such service behind it. */
async function answers(request: APIRequestContext, path: string): Promise<boolean> {
  return ![502, 503, 504].includes((await request.get(path)).status());
}

async function look(request: APIRequestContext, need: Need): Promise<boolean> {
  if (need.startsWith("raster:")) {
    const { rasters } = await getJson(request, "/api/v1/evidence/rasters") as { rasters: Array<{ overlay_id: string; status: string }> };
    return rasters.some((raster) => raster.overlay_id === need.slice("raster:".length) && raster.status === "available");
  }
  switch (need as keyof typeof MISSING) {
    case "boundaries":
      return ((await getJson(request, "/api/v1/evidence/admin-labels?level=governorate")).features as unknown[]).length > 0;
    case "census":
      return ((await getJson(request, "/api/v1/evidence/ins/indicators")).indicators as unknown[]).length > 0;
    case "roads":
      return isPublished(request, "/api/v1/evidence/roads");
    case "populationDots":
      return isPublished(request, "/api/v1/evidence/population-dots");
    case "siteInventory":
      return await siteInventory(request) !== null;
    case "simulatedCoverage":
      return Boolean((await siteInventory(request))?.coverage_artifact_id);
    case "tileServices":
      return await answers(request, "/tiles/vector/stage1-synthetic/6/33/24")
        && await answers(request, "/tiles/raster/cog/tiles/WebMercatorQuad/6/33/24.png?artifact=stage1-quadrants-cog-v1");
    case "satellite":
      return answers(request, "/tiles/satellite/6/25/33");
  }
}

const known = new Map<Need, Promise<boolean>>();

export function serverHas(request: APIRequestContext, need: Need): Promise<boolean> {
  let answer = known.get(need);
  if (!answer) known.set(need, answer = look(request, need));
  return answer;
}

export async function skipWithout(request: APIRequestContext, ...needs: Need[]): Promise<void> {
  for (const need of needs) {
    if (!await serverHas(request, need)) {
      const missing = need.startsWith("raster:") ? `no ${need.slice("raster:".length)} raster` : MISSING[need as keyof typeof MISSING];
      test.skip(true, `This server has ${missing}`);
    }
  }
}

/** Requests that fail on a server without this data. The page copes, but the browser logs them. */
const EXPECTED_FAILURES: Array<[Need, RegExp]> = [
  ["boundaries", /\/api\/v1\/evidence\/tunisia-(mask|boundary|display-boundary)$|\/tiles\/vector\/stage2-/],
  ["siteInventory", /\/api\/v1\/network\/(sites|performance\/metadata)$/],
  ["satellite", /\/tiles\/satellite\//],
  ["raster:copernicus-elevation", /\/tiles\/raster\/.*copdem/],
];

async function isExpectedFailure(request: APIRequestContext, url: string): Promise<boolean> {
  // The forecast is a separate, optional service.
  if (/\/api\/v1\/forecast\/sites$/.test(url)) return true;
  for (const [need, pattern] of EXPECTED_FAILURES) {
    if (pattern.test(url) && !await serverHas(request, need)) return true;
  }
  return false;
}

/** Collects console errors. Call the result for those that missing data does not explain. */
export function watchConsoleErrors(page: Page): () => Promise<string[]> {
  const errors: ConsoleMessage[] = [];
  page.on("console", (message) => { if (message.type() === "error") errors.push(message); });
  return async () => {
    const unexpected: string[] = [];
    for (const message of errors) {
      const { url } = message.location();
      const failedRequest = message.text().startsWith("Failed to load resource");
      if (failedRequest && await isExpectedFailure(page.request, url)) continue;
      unexpected.push(failedRequest ? `${message.text()} ${url}` : message.text());
    }
    return unexpected;
  };
}
