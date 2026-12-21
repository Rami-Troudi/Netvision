import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist", "playwright-report", "test-results", "public/config.js", "config.template.js"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // The NOC console and its worker are plain browser scripts.
    files: ["src/noc/*.js"],
    languageOptions: {
      globals: Object.fromEntries(
        ["window", "document", "console", "localStorage", "self", "Worker", "URL", "Blob", "FileReader", "MutationObserver", "HTMLElement", "HTMLInputElement", "HTMLSelectElement", "HTMLButtonElement", "Event", "ResizeObserver", "TextDecoder", "structuredClone", "AbortController", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame"]
          .map((name) => [name, "readonly"]),
      ),
    },
  },
  {
    files: ["**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks, "react-refresh": reactRefresh },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
    },
  },
);
