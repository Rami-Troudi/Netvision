import { describe, expect, it } from "vitest";

import type { Recommendation } from "../radio/model";
import { AreaIndex, type AdminLevel, type AreaFeature } from "./areaIndex";
import { insideRing, nearest, parseCoordinates, shapeRing } from "./geo";
import { byGain, cellsCsv, compact, summarize, worklist, WORKLIST_DEFAULT, type CellFacts } from "./network";
import { groupBy, metersPerPixel, nearestSiteDistances, wedgeRadius, worstOf } from "./sectors";
import { siteNameInEnglish, toEnglish } from "./translate";

const rec = (action: string | null, users = 0, gb = 0) => ({ action_id: action, family: "OPEX", recovered_users_month: users, recovered_gb_month: gb, reason: "nouveau secteur à 60°" }) as Recommendation;
const cell = (key: string, over: Partial<CellFacts> = {}): CellFacts => ({
  key, site: key.slice(0, 1), siteName: `Site ${key.slice(0, 1)}`, place: "", band: "L800", technology: "4G", lon: 10, lat: 36, load: 50, throughput: 4000, users: 1, cqi: 10,
  congested: false, status: "normal", health: 100, daysCongested: 0, daysObserved: 28, lostUe: 0, lostGb: 0, rec: null, ...over,
});

describe("engine reasons", () => {
  it.each([
    ["Action non applicable : Aucune cellule d’appui disponible.", "Action not applicable: No helper cell is available."],
    ["1 bande(s) du secteur : effet trop faible pour être prédit.", "1 other band of this sector: effect too small to predict."],
    ["Aucune cellule d’appui disponible.", "No helper cell is available."],
  ])("translates %s", (french, english) => expect(toEnglish(french)).toBe(english));

  // One sample of every French text that the API can send to this page:
  // recommender.py, simulator.py, antenna_model.py and routes.py.
  it.each([
    "35 % des utilisateurs vers 2 bande(s) du secteur",
    "décalage de 5 dB : environ 24 % des utilisateurs",
    "-2° de tilt sur TN-MOCK-001842-S2-N3500",
    "TA p90 1200 m pour un site voisin à 600 m : +2° de tilt",
    "TA p90 1200 m pour un site voisin à 600 m : -3 dB de puissance",
    "nouveau secteur à 171°",
    "nouveau site à 255 m devant la cellule",
    "aucune autre action ne suffit : nouveau site à 255 m devant la cellule",
    "décalage de 5 dB : environ 24 % des utilisateurs ; nouveau secteur à 171°",
    "nouvelle porteuse L800 (10 MHz) sur le secteur",
    "35 % des utilisateurs quittent la cellule",
    "répartis entre les autres bandes selon leurs utilisateurs actifs",
    "KPI synthétiques, moyenne de 28 jours à l’heure de pointe",
    "KPI du réseau importé, moyenne de 5 jours à l’heure de pointe",
    "les autres bandes recevraient trop d’utilisateurs.",
    "le modèle radio ne donne presque aucune zone à cette cellule.",
    "aucune cellule en face.",
    "indiquez un downtilt de plus de 0°.",
    "indiquez un uptilt de plus de 0°.",
    "En 5G, le modèle radio suppose un faisceau fixe.",
    "décalage d’environ 3.2 dB vers les voisines",
    "downtilt de 2.5°",
    "uptilt de 2° de B-S1-L1800",
    "puissance -3 dB",
    "B-S1-L1800 passerait au-dessus de 80 % de PRB.",
    "Avec 6 dB de décalage, le modèle radio ne déplace qu’environ 36 % des utilisateurs.",
    "aucune bande 4G à ajouter.",
    "Ajout de bande : 4G uniquement.",
    "Toutes les bandes 4G sont déjà sur le site.",
    "Le site a déjà le nombre maximal de secteurs.",
    "Aucune cellule d’appui disponible.",
    "indiquez un changement de puissance.",
    "la part acceptée ici va de 10 à 70 % des utilisateurs.",
    "la puissance peut monter de 3.0 dB au plus.",
    "trop peu de sites voisins sur cette bande.",
    "aucun emplacement à 350 m ou plus des sites existants.",
    "1 bande(s) du secteur sans KPI : aucun utilisateur ne leur est attribué.",
    "cette cellule n’a pas les KPI nécessaires.",
    "la charge de cette cellule est trop faible.",
    "indiquez la part des utilisateurs à déplacer.",
    "le modèle ne trouve pas d’effet net dans le sens attendu pour cette cellule.",
    "la cellule en face n’utilise pas la même bande.",
    "Plus de puissance attire des utilisateurs : la charge de cette cellule monte. Pour la soulager, baissez la puissance.",
    "Une autre bande du secteur est, ou passerait, au-dessus de 80 % de PRB : l’équilibrage seul ne suffit pas pour ce secteur.",
    "aucune autre bande du secteur n’a les KPI nécessaires.",
    "1 bande(s) du secteur déjà au-dessus de 80 % de PRB : peu de place pour ces utilisateurs, effet non prédit.",
    "2 bande(s) du secteur : effet trop faible pour être prédit.",
    "Aucune mesure pour ce jour.",
    "Action inconnue.",
    "Cellule inconnue.",
  ])("leaves no French in %s", (french) => {
    for (const text of [french, `Action non applicable : ${french}`, `Pas de prédiction : ${french}`]) {
      const english = toEnglish(text);
      expect(english).not.toMatch(/[à-öù-üœ]|\(s\)|\b(?:le|la|les|des?|une?|du|sur|sous|bande|cellule|secteurs?|pour|aucune?|action non)\b/i);
      expect(english).not.toContain(french);
    }
  });

  it("names the synthetic sites in English and leaves real names alone", () => {
    expect(siteNameInEnglish("Site synthétique 001975")).toBe("Synthetic site 001975");
    expect(siteNameInEnglish("Bab Saâdoun")).toBe("Bab Saâdoun");
  });

  it("keeps a text it does not know", () => {
    expect(toEnglish("Raison nouvelle")).toBe("Raison nouvelle");
    expect(toEnglish("Action non applicable : autre")).toBe("Action not applicable: autre");
    expect(toEnglish(null)).toBe("");
  });
});

describe("group of cells", () => {
  const cells = [
    cell("A1", { load: 90, congested: true, status: "congested", health: 40, lostUe: 5, rec: rec("downtilt", 3, 9) }),
    cell("A2", { load: 70, status: "high-load", rec: rec("add_band", 8, 2) }),
    cell("B1", { load: null, throughput: null, cqi: null, status: "no-data", lostUe: 1, rec: rec(null) }),
  ];

  it("averages only the measured cells", () => {
    expect(summarize(cells)).toMatchObject({ cells: 3, sites: 2, observed: 2, congested: 1, highLoad: 1, avgLoad: 80, health: 70, lostUe: 6, gainUe: 11, gainGb: 11, toTreat: 2 });
    expect(summarize([])).toMatchObject({ cells: 0, avgLoad: 0, health: 0 });
  });

  it("ranks by users recovered and leaves out cells without an action", () => {
    expect(worklist(cells, WORKLIST_DEFAULT).map((c) => c.key)).toEqual(["A2", "A1"]);
    expect(worklist(cells, { ...WORKLIST_DEFAULT, action: "downtilt" }).map((c) => c.key)).toEqual(["A1"]);
    expect(worklist(cells, { ...WORKLIST_DEFAULT, show: "all" }).map((c) => c.key)).toEqual(["A2", "A1", "B1"]);
    expect(byGain(cell("X", { rec: rec("downtilt", 1, 5) }), cell("Y", { rec: rec("downtilt", 1, 9) }))).toBeGreaterThan(0);
  });

  it("writes a CSV that a spreadsheet reads safely", () => {
    const csv = cellsCsv([cell("A1", { siteName: '=SUM(1), "x"', rec: rec("downtilt", 1.234, 2) })], "2026-12-01", "Alpha").split("\r\n");
    expect(csv).toHaveLength(2);
    expect(csv[1]).toContain('"\'=SUM(1), ""x"""');
    expect(csv[1]).toContain("Tilt Adjustment,OPEX,1.23,2,new sector at 60°");
  });

  it("shortens figures", () => expect([compact(13_600), compact(2.34), compact(7), compact(1.5e6), compact(null)]).toEqual(["13.6K", "2.3", "7", "1.5M", "--"]));
});

describe("areas", () => {
  // Alpha is 2 degrees wide: Beta on the left holds Delta, Gamma on the right holds Eps.
  const area = (code: string, name: string, level: AdminLevel, parent: string | null, west: number, east: number): AreaFeature => ({
    type: "Feature", properties: { code, name, level, parent, label: [west, 36.5] },
    geometry: { type: "MultiPolygon", coordinates: [[[[west, 36], [east, 36], [east, 37], [west, 37], [west, 36]]]] },
  });
  const index = new AreaIndex([
    area("G1", "Alpha", "governorate", null, 10, 12), area("D1", "Beta", "delegation", "G1", 10, 11), area("D2", "Gamma", "delegation", "G1", 11, 12),
    area("I1", "Delta", "imada", "D1", 10, 11), area("I2", "Eps", "imada", "D2", 11, 12),
  ], [{ id: "A", lon: 10.5, lat: 36.5 }, { id: "B", lon: 12.01, lat: 36.0 }, { id: "C", lon: 13, lat: 36.5 }]);
  const cells = [cell("A1", { congested: true }), cell("A2"), cell("B1"), cell("C1")];

  it("walks the hierarchy", () => {
    expect(index.children(null).map((u) => u.name)).toEqual(["Alpha"]);
    expect(index.children("G1").map((u) => u.name)).toEqual(["Beta", "Gamma"]);
    expect(index.path("I1").map((u) => u.name)).toEqual(["Alpha", "Beta", "Delta"]);
    expect(index.cellsIn("G1", cells).map((c) => c.key)).toEqual(["A1", "A2", "B1"]);
    expect(index.cellsIn("I1", cells)).toHaveLength(2);
  });

  it("gives the congested share per area", () => {
    expect([...index.congestionRates("delegation", cells)]).toEqual([["D1", 50], ["D2", 0]]);
  });

  it("drills down inside the current area only", () => {
    const unit = (code: string) => index.units.get(code)!;
    expect(index.opened([10.5, 36.5], null)).toBe("G1");
    expect(index.opened([10.5, 36.5], unit("G1"))).toBe("D1");
    expect(index.opened([10.5, 36.5], unit("D1"))).toBe("I1");
    expect(index.opened([10.5, 36.5], unit("I1"))).toBe("I1");
    expect(index.opened([10.5, 36.5], unit("D2"))).toBe("D1");
    expect(index.opened([13, 36.5], null)).toBeNull();
  });

  it("puts a site just off the coast in the closest area, and a click there in none", () => {
    expect(index.at([12.01, 36], 0.02)).toEqual(["G1", "D2", "I2"]);
    expect(index.at([12.01, 36])).toEqual([]);
  });

  it("gives the frame and the outline of an area", () => {
    expect(index.box("D2")).toEqual([11, 36, 12, 37]);
    expect(index.focus("D2").map((f) => f.properties?.role)).toEqual(["outside", "area"]);
  });
});

describe("drawn shapes and coordinates", () => {
  const points = [{ id: 1, lon: 10.1, lat: 36.1 }, { id: 2, lon: 10.9, lat: 36.9 }, { id: 3, lon: 12, lat: 36.5 }];

  it("selects what is inside", () => {
    expect(insideRing(points, shapeRing("rectangle", [[10, 36], [11, 37]])!).map((p) => p.id)).toEqual([1, 2]);
    expect(insideRing(points, shapeRing("polygon", [[10, 36], [10.5, 36], [10, 36.5]])!).map((p) => p.id)).toEqual([1]);
    expect(insideRing(points, shapeRing("radius", [[10.1, 36.1], [10.2, 36.1]])!).map((p) => p.id)).toEqual([1]);
    expect(shapeRing("polygon", [[10, 36], [11, 36]])).toBeNull();
    expect(shapeRing("rectangle", [[10, 36], [10, 37]])).toBeNull();
  });

  it("orders the nearest sites", () => expect(nearest(points, [10.8, 36.8], 2).map((p) => p.id)).toEqual([2, 1]));

  it("reads coordinates in either order", () => {
    expect(parseCoordinates("36.8, 10.18")).toEqual([10.18, 36.8]);
    expect(parseCoordinates("10.18 36.8")).toEqual([10.18, 36.8]);
    expect(parseCoordinates("48.85, 2.35")).toBeNull();
    expect(parseCoordinates("site 12")).toBeNull();
  });
});

describe("sector wedges", () => {
  it("lets the worst cell decide", () => {
    expect(worstOf([{ id: 1, congested: false, load: 99 }, { id: 2, congested: true, load: 81 }, { id: 3, congested: false, load: null }])).toMatchObject({ id: 2 });
    expect([...groupBy(["a1", "a2", "b1"], (s) => s[0]).values()].map((g) => g.length)).toEqual([2, 1]);
  });

  it("keeps wedges apart in a dense area and readable at any zoom", () => {
    const distances = nearestSiteDistances(new Map([["A", [10, 36]], ["B", [10.005, 36]], ["C", [11, 36]]]));
    expect(distances.get("A")).toBeCloseTo(450, -1);
    expect(distances.get("C")).toBe(3000);
    expect(wedgeRadius(450, 36, 14)).toBeCloseTo(216, 0);
    expect(wedgeRadius(450, 36, 11) / metersPerPixel(36, 11)).toBeCloseTo(14);
    expect(wedgeRadius(3000, 36, 14) / metersPerPixel(36, 14)).toBeCloseTo(70);
  });
});
