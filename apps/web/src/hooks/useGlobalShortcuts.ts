import { useEffect } from "react";
import type { MapMode } from "../types/overlay";

export type TransientPanel = "none" | "basemap" | "tools" | "overflow" | "diagnostics";

export interface UseGlobalShortcutsOptions {
  activeTransientPanel: TransientPanel;
  setActiveTransientPanel: (panel: TransientPanel) => void;
  setCommandPaletteOpen: React.Dispatch<React.SetStateAction<boolean>>;
  changeMode: (mode: MapMode) => unknown;
}

/** Cmd/Ctrl+K palette, Escape to close panels, 1/2/3 to switch Plan/Satellite/Territory. */
export function useGlobalShortcuts({ activeTransientPanel, setActiveTransientPanel, setCommandPaletteOpen, changeMode }: UseGlobalShortcutsOptions): void {
  useEffect(() => {
    function handleGlobalKeyDown(e: globalThis.KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
        return;
      }
      const isInput =
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLTextAreaElement;
      if (e.key === "Escape") {
        if (activeTransientPanel !== "none") {
          setActiveTransientPanel("none");
          return;
        }
      }
      if (!isInput && !e.metaKey && !e.ctrlKey) {
        if (e.key === "1") changeMode("plan");
        if (e.key === "2") changeMode("satellite");
        if (e.key === "3") changeMode("territory");
      }
    }
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [activeTransientPanel, changeMode, setActiveTransientPanel, setCommandPaletteOpen]);
}
