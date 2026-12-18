import { expect, test, type Page } from "@playwright/test";

type LaunchStatusOptions = {
  state?: string;
  ready?: boolean;
  progress?: number;
  currentStage?: string;
  message?: string;
};

function launchStatus(options: LaunchStatusOptions = {}) {
  const {
    state = "MATERIALIZING",
    ready = false,
    progress = 0.42,
    currentStage = "PREPARING_ADMIN",
    message = "Preparing national workspace",
  } = options;
  return {
    state,
    ready,
    overall_progress: progress,
    current_stage: currentStage,
    stage_progress: progress,
    completed: Math.round(progress * 10),
    failed: state === "FAILED" ? 1 : 0,
    total: 10,
    message,
    stages: [],
  };
}

async function mockBootstrap(page: Page, options: LaunchStatusOptions) {
  await page.route("**/api/v1/bootstrap/status", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(launchStatus(options)),
  }));
}

test("launch surface covers the application and reports confirmed progress", async ({ page }) => {
  await mockBootstrap(page, { progress: 0.42, currentStage: "PREPARING_ADMIN" });
  await page.goto("/");
  const launch = page.locator(".launch-experience");
  await expect(launch).toBeVisible();
  await expect(launch).toHaveAttribute("data-launch-phase", "loading");
  await expect(
    launch.getByRole("heading", { name: "Préparation des données territoriales" }),
  ).toBeVisible();
  await expect(
    launch.getByText("Chargement des limites administratives et démographiques", { exact: true }),
  ).toBeVisible();
  await expect(launch.getByRole("progressbar")).toHaveAttribute("aria-valuenow", /^(?:[0-3]?\d)$/);
  await expect(page.getByRole("button", { name: "Ouvrir la carte Smart CapEx" })).toHaveCount(0);
});

test("fast readiness completes the restrained sequence and enters automatically", async ({ page }) => {
  await mockBootstrap(page, {
    state: "READY",
    ready: true,
    progress: 1,
    currentStage: "WARMING_FIRST_VIEW",
  });
  await page.goto("/");
  const launch = page.locator(".launch-experience");
  await expect(launch).toBeVisible();
  await expect(launch).not.toBeAttached({ timeout: 30_000 });
  await expect(page.locator("#root")).not.toHaveAttribute("inert", "");
  await expect(page.locator("#root")).not.toHaveAttribute("aria-hidden", "true");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
});

test("entry reveals the already-mounted map once and preserves its MapLibre instance", async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  await mockBootstrap(page, {
    state: "READY",
    ready: true,
    progress: 1,
    currentStage: "WARMING_FIRST_VIEW",
  });
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => Boolean(window.__SMART_CAPEX_PLAN_MAP__))).toBe(true);
  await page.evaluate(() => {
    (window as typeof window & { __SMART_CAPEX_MAP_BEFORE_LAUNCH__?: unknown }).__SMART_CAPEX_MAP_BEFORE_LAUNCH__ = window.__SMART_CAPEX_PLAN_MAP__;
  });
  await expect(page.locator(".launch-experience")).not.toBeAttached({ timeout: 5_000 });
  const identityPreserved = await page.evaluate(() => (
    window.__SMART_CAPEX_PLAN_MAP__
    === (window as typeof window & { __SMART_CAPEX_MAP_BEFORE_LAUNCH__?: unknown }).__SMART_CAPEX_MAP_BEFORE_LAUNCH__
  ));
  expect(identityPreserved).toBe(true);
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
  await expect(page.locator("#root")).not.toHaveAttribute("inert", "");
  await expect(page.locator("#root")).not.toHaveAttribute("aria-hidden", "true");
  expect(consoleErrors).toEqual([]);
});

test("bootstrap failure remains fail-closed and retry recovers to READY", async ({ page }) => {
  let recovered = false;
  await page.route("**/api/v1/bootstrap/status", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(recovered
      ? launchStatus({ state: "READY", ready: true, progress: 1, currentStage: "WARMING_FIRST_VIEW" })
      : launchStatus({ state: "FAILED", ready: false, progress: 0.7, message: "Injected preparation failure" })),
  }));
  await page.route("**/api/v1/bootstrap/start", (route) => {
    recovered = true;
    return route.fulfill({ status: 202, contentType: "application/json", body: "{}" });
  });
  await page.goto("/");
  await expect(page.getByText("Préparation interrompue")).toBeVisible();
  await expect(page.getByRole("button", { name: "Ouvrir la carte Smart CapEx" })).toHaveCount(0);
  await page.getByRole("button", { name: "Réessayer la préparation" }).click();
  await expect(page.locator(".launch-experience")).not.toBeAttached({ timeout: 30_000 });
});

test("mobile reduced-motion launch remains usable without overflow", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mockBootstrap(page, {
    state: "READY",
    ready: true,
    progress: 1,
    currentStage: "WARMING_FIRST_VIEW",
  });
  await page.goto("/");
  const launch = page.locator(".launch-experience");
  await expect(launch).toHaveAttribute("data-reduced-motion", "true");
  const geometry = await page.evaluate(() => ({ viewport: innerWidth, body: document.body.scrollWidth }));
  expect(geometry.body).toBeLessThanOrEqual(geometry.viewport);
  await expect(launch).not.toBeAttached({ timeout: 30_000 });
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
});

test("compact portrait and short landscape layouts remain collision-free", async ({ page }) => {
  await mockBootstrap(page, { progress: 0.42, currentStage: "PREPARING_ADMIN" });

  for (const viewport of [
    { width: 360, height: 640 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await expect(page.locator(".launch-experience")).toBeVisible();
    const geometry = await page.evaluate(() => {
      const stream = document.querySelector(".launch-agent-stream")?.getBoundingClientRect();
      const dock = document.querySelector(".launch-dock")?.getBoundingClientRect();
      return {
        horizontalOverflow: document.body.scrollWidth > innerWidth,
        verticalOverflow: document.body.scrollHeight > innerHeight,
        streamDockOverlap: Boolean(stream && dock && stream.bottom > dock.top),
        dockInsideViewport: Boolean(dock && dock.bottom <= innerHeight),
      };
    });
    expect(geometry).toEqual({
      horizontalOverflow: false,
      verticalOverflow: false,
      streamDockOverlap: false,
      dockInsideViewport: true,
    });
  }
});
