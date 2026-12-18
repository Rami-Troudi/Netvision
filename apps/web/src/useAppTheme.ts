import { useSyncExternalStore } from "react";

import { currentTheme, subscribeTheme, type AppTheme } from "./theme";

/** Current light or dark theme, re-rendering when the header toggle changes it. */
export function useAppTheme(): AppTheme {
  return useSyncExternalStore(subscribeTheme, currentTheme, () => "dark");
}
