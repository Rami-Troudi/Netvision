import { FormEvent, KeyboardEvent, useEffect, useRef, useState } from "react";
import type { AdminUnit } from "../types/admin";
import { adminLevelFr } from "../i18n";
import { IconSearch, IconClose, IconCompass } from "./icons";

interface AdminSearchProps {
  apiUrl: string;
  onSelectUnit: (unit: AdminUnit | { code: string }) => void;
  onCoordinateFly: (lon: number, lat: number) => void;
  onMessage: (msg: string) => void;
  onOpenCommandPalette?: () => void;
}

const ADMIN_DATA_MISSING = "Les limites administratives ne sont pas publiées sur ce serveur : recherche par nom indisponible";

function parseCoordinates(query: string): [number, number] | null {
  const parts = query.split(",").map((v) => Number(v.trim()));
  if (parts.length === 2 && parts.every((n) => Number.isFinite(n))) {
    return [parts[0], parts[1]]; // [lat, lon]
  }
  return null;
}

export function AdminSearch({
  apiUrl,
  onSelectUnit,
  onCoordinateFly,
  onMessage,
  onOpenCommandPalette,
}: AdminSearchProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<AdminUnit[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [feedback, setFeedback] = useState("");
  const requestSequence = useRef(0);

  function announce(message: string) {
    setFeedback(message);
    onMessage(message);
  }

  function clearResults() {
    setSearchResults([]);
  }


  function handleWidgetKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Escape") return;
    clearResults();
    setFeedback("Résultats effacés");
  }

  /** An empty answer means nothing on a server where no boundary is loaded at all. */
  async function hasAdminData(): Promise<boolean> {
    try {
      const response = await fetch(`${apiUrl}/v1/admin/search?q=tunis`);
      return !response.ok || ((await response.json()) as { results: AdminUnit[] }).results.length > 0;
    } catch {
      return true;
    }
  }

  async function executeCoordinateSearch(lat: number, lon: number) {
    if (lat < 30.0 || lat > 37.8 || lon < 7.0 || lon > 12.0) {
      announce("Les coordonnées sont en dehors de la zone Smart CapEx Tunisie.");
      return;
    }
    const requestId = ++requestSequence.current;
    setIsSearching(true);

    try {
      const response = await fetch(`${apiUrl}/v1/admin/coordinate?lon=${lon}&lat=${lat}`);
      if (requestId !== requestSequence.current) return;
      if (!response.ok) {
        announce(`Échec de la recherche par coordonnées (${response.status})`);
        return;
      }
      const payload = (await response.json()) as { results: AdminUnit[] };
      if (requestId !== requestSequence.current) return;
      setSearchResults(payload.results);
      if (payload.results.length === 0) {
        if (!(await hasAdminData())) {
          if (requestId !== requestSequence.current) return;
          onCoordinateFly(lon, lat);
          announce(ADMIN_DATA_MISSING);
          return;
        }
        announce("Les coordonnées sont en dehors de la zone Smart CapEx Tunisie.");
        return;
      }
      onCoordinateFly(lon, lat);
      announce(`${payload.results.length} unité(s) administrative(s) trouvée(s)`);
    } catch (err) {
      if (requestId === requestSequence.current) {
        announce(err instanceof Error ? err.message : "Recherche par coordonnées impossible");
      }
    } finally {
      if (requestId === requestSequence.current) setIsSearching(false);
    }
  }

  async function executeAdminSearch(query: string, silent = false) {
    if (!query.trim() || query.trim().length < 2) return;
    const requestId = ++requestSequence.current;
    setIsSearching(true);
    try {
      const response = await fetch(`${apiUrl}/v1/admin/search?q=${encodeURIComponent(query.trim())}`);
      if (requestId !== requestSequence.current) return;
      if (!response.ok) {
        if (silent) return;
        announce(`Échec de la recherche administrative (${response.status})`);
        return;
      }
      const payload = (await response.json()) as { results: AdminUnit[] };
      if (requestId !== requestSequence.current) return;
      setSearchResults(payload.results);
      const missing = payload.results.length === 0 && !(await hasAdminData());
      if (requestId !== requestSequence.current) return;
      const text = missing ? ADMIN_DATA_MISSING : `${payload.results.length} résultat(s) administratif(s)`;
      if (silent) setFeedback(text);
      else announce(text);
    } catch (err) {
      if (requestId === requestSequence.current && !silent) {
        announce(err instanceof Error ? err.message : "Recherche impossible");
      }
    } finally {
      if (requestId === requestSequence.current) setIsSearching(false);
    }
  }

  // Suggest territories while typing; coordinates still need Enter.
  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 2 || parseCoordinates(q)) return;
    const timer = window.setTimeout(() => { void executeAdminSearch(q, true); }, 250);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- executeAdminSearch only reads props stable for the widget's life.
  }, [searchQuery]);

  async function handleUnifiedSubmit(event: FormEvent) {
    event.preventDefault();
    const q = searchQuery.trim();
    if (!q) return;

    const coords = parseCoordinates(q);
    if (coords) {
      await executeCoordinateSearch(coords[0], coords[1]);
    } else {
      await executeAdminSearch(q);
    }
  }


  return (
    <div className="search-widget" aria-label="Recherche géographique" onKeyDown={handleWidgetKeyDown}>
      <form id="admin-search-panel" onSubmit={handleUnifiedSubmit} className="search-form">
        <label htmlFor="admin-search" className="sr-only">Recherche de territoire ou coordonnées</label>
        <div className="search-input-group">
          <div className="input-with-icon">
            {parseCoordinates(searchQuery.trim()) ? <IconCompass size={14} className="input-leading-icon" /> : <IconSearch size={14} className="input-leading-icon" />}
            <input
              id="admin-search"
              aria-label="Recherche administrative ou coordonnées"
              value={searchQuery}
              onChange={(e) => {
                requestSequence.current += 1;
                setSearchQuery(e.target.value);
                setIsSearching(false);
                clearResults();
              }}
              placeholder="Gouvernorat, délégation, imada… ou latitude, longitude"
            />
          </div>
          {onOpenCommandPalette && (
            <button
              type="button"
              className="search-palette-trigger"
              onClick={onOpenCommandPalette}
              title="Ouvrir la palette de commandes (⌘K)"
              aria-label="Palette de commandes"
            >
              <span className="kbd-shortcut">⌘K</span>
            </button>
          )}
          <button type="submit" disabled={isSearching || searchQuery.trim().length < 2}>
            {isSearching ? "…" : "Rechercher"}
          </button>
        </div>
      </form>

      {searchResults.length > 0 && (
        <div className="search-results-container">
          <div className="search-results-header">
            <span>{searchResults.length} résultat(s)</span>
            <button type="button" onClick={clearResults} className="clear-results-btn">
              <IconClose size={12} /> Effacer
            </button>
          </div>
          <ul className="result-list" aria-label="Résultats de recherche">
            {searchResults.map((unit) => (
              <li key={unit.code}>
                <button
                  type="button"
                  onClick={() => {
                    onSelectUnit(unit);
                    clearResults();
                  }}
                >
                  <div className="result-main">
                    <strong>{unit.name_fr}</strong>
                    {unit.name_ar && <span className="arabic-name">{unit.name_ar}</span>}
                  </div>
                  <span className="result-tag">
                    {adminLevelFr(unit.admin_level)} · {unit.code}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <span className="sr-only" role="status" aria-live="polite">
        {feedback}
      </span>
    </div>
  );
}
