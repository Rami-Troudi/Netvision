import type { Page } from "@playwright/test";

/** Compatibility helper: launch now dismisses itself when real readiness is reached. */
export async function enableAutomaticLaunchEntry(page: Page): Promise<void> {
  void page;
  await Promise.resolve();
}

export async function submitMapSearch(page: Page, query: string): Promise<void> {
  const input = page.getByRole("textbox", { name: "Recherche administrative ou coordonnées" });
  await input.fill(query);
  await input.press("Enter");
}

export async function openExplorerTab(
  page: Page,
  name: "Couches territoriales" | "Vues enregistrées" | "Filtres & Comparaison" | "Espace Radio",
): Promise<void> {
  await page.getByRole("tab", { name }).click();
}

export async function selectBasemap(page: Page, mode: "Plan" | "Satellite"): Promise<void> {
  await page.getByRole("button", { name: "Sélectionner le fond de carte" }).click();
  await page.getByRole("menuitemradio", { name: new RegExp(mode) }).click();
}

export async function openLegend(page: Page): Promise<void> {
  const button = page.getByRole("button", { name: "Ouvrir la légende" });
  if (await button.isVisible()) await button.click();
}

export async function enableRuntimeDiagnostics(page: Page): Promise<void> {
  await page.route(/\/config\.js(?:\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace("diagnosticEnabled: false", "diagnosticEnabled: true");
    await route.fulfill({ response, body });
  });
}
