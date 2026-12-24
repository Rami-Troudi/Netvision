// A complete installation, as `docker compose up` gives it: real API, database and map files.
// PLAYWRIGHT_BASE_URL is its address. The synthetic network must be loaded.
import { expect, test } from "@playwright/test";

test("a fresh installation shows its network on the map and simulates an action", async ({ page }) => {
  test.setTimeout(120_000);
  const problems: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") problems.push(m.text()); });
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("response", (r) => { if (r.status() >= 400) problems.push(`${r.status()} ${r.url()}`); });
  // Nothing may be asked from another computer.
  page.on("request", (r) => { if (/^https?:/.test(r.url()) && new URL(r.url()).origin !== new URL(page.url()).origin && page.url() !== "about:blank") problems.push(r.url()); });

  await page.goto("/");
  await page.waitForFunction(() => "__NETVISION_MAP__" in window, null, { timeout: 60_000 });
  await expect(page.locator("#loading-overlay")).toBeHidden({ timeout: 60_000 });
  await expect(page.locator("#network-name")).toHaveText("Synthetic network");
  const drawn = (layers: string[]) => page.evaluate((ids) => {
    const map = (window as unknown as { __NETVISION_MAP__?: import("maplibre-gl").Map }).__NETVISION_MAP__;
    return map && ids.every((id) => map.getLayer(id)) && map.isSourceLoaded(map.getLayer(ids[0])!.source) && map.queryRenderedFeatures({ layers: ids }).length;
  }, layers);
  // The streets, the network, then each image layer from its own file.
  await expect.poll(() => drawn(["roads_highway"]), { timeout: 40_000 }).toBeGreaterThan(0);
  await expect.poll(() => drawn(["sites-points"])).toBeGreaterThan(300);
  await page.locator("#layers-panel .panel-fold").click();
  for (const surface of ["population-2024", "population-ghs", "built-up", "urbanisation", "land-cover"]) {
    const file = page.waitForResponse((r) => r.url().endsWith(`/map/${surface}.pmtiles`));
    await page.locator("#context-surface").selectOption(surface);
    expect((await file).status()).toBe(206); // Only the part needed is sent.
  }
  await page.locator("#context-surface").selectOption("ins");
  await expect(page.locator("#context-legend")).toContainText("Total population");

  await page.locator("#search-panel .panel-fold").click();
  await page.locator("#cell-search").fill("sousse");
  await page.locator("#search-results").getByRole("button").first().click();
  await expect(page.locator("#scope-path")).toContainText("Sousse");
  await page.locator(".scope-cell").first().click();
  await page.locator("#recommendation-panel .panel-fold").click();
  await page.getByRole("button", { name: "Simulate this action" }).click();
  await expect(page.locator("#action-result")).toContainText("Busy-hour load");
  expect(problems).toEqual([]);
});
