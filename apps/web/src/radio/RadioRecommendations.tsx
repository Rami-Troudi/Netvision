import { useState } from "react";

import { compactNumber, formatNumber } from "./radioModel";
import { ACTION_LABELS, HORIZON_LABELS, recommendationsUrl, useRecommendations } from "./recommendationsApi";

interface Props {
  apiUrl: string;
  technology: string;
  selectedCellId: string | null;
  onSelectCell: (cellId: string) => void;
}

const PAGE = 25;

export function RadioRecommendations({ apiUrl, technology, selectedCellId, onSelectCell }: Props) {
  const [priority, setPriority] = useState("");
  const [action, setAction] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const result = useRecommendations(recommendationsUrl(apiUrl, technology, priority, action, limit));

  if (result.state === "absent") return null;
  const list = result.state === "ready" ? result.data : null;
  const excluded = list ? list.assessment.core_limited + list.assessment.coverage_limited : 0;

  return (
    <section className="radio-card" aria-labelledby="radio-reco-title" data-testid="radio-recommendations">
      <h4 id="radio-reco-title">Recommandations {list && <span className="radio-count">{compactNumber(list.total)}</span>}</h4>
      <div className="radio-reco-filters">
        <select value={priority} aria-label="Filtrer par priorité" onChange={(e) => { setPriority(e.target.value); setLimit(PAGE); }}>
          <option value="">Toutes priorités</option>
          <option value="P0">P0 · critique</option>
          <option value="P1">P1 · élevée</option>
          <option value="P2">P2 · modérée</option>
        </select>
        <select value={action} aria-label="Filtrer par action" onChange={(e) => { setAction(e.target.value); setLimit(PAGE); }}>
          <option value="">Toutes actions</option>
          {Object.entries(ACTION_LABELS).map(([id, label]) => {
            const count = list?.by_action.find((a) => a.action === id)?.cells;
            return <option key={id} value={id}>{label}{count ? ` (${count})` : ""}</option>;
          })}
        </select>
      </div>
      {result.state === "failed" && <p className="radio-footnote" role="alert">Les recommandations n’ont pas pu être chargées.</p>}
      {result.state === "loading" && <p className="radio-footnote">Chargement des recommandations…</p>}
      {list && list.items.length === 0 && <p className="radio-footnote">Aucune recommandation pour ces filtres.</p>}
      {list && list.items.length > 0 && (
        <ul className="radio-alerts">
          {list.items.map((item) => (
            <li key={item.cell_key}>
              <button type="button" className={item.cell_key === selectedCellId ? "selected" : ""} onClick={() => onSelectCell(item.cell_key)}>
                <span className="radio-rank">{item.national_rank}</span>
                <span className="radio-alert-name">{item.cell_name ?? item.cell_key}</span>
                <span className="radio-alert-meta">
                  {item.priority} · {item.kind} · {ACTION_LABELS[item.action] ?? item.action} ({HORIZON_LABELS[item.horizon] ?? item.horizon})
                </span>
                <span className="radio-alert-meta">
                  {formatNumber(item.ue_recovered, 1)} UE · {formatNumber(item.gb_recovered_month, 0)} Go/mois{item.governorate ? ` · ${item.governorate}` : ""}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {list && list.total > list.items.length && limit < 500 && (
        <button type="button" className="radio-link-button" onClick={() => setLimit((n) => Math.min(500, n + 50))}>Afficher plus</button>
      )}
      {list && (
        <p className="radio-footnote">
          {compactNumber(list.assessment.chronic)} cellules {technology} en congestion chronique (au moins 5 jours sur 28, {list.assessment.window_start} – {list.assessment.window_end}).
          {excluded > 0 && ` ${excluded} exclues : cause hors capacité radio.`} Classement par utilisateurs puis volume récupérés.
        </p>
      )}
    </section>
  );
}
