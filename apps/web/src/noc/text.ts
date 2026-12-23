// English and French. The page is written in English; `t` gives the French of a
// text when the person chose French, and fr.ts holds the translations.
import { FR } from "./fr";
import { siteNameInEnglish, toEnglish } from "./translate";

export type Language = "en" | "fr";
const KEY = "netvision-language";

function stored(): Language {
  try {
    return localStorage.getItem(KEY) === "fr" ? "fr" : "en";
  } catch {
    return "en";
  }
}

export const language: Language = stored();
export const locale = language === "fr" ? "fr-FR" : "en-US";

/** Puts the values in place of "{0}", "{1}"… */
export const fill = (text: string, ...values: unknown[]): string => text.replace(/\{(\d)\}/g, (_, i: string) => String(values[Number(i)] ?? ""));

/** `t("{0} of {1} days", 3, 27)`. A test checks that every text given here has its French. */
export function t(text: string, ...values: unknown[]): string {
  const shown = language === "fr" ? FR[text] ?? text : text;
  return values.length ? fill(shown, ...values) : shown;
}

/** One text for 1, another for more; {0} is the number. In French 0 takes the singular. */
export const plural = (n: number, one: string, many: string, ...values: unknown[]): string =>
  t(n === 1 || (language === "fr" && n === 0) ? one : many, count(n), ...values);

/** Decimals with the mark of the language: 2.5 or 2,5. */
export const decimal = (value: number, digits = 1): string => (language === "fr" ? value.toFixed(digits).replace(".", ",") : value.toFixed(digits));
export const percent = (value: number, digits = 0): string => `${decimal(value, digits)}${language === "fr" ? "\u00a0" : ""}%`;

/** Whole numbers with the separators of the language. */
export const count = (value: number) => value.toLocaleString(locale);

/** The engine answers in French. */
export const serverText = (text: string | null | undefined): string => (language === "fr" ? text ?? "" : toEnglish(text));
export const siteText = (name: string): string => (language === "fr" ? name : siteNameInEnglish(name));

/** "2026-12-07" -> "7 December 2026". */
export const longDate = (day: string): string =>
  new Date(`${day}T12:00:00`).toLocaleDateString(language === "fr" ? "fr-FR" : "en-GB", { day: "numeric", month: "long", year: "numeric" });

/** Changing the language starts the page again, so that every text and chart follows. */
export function setLanguage(next: Language): void {
  if (next === language) return;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    return;
  }
  window.location.reload();
}

const ATTRIBUTES = ["title", "aria-label", "placeholder", "label"];

/** Puts the texts of the page markup in the language chosen. */
export function translatePage(root: ParentNode): void {
  if (language === "en") return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const text = node.data.trim();
    if (text && FR[text] && !node.parentElement?.closest(".icon, .language")) node.data = node.data.replace(text, () => FR[text]);
  }
  root.querySelectorAll(ATTRIBUTES.map((name) => `[${name}]`).join()).forEach((el) => {
    ATTRIBUTES.forEach((name) => {
      const text = el.getAttribute(name);
      if (text && FR[text] && !el.closest(".language")) el.setAttribute(name, FR[text]);
    });
  });
}
