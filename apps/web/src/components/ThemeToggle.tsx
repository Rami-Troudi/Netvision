import { useState } from "react";

import { applyTheme, readStoredTheme, type AppTheme } from "../theme";

export function ThemeToggle() {
  const [theme, setTheme] = useState<AppTheme>(() => readStoredTheme());
  const next: AppTheme = theme === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      className="header-icon-button theme-toggle"
      data-testid="theme-toggle"
      aria-label={next === "light" ? "Passer au thème clair" : "Passer au thème sombre"}
      title={next === "light" ? "Thème clair" : "Thème sombre"}
      onClick={() => {
        applyTheme(next);
        setTheme(next);
      }}
    >
      <span aria-hidden="true">{theme === "dark" ? "☀" : "☾"}</span>
    </button>
  );
}
