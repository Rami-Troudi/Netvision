import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { AdminUnit } from "../types/admin";
import { adminLevelFr } from "../i18n";
import { IconSearch, IconClose, IconMapPin, IconLayers } from "./icons";
import type { MapMode } from "../types/overlay";
import type { InteractionMode } from "./SpatialToolRail";

interface CommandPaletteProps {
  apiUrl: string;
  isOpen: boolean;
  onClose: () => void;
  onSelectUnit: (unit: AdminUnit | { code: string }) => void;
  onCoordinateFly: (lon: number, lat: number) => void;
  onMessage: (msg: string) => void;
  onToggleLayer?: (id: string) => void;
  onMapModeChange?: (mode: MapMode) => void;
  onToolModeChange?: (mode: InteractionMode) => void;
  onResetWorkspace?: () => void;
  /** Layer ids whose data is not published here; their quick actions are hidden. */
  unavailableLayerIds?: ReadonlySet<string>;
  satelliteAvailable?: boolean;
}

type PaletteAction = {
  id: string;
  type: "action";
  title: string;
  category: "Couche" | "Outil";
  onExecute: () => void;
};

export function CommandPalette({
  apiUrl,
  isOpen,
  onClose,
  onSelectUnit,
  onCoordinateFly,
  onMessage,
  onToggleLayer,
  onMapModeChange,
  onToolModeChange,
  onResetWorkspace,
  unavailableLayerIds,
  satelliteAvailable = true,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [adminResults, setAdminResults] = useState<AdminUnit[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [isSearching, setIsSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const requestSeq = useRef(0);

  // Focus input on open
  useEffect(() => {
    if (isOpen) {
      previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setTimeout(() => inputRef.current?.focus(), 50);
      document.body.classList.add("command-palette-active");
      return () => {
        document.body.classList.remove("command-palette-active");
        previousFocusRef.current?.focus();
      };
    }
  }, [isOpen]);

  // Debounced admin search
  useEffect(() => {
    if (!isOpen || !query.trim() || query.trim().length < 2) {
      return;
    }

    const currentReq = ++requestSeq.current;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`${apiUrl}/v1/admin/search?q=${encodeURIComponent(query.trim())}`);
        if (currentReq !== requestSeq.current) return;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const payload = (await res.json()) as { results: AdminUnit[] };
        if (currentReq !== requestSeq.current) return;
        setAdminResults(payload.results.slice(0, 8));
        setSelectedIndex(0);
      } catch {
        if (currentReq === requestSeq.current) {
          setAdminResults([]);
        }
      } finally {
        if (currentReq === requestSeq.current) setIsSearching(false);
      }
    }, 200);

    return () => clearTimeout(timer);
  }, [apiUrl, isOpen, query]);

  // Preset quick actions
  const allQuickActions: (PaletteAction & { layerId?: string })[] = [
    { id: "layer-pop-raster", type: "action", title: "Population — raster GHS-POP", category: "Couche", layerId: "ghsl-pop-2025", onExecute: () => { onToggleLayer?.("ghsl-pop-2025"); onClose(); } },
    { id: "layer-pop-dots", type: "action", title: "Population — points statistiques", category: "Couche", layerId: "ghsl-pop-dots-2025", onExecute: () => { onToggleLayer?.("ghsl-pop-dots-2025"); onClose(); } },
    { id: "layer-roads", type: "action", title: "Routes — afficher ou masquer", category: "Couche", layerId: "roads", onExecute: () => { onToggleLayer?.("roads"); onClose(); } },
    { id: "mode-plan", type: "action", title: "Fond Plan", category: "Outil", onExecute: () => { onMapModeChange?.("plan"); onClose(); } },
    { id: "mode-territory", type: "action", title: "Fond Territoire", category: "Outil", onExecute: () => { onMapModeChange?.("territory"); onClose(); } },
    { id: "mode-satellite", type: "action", title: "Fond Satellite", category: "Outil", onExecute: () => { onMapModeChange?.("satellite"); onClose(); } },
    { id: "tool-distance", type: "action", title: "Mesurer une distance", category: "Outil", onExecute: () => { onToolModeChange?.("distance"); onClose(); } },
    { id: "tool-area", type: "action", title: "Mesurer une surface", category: "Outil", onExecute: () => { onToolModeChange?.("area"); onClose(); } },
    { id: "tool-buffer", type: "action", title: "Créer un tampon", category: "Outil", onExecute: () => { onToolModeChange?.("buffer"); onClose(); } },
    { id: "workspace-reset", type: "action", title: "Réinitialiser l’espace cartographique", category: "Outil", onExecute: () => { onResetWorkspace?.(); onClose(); } },
  ];

  const quickActions = allQuickActions.filter((action) =>
    !(action.layerId && unavailableLayerIds?.has(action.layerId)) && !(action.id === "mode-satellite" && !satelliteAvailable));

  const filteredActions = query.trim()
    ? quickActions.filter((a) => a.title.toLowerCase().includes(query.toLowerCase()))
    : quickActions;

  // Combine items for keyboard navigation
  const allItems: Array<{ type: "admin"; unit: AdminUnit } | { type: "action"; action: PaletteAction }> = [
    ...adminResults.map((unit) => ({ type: "admin" as const, unit })),
    ...filteredActions.map((action) => ({ type: "action" as const, action })),
  ];

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      onClose();
      return;
    }
    if (e.key === "Tab") {
      const focusable = Array.from(modalRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ) ?? []);
      if (focusable.length === 0) return;
      const currentIndex = focusable.indexOf(document.activeElement as HTMLElement);
      const nextIndex = e.shiftKey
        ? (currentIndex <= 0 ? focusable.length - 1 : currentIndex - 1)
        : (currentIndex >= focusable.length - 1 ? 0 : currentIndex + 1);
      e.preventDefault();
      focusable[nextIndex].focus();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % Math.max(1, allItems.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev - 1 + allItems.length) % Math.max(1, allItems.length));
    } else if (e.key === "Enter") {
      e.preventDefault();
      // Check if coordinate query
      const coordMatch = query.split(",").map((v) => Number(v.trim()));
      if (coordMatch.length === 2 && coordMatch.every(Number.isFinite)) {
        const [lat, lon] = coordMatch;
        if (lat >= 30.0 && lat <= 37.8 && lon >= 7.0 && lon <= 12.0) {
          onCoordinateFly(lon, lat);
          onMessage(`Localisation aux coordonnées [${lat}, ${lon}]`);
          onClose();
          return;
        }
      }

      const selected = allItems[selectedIndex];
      if (selected) {
        if (selected.type === "admin") {
          onSelectUnit(selected.unit);
          onClose();
        } else {
          selected.action.onExecute();
        }
      }
    }
  }

  if (!isOpen) return null;

  return (
    <div className="command-palette-backdrop" onClick={onClose} onKeyDown={handleKeyDown}>
      <div ref={modalRef} className="command-palette-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Recherche et commandes">
        <div className="command-input-wrapper">
          <IconSearch size={18} className="command-search-icon" />
          <input
            ref={inputRef}
            type="text"
            className="command-input"
            value={query}
            onChange={(e) => {
              const nextQuery = e.target.value;
              setQuery(nextQuery);
              if (nextQuery.trim().length < 2) {
                setAdminResults([]);
                setIsSearching(false);
                setSelectedIndex(0);
              } else {
                setIsSearching(true);
              }
            }}
            placeholder="Rechercher un territoire, des coordonnées (lat, lon) ou une vue…"
            aria-label="Recherche et commandes"
          />
          {query && (
            <button type="button" className="command-clear-btn" onClick={() => {
              setQuery("");
              setAdminResults([]);
              setIsSearching(false);
              setSelectedIndex(0);
            }} aria-label="Effacer">
              <IconClose size={14} />
            </button>
          )}
          <span className="command-kbd-badge">ESC</span>
        </div>

        <div className="command-results-scroll">
          {isSearching && (
            <div className="command-loading-indicator">
              <span className="loading-pulse-dot" /> Recherche en cours…
            </div>
          )}

          {adminResults.length > 0 && (
            <div className="command-group">
              <div className="command-group-title">
                <IconMapPin size={12} /> Territoires administratifs
              </div>
              <ul className="command-item-list">
                {adminResults.map((unit, idx) => {
                  const isSelected = selectedIndex === idx;
                  return (
                    <li key={unit.code}>
                      <button
                        type="button"
                        className={`command-item ${isSelected ? "selected" : ""}`}
                        onClick={() => {
                          onSelectUnit(unit);
                          onClose();
                        }}
                        onMouseEnter={() => setSelectedIndex(idx)}
                      >
                        <div className="command-item-main">
                          <span className="command-item-name">{unit.name_fr}</span>
                          {unit.name_ar && <span className="command-item-arabic">{unit.name_ar}</span>}
                        </div>
                        <div className="command-item-meta">
                          <span className={`command-level-tag level-${unit.admin_level}`}>{adminLevelFr(unit.admin_level)}</span>
                          <span className="command-code-tag">{unit.code}</span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {filteredActions.length > 0 && (
            <div className="command-group">
              <div className="command-group-title">
                <IconLayers size={12} /> Actions
              </div>
              <ul className="command-item-list">
                {filteredActions.map((action, idx) => {
                  const globalIdx = adminResults.length + idx;
                  const isSelected = selectedIndex === globalIdx;
                  return (
                    <li key={action.id}>
                      <button
                        type="button"
                        className={`command-item ${isSelected ? "selected" : ""}`}
                        onClick={() => action.onExecute()}
                        onMouseEnter={() => setSelectedIndex(globalIdx)}
                      >
                        <div className="command-item-main">
                          <span className="command-action-icon">❖</span>
                          <span className="command-item-name">{action.title}</span>
                        </div>
                        <span className="command-category-tag">{action.category}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {allItems.length === 0 && !isSearching && query.trim().length > 0 && (
            <div className="command-empty-state">
              <p>Aucun territoire ou commande ne correspond à « <strong>{query}</strong> ».</p>
              <small>Astuce : entrez des coordonnées précises sous la forme <code>36.80, 10.18</code> pour localiser un point.</small>
            </div>
          )}
        </div>

        <div className="command-palette-footer">
          <div className="command-footer-tip">
            <span><kbd>↑</kbd> <kbd>↓</kbd> Naviguer</span>
            <span><kbd>↵</kbd> Sélectionner</span>
            <span><kbd>ESC</kbd> Fermer</span>
          </div>
          <div className="command-footer-brand">
            Smart CapEx · <strong>Orange</strong>
          </div>
        </div>
      </div>
    </div>
  );
}
