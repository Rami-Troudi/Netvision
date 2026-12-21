import { useEffect, useState } from "react";

import type { V3Workspace } from "../radio/useV3Recommendations";
import { cellShortLabel, type V3Filters, type V3Recommendation } from "../radio/v3Model";
import { fmt, placeLine, signed, siteTitle } from "./netvisionModel";

const PAGE = 40;

/** Users recovered by the recommended action, as simulated, with a warning word when it falls short. */
function simulatedGain(item: V3Recommendation): string {
  if (item.sim_net_users_month != null) {
    const note = item.sim_newly_congested?.length ? " · sature une voisine" : (item.sim_target_days_after ?? 0) >= 5 ? " · partiel" : "";
    return `${signed(item.sim_net_users_month)} utilisateurs${note}`;
  }
  return item.recovered_users_month != null ? `+${fmt(item.recovered_users_month)} utilisateurs` : "à étudier";
}

function Choice<T extends string>({ legend, value, options, onChange }: {
  legend: string;
  value: T;
  options: Array<[T, string]>;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="nv-choice">
      <legend>{legend}</legend>
      <div>
        {options.map(([key, text]) => (
          <button key={key} type="button" aria-pressed={value === key} onClick={() => onChange(key)}>
            {text}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

interface Props {
  v3: V3Workspace;
  onSelect: (cellKey: string) => void;
}

/** The worklist: congested cells ranked by users recovered, with search and two filters. */
export function CellList({ v3, onSelect }: Props) {
  const { summary, filters, setFilters, items, total, listState } = v3;
  const [query, setQuery] = useState(filters.q ?? "");
  const [shown, setShown] = useState(PAGE);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if ((filters.q ?? "") !== query) {
        setFilters({ ...filters, q: query });
        setShown(PAGE);
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [query, filters, setFilters]);

  const update = (patch: Partial<V3Filters>) => {
    setFilters({ ...filters, ...patch });
    setShown(PAGE);
  };

  return (
    <section className="nv-list" aria-labelledby="nv-list-title">
      {summary && (
        <dl className="nv-summary">
          <div><dt>Cellules en congestion chronique</dt><dd>{fmt(summary.chronic_cells, 0)}</dd></div>
          <div><dt>Urgentes (P0)</dt><dd>{fmt(summary.p0, 0)}</dd></div>
          <div><dt>Utilisateurs gênés / mois</dt><dd>{fmt(summary.lost_users_month, 0)}</dd></div>
        </dl>
      )}

      <h2 id="nv-list-title" tabIndex={-1}>Cellules à traiter</h2>
      <label className="nv-search">
        <span>Rechercher un site ou une ville</span>
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Ex. Ariana, 000139" />
      </label>
      <div className="nv-filters">
        <Choice legend="Réseau" value={filters.technology} onChange={(technology) => update({ technology })}
          options={[["all", "Tous"], ["4G", "4G"], ["5G", "5G"]]} />
        <Choice legend="Priorité" value={filters.priority} onChange={(priority) => update({ priority })}
          options={[["all", "Toutes"], ["P0", "Urgente"], ["P1", "Normale"]]} />
      </div>

      <p className="nv-count" aria-live="polite">
        {listState === "loading" ? "Chargement…" : `${fmt(Math.min(shown, items.length), 0)} sur ${fmt(total, 0)} cellules, les plus utiles d’abord`}
      </p>

      {listState !== "loading" && items.length === 0 && <p className="nv-empty">Aucune cellule ne correspond.</p>}

      <ol className="nv-rows">
        {items.slice(0, shown).map((item) => (
          <li key={item.cell_key}>
            <button type="button" onClick={() => onSelect(item.cell_key)}>
              <span className={`nv-prio ${item.priority === "P0" ? "p0" : "p1"}`}>{item.priority === "P0" ? "Urgente" : "Normale"}</span>
              <span className="nv-row-main">
                <strong>{siteTitle(item)}</strong>
                <span>{[cellShortLabel(item.cell_key), placeLine(item)].filter(Boolean).join(" · ")}</span>
              </span>
              <span className="nv-row-action">
                <span>{item.label ?? "—"}</span>
                <strong>{simulatedGain(item)}</strong>
              </span>
            </button>
          </li>
        ))}
      </ol>
      {shown < items.length && (
        <button type="button" className="nv-more" onClick={() => setShown(shown + PAGE)}>Afficher plus</button>
      )}
    </section>
  );
}
