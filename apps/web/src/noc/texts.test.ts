// @vitest-environment jsdom
// Every text on the page has its French: the ones given to t() and plural(),
// and the ones of the page markup.
import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { FR } from "./fr";
import { consoleMarkup } from "./markup";

const folders = ["src/noc", "src/noc/page", "src/workspace"];

function usedInCode(): Set<string> {
  const found = new Set<string>();
  const literals = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node)) found.add(node.text);
    else if (ts.isConditionalExpression(node)) [node.whenTrue, node.whenFalse].forEach(literals);
  };
  for (const folder of folders) {
    for (const name of readdirSync(folder).filter((n) => /\.(ts|js)$/.test(n) && !n.includes(".test."))) {
      const file = ts.createSourceFile(name, readFileSync(`${folder}/${name}`, "utf8"), ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
          if (node.expression.text === "t") node.arguments.slice(0, 1).forEach(literals);
          if (node.expression.text === "plural") node.arguments.slice(1, 3).forEach(literals);
        }
        ts.forEachChild(node, visit);
      };
      visit(file);
    }
  }
  return found;
}

function usedInMarkup(): Set<string> {
  const found = new Set<string>();
  const page = new DOMParser().parseFromString(consoleMarkup, "text/html");
  page.querySelectorAll(".icon, .kbd, .language").forEach((el) => el.remove());
  const walker = page.createTreeWalker(page.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) found.add(walker.currentNode.textContent!.trim());
  page.querySelectorAll("*").forEach((el) => ["title", "aria-label", "placeholder", "label"].forEach((name) => found.add(el.getAttribute(name) ?? "")));
  return new Set([...found].filter((text) => /\p{L}{2}/u.test(text)));
}

/** Written the same way in both languages. */
const SAME = new Set(["NetVision", "OPEX", "CAPEX", "CSV", "3D", "2D"]);
const holes = (text: string) => [...new Set(text.match(/\{\d\}/g))].sort().join();

describe("French", () => {
  const used = new Set([...usedInCode(), ...usedInMarkup()].filter((text) => !SAME.has(text)));

  it("has every text of the page", () => expect([...used].filter((text) => !(text in FR))).toEqual([]));
  it("has no text that the page no longer shows", () => expect(Object.keys(FR).filter((text) => !used.has(text))).toEqual([]));
  it("keeps the values of each text", () => expect(Object.entries(FR).filter(([en, fr]) => holes(en) !== holes(fr))).toEqual([]));
});
