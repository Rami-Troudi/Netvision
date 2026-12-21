import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { getRuntimeConfig } from "../config";
import { useV3MapLayers, V3_LAYERS } from "../radio/useV3MapLayers";
import { cellShortLabel } from "../radio/v3Model";
import { useV3Recommendations } from "../radio/useV3Recommendations";
import { applyTheme } from "../theme";
import { useAppTheme } from "../useAppTheme";
import "../styles/netvision.css";
import { CellList } from "./CellList";
import { CellView } from "./CellView";
import { siteTitle, type NvBasemap } from "./netvisionModel";
import { useHoverLabel, useNetVisionMap } from "./useNetVisionMap";

const BASEMAPS: Array<[NvBasemap, string]> = [["plan", "Plan"], ["satellite", "Satellite"], ["neutral", "Neutre"]];
const BASEMAP_KEY = "netvision:basemap";

function readBasemap(): NvBasemap {
  try {
    const v = localStorage.getItem(BASEMAP_KEY);
    return v === "satellite" || v === "neutral" ? v : "plan";
  } catch {
    return "plan";
  }
}

function cellFromHash(): string | null {
  const match = /^#cell=(.+)$/.exec(window.location.hash);
  return match ? decodeURIComponent(match[1]) : null;
}

/**
 * NetVision: a lean capacity console. Left, a worklist of congested cells or
 * one cell's problem and what to do about it; right, the map. Nothing else.
 */
export function NetVisionApp() {
  const config = useMemo(() => getRuntimeConfig(), []);
  const theme = useAppTheme();
  const [basemap, setBasemap] = useState<NvBasemap>(readBasemap);
  const [selected, setSelected] = useState<string | null>(cellFromHash);
  const mapRef = useRef<HTMLDivElement>(null);
  const map = useNetVisionMap(mapRef, basemap, theme, config.basemapStyleUrl, config.satelliteUrl);
  // Every listed cell goes on the map; the list itself shows 40 at a time.
  const v3 = useV3Recommendations(config.apiUrl, true, selected, 2000);

  useEffect(() => {
    document.title = "NetVision";
  }, []);

  // The selected cell lives in the URL hash, so Back and shared links work.
  useEffect(() => {
    const onHash = () => setSelected(cellFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const select = useCallback((cellKey: string | null) => {
    if (cellKey) window.location.hash = `cell=${encodeURIComponent(cellKey)}`;
    else history.pushState(null, "", window.location.pathname + window.location.search);
    setSelected(cellKey);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && selected && !(e.target instanceof HTMLInputElement)) select(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, select]);

  const chooseBasemap = (mode: NvBasemap) => {
    setBasemap(mode);
    try {
      localStorage.setItem(BASEMAP_KEY, mode);
    } catch {
      // The choice still applies for this visit.
    }
  };

  const detail = v3.detail;
  useEffect(() => {
    if (!map || !detail) return;
    const { longitude, latitude } = detail.config;
    map.easeTo({ center: [longitude, latitude], zoom: Math.max(map.getZoom(), 13), duration: 600 });
  }, [map, detail]);

  // A search zooms the map onto its results.
  const query = v3.filters.q?.trim() ?? "";
  const items = v3.items;
  useEffect(() => {
    if (!map || selected || !query || items.length === 0) return;
    const lons = items.map((i) => i.longitude);
    const lats = items.map((i) => i.latitude);
    map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: 60, maxZoom: 13, duration: 600 });
  }, [map, selected, query, items]);

  // Move focus to the cell title when a cell opens, and back to the list after.
  const side = useRef<HTMLElement>(null);
  const shownCell = useRef(selected);
  useEffect(() => {
    if (shownCell.current === selected) return;
    shownCell.current = selected;
    const target = side.current?.querySelector<HTMLElement>(selected ? "#nv-cell-title" : "#nv-list-title");
    target?.focus({ preventScroll: true });
    side.current?.scrollTo({ top: 0 });
  }, [selected]);

  useV3MapLayers(map, true, v3.items, detail, select, basemap === "neutral" ? "territory" : basemap, theme);

  const byKey = useMemo(() => new Map(v3.items.map((i) => [i.cell_key, i])), [v3.items]);
  const describe = useCallback((id: string) => {
    const it = byKey.get(id);
    if (!it) return null;
    return `${it.priority === "P0" ? "Urgente · " : ""}${siteTitle(it)} · ${cellShortLabel(it.cell_key)}${it.label ? ` — ${it.label}` : ""}`;
  }, [byKey]);
  useHoverLabel(map, V3_LAYERS.points, describe);

  const item = v3.items.find((i) => i.cell_key === selected) ?? null;

  return (
    <div className="nv-app" data-testid="netvision-app">
      <a className="nv-skip" href="#nv-side">Aller à la liste</a>
      <header className="nv-brand">
        <span className="nv-logo" aria-hidden="true" />
        <h1>NetVision</h1>
        <span className="nv-tagline">Capacité radio</span>
        <button type="button" className="nv-icon" onClick={() => applyTheme(theme === "dark" ? "light" : "dark")}
          aria-label={theme === "dark" ? "Passer au thème clair" : "Passer au thème sombre"}>
          <span aria-hidden="true">{theme === "dark" ? "☀" : "☾"}</span>
        </button>
      </header>
      <aside className="nv-side" id="nv-side" ref={side} aria-label="NetVision">
        {v3.summary?.is_synthetic && <p className="nv-banner">Réseau synthétique de démonstration, pas de données Orange.</p>}

        {v3.state === "unavailable" || v3.state === "failed" ? (
          <section className="nv-list" role="alert">
            <h2>{v3.state === "unavailable" ? "Aucune donnée à afficher" : "Service momentanément indisponible"}</h2>
            <p>
              {v3.state === "unavailable"
                ? v3.error ?? "Aucun jeu de données n’est chargé."
                : `Le serveur NetVision ne répond pas (${v3.error ?? "erreur"}). Réessayez dans un instant.`}
            </p>
            <button type="button" className="nv-more" onClick={() => window.location.reload()}>Réessayer</button>
          </section>
        ) : selected ? (
          <CellView apiUrl={config.apiUrl} cellKey={selected} item={item} detail={detail}
            loading={v3.detailState === "loading"}
            missing={v3.detailState === "unavailable" || v3.detailState === "failed"} validation={v3.summary?.engine?.validation ?? null}
            onBack={() => select(null)} onSelect={select} />
        ) : (
          <CellList v3={v3} onSelect={select} />
        )}
      </aside>

      <main className="nv-map-area" aria-label="Carte">
        <div ref={mapRef} className="nv-map" />
        <div className="nv-basemap" role="group" aria-label="Fond de carte">
          {BASEMAPS.map(([mode, label]) => (
            <button key={mode} type="button" aria-pressed={basemap === mode} onClick={() => chooseBasemap(mode)}>{label}</button>
          ))}
        </div>
        <p className="nv-map-legend" aria-hidden="true">
          <span><b className="p0" /> Urgente</span>
          <span><b className="p1" /> Normale</span>
        </p>
      </main>
    </div>
  );
}
