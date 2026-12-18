import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InspectedFeature } from "../types/overlay";
import { Inspector } from "./Inspector";

const reactTestEnvironment = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT: boolean;
};
reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

async function render(element: React.ReactNode) {
  await act(async () => {
    root.render(element);
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("Inspector Authority and Provenance Semantics", () => {
  it("renders Overture Buildings with modelled_global badge and NEVER with Officiel INS", async () => {
    const buildingFeature: InspectedFeature = {
      id: "overture:2026-08-19.0:0842fe91a0c4",
      title: "Empreinte bâtie",
      featureType: "Empreinte bâtie",
      dataset: "Overture Buildings",
      source: "Overture Buildings — 2026-08-19.0",
      versionDate: "2026-08-19.0",
      authority: "modelled_global",
      geometryStatus: "indicative",
      properties: {
        "Identifiant source": "0842fe91a0c4",
        "Surface au sol": "142 m²",
        "Fournisseur canonique": "Overture Maps Foundation",
        "Jeu de données": "Overture Buildings",
        "Source contributive": "Microsoft ML Buildings",
        "Révision": "overture-buildings-2026-08-19.0",
        "Nature": "Empreinte observée, non cadastrale",
      },
    };

    await render(<Inspector feature={buildingFeature} onClose={vi.fn()} />);

    // Assert the authority badge is Modélisé (source globale)
    const badge = container.querySelector(".status-badge");
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toBe("Modélisé (source globale)");
    expect(badge?.className).toContain("tag-modelled");

    // CRITICAL: Ensure "Officiel INS" is NEVER in the rendered inspector for Overture buildings
    expect(container.textContent).not.toContain("Officiel INS");

    // Verify provenance fields
    expect(container.textContent).toContain("Overture Maps Foundation");
    expect(container.textContent).toContain("Source contributive");
    expect(container.textContent).toContain("Microsoft ML Buildings");
    expect(container.textContent).toContain("non cadastrale");
  });

  it("still renders genuine official INS features with Officiel INS badge", async () => {
    const insFeature: InspectedFeature = {
      id: "TN11",
      title: "Tunis",
      featureType: "Gouvernorat",
      dataset: "INS RGPH 2024",
      source: "Institut National de la Statistique",
      versionDate: "2024",
      authority: "official_tunisia",
      geometryStatus: "authoritative",
      properties: {
        "Population totale (RGPH 2024)": 1056247,
        "Nombre de ménages": 298450,
      },
    };

    await render(<Inspector feature={insFeature} onClose={vi.fn()} />);

    const badge = container.querySelector(".status-badge");
    expect(badge?.textContent).toBe("Officiel INS");
    expect(badge?.className).toContain("tag-authoritative");
  });

  it("renders provisional administrative boundaries with Géométrie provisoire badge", async () => {
    const provisionalFeature: InspectedFeature = {
      id: "TN1111",
      title: "Médina",
      featureType: "Imada",
      dataset: "Découpage administratif provisoire",
      source: "Dérivé OSM / Cartes officielles 2022",
      versionDate: "2022",
      authority: "provisional_derived",
      geometryStatus: "provisional_derived",
      properties: {
        "Code Imada": "1111",
      },
    };

    await render(<Inspector feature={provisionalFeature} onClose={vi.fn()} />);

    const badge = container.querySelector(".status-badge");
    expect(badge?.textContent).toBe("Géométrie provisoire");
    expect(badge?.className).toContain("tag-provisional");
  });
  it("renders synthetic network site with no KPIs and handles null context gracefully", async () => {
    const siteFeature: InspectedFeature = {
      id: "TN-SOU-MOCK-0001",
      title: "Sousse Synthetic Site 0001",
      featureType: "Site synthétique",
      dataset: "Réseau mobile (synthétique)",
      source: "Génération synthétique",
      versionDate: "stage5-network-v1",
      authority: "Smart CapEx (synthétique)",
      geometryStatus: "synthetic",
      coordinates: [10.5495, 35.9022],
      properties: {
        "Identifiant site": "TN-SOU-MOCK-0001",
        "Nom du site": "Sousse Synthetic Site 0001",
        "Réseau": "2G/3G/4G",
        "Longitude": "10.5495° E",
        "Latitude": "35.9023° N",
        "Portée simulée": "1.80 km",
        "Population estimée dans l'emprise": "942 hab.",
        "Surface de l'emprise": "10.2 km²",
        "Densité de population": "93 hab./km²",
        "Part bâtie": "Indisponible",
        "Routes dans l'emprise": "55.0 km",
        "Gouvernorat": "Sousse",
        "Délégation": "Akouda",
        "Classe urbaine": "URBAN",
        "Type de source": "SYNTHÉTIQUE",
      },
    };

    await render(<Inspector feature={siteFeature} onClose={vi.fn()} />);

    expect(container.textContent).toContain("Site synthétique");
    expect(container.textContent).toContain("RÉSEAU");
    expect(container.textContent).toContain("4G LTE");
    expect(container.textContent).toContain("Portée simulée");
    expect(container.textContent).toContain("Population estimée dans l'emprise*");
    expect(container.textContent).toContain("942 hab.");
    expect(container.textContent).toContain("Routes");
    expect(container.textContent).toContain("55.0 km");
    expect(container.textContent).toContain("Sousse");
    expect(container.textContent).toContain("Akouda");

    // Must NOT contain any KPI columns
    const forbidden = ["RSRP", "RSRQ", "SINR", "PRB", "Throughput", "Trafic", "Congestion"];
    for (const term of forbidden) {
      expect(container.textContent).not.toContain(term);
    }
  });

  it("renders 'Indisponible' for missing administrative or context metrics without fallback to Sousse", async () => {
    const siteFeature: InspectedFeature = {
      id: "TN-MOCK-0002",
      title: "Synthetic Site 0002",
      featureType: "Site synthétique",
      dataset: "Réseau mobile (synthétique)",
      source: "Génération synthétique",
      versionDate: "stage5-network-v1",
      authority: "Smart CapEx (synthétique)",
      geometryStatus: "synthetic",
      coordinates: [9.5, 34.0],
      properties: {
        "Identifiant site": "TN-MOCK-0002",
        "Nom du site": "Synthetic Site 0002",
        "Réseau": "2G/3G/4G",
        "Longitude": "9.5000° E",
        "Latitude": "34.0000° N",
        "Portée simulée": "2.00 km",
        "Population estimée dans l'emprise": "Indisponible",
        "Surface de l'emprise": "12.6 km²",
        "Densité de population": "Indisponible",
        "Part bâtie": "Indisponible",
        "Routes dans l'emprise": "Indisponible",
        "Gouvernorat": "Indisponible",
        "Délégation": "Indisponible",
        "Classe urbaine": "RURAL",
        "Type de source": "SYNTHÉTIQUE",
      },
    };

    await render(<Inspector feature={siteFeature} onClose={vi.fn()} />);

    expect(container.textContent).toContain("Indisponible");
    expect(container.textContent).not.toContain("Déferrée (GHSL)");
  });
});
