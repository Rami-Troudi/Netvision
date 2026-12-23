import { expect, test, type Page } from "@playwright/test";
import { openExplorerTab } from "./launch-helpers";
import { watchConsoleErrors } from "./server-data";

// The map page on a server that has only a radio network, which is what this
// repository ships. Everything here must also work with territorial data.

async function open(page: Page) {
  await page.goto("/");
  await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
  await expect(page.locator(".startup-loader-overlay")).toHaveCount(0, { timeout: 20_000 });
}

test("every panel opens without an unexpected error", async ({ page }) => {
  test.setTimeout(60_000);
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const consoleErrors = watchConsoleErrors(page);
  await open(page);

  const panel = page.locator(".layer-explorer-dock");
  await openExplorerTab(page, "Vues enregistrées");
  await expect(panel.getByRole("heading", { name: "Vues enregistrées" })).toBeVisible();
  await openExplorerTab(page, "Couches territoriales");
  await expect(panel.locator(".overlay-card", { hasText: "Gouvernorats" })).toBeVisible();
  await page.getByRole("button", { name: "Sélectionner le fond de carte" }).click();
  await page.getByRole("menuitemradio", { name: /Territoire/ }).click();
  await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-mode", "territory");
  await page.getByRole("button", { name: "Outils d’analyse spatiale" }).click();
  await page.getByRole("button", { name: "Ouvrir la légende" }).click();
  await page.getByRole("button", { name: "Palette de commandes" }).click();
  await expect(page.getByRole("dialog", { name: "Recherche et commandes" })).toBeVisible();
  await page.keyboard.press("Escape");

  expect(pageErrors).toEqual([]);
  expect(await consoleErrors()).toEqual([]);
});

test("the Radio tab lists the recommendations and simulates an action on a cell", async ({ page }) => {
  test.setTimeout(60_000);
  const summary = await page.request.get("/api/v1/v3/summary");
  test.skip(summary.status() === 404 || summary.status() === 503, "This server has no radio network");
  await open(page);

  await openExplorerTab(page, "Espace Radio");
  const card = page.getByTestId("v3-recommendations");
  await card.getByRole("radio", { name: "CAPEX" }).click();
  const sectorCell = card.locator(".v3-list button", { hasText: "Ajout de secteur" }).first();
  await sectorCell.click();
  const panel = page.getByTestId("v3-cell-panel");
  await expect(panel.getByText("Action recommandée")).toBeVisible();

  // The analytical simulator: it needs no private model.
  const simulator = page.getByTestId("v3-simulator");
  await simulator.getByLabel("Action à simuler").selectOption("add_sector");
  await simulator.getByRole("button", { name: "Simuler" }).click();
  const result = page.getByTestId("v3-sim-result");
  await expect(result.getByText("Jours congestionnés", { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(result.locator("tr.target")).toContainText("→");

  await panel.getByRole("button", { name: "Fermer la cellule" }).click();
  await expect(panel).toHaveCount(0);
});
