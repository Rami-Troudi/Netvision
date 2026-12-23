import { useEffect, useRef, useState } from "react";

import { fetchCellActions, type NvAction, type NvShareNeeded } from "./v3Actions";

import { formatNumber } from "./radioModel";
import {
  isLearned,
  meanOf,
  runV3Simulation,
  simCellLabel,
  V3_ACTION_LABELS,
  simParam,
  V3_SIM_PARAMS,
  type V3LearnedResult,
  type V3SimResult,
} from "./v3Model";

interface Props {
  apiUrl: string;
  cellKey: string;
  technology: string;
  /** Recommended action first, then the alternatives the engine found feasible. */
  suggested: string[];
}

const ROLE_LABELS: Record<string, string> = {
  target: "Cellule",
  helper: "Appui",
  new: "Nouvelle",
  neighbour: "Voisine",
};

function Strip({ values, threshold = 80, label }: { values: Array<number | null>; threshold?: number; label: string }) {
  return (
    <div className="v3-strip v3-strip-small" role="img" aria-label={label}>
      {values.map((v, i) => (
        <span key={i} className={v !== null && v > threshold ? "congested" : ""} style={{ height: `${Math.max(4, Math.min(100, v ?? 0))}%` }} />
      ))}
      <i className="v3-strip-threshold" style={{ bottom: `${threshold}%` }} />
    </div>
  );
}

function pct(value: number): string {
  return `${Math.round(value * 100)} %`;
}

/** Texte à côté de la part à saisir, pour une cellule 4G au-dessus de 80 % de PRB. */
function shareNeededText(share: NvShareNeeded): string {
  if (share.needed === null) {
    return share.most === null
      ? "Cette action ne peut pas ramener cette cellule sous 80 % de PRB."
      : `Aucune part jusqu’à ${pct(share.most)}, le maximum prédit ici, ne ramène cette cellule sous 80 % de PRB.`;
  }
  const safer = share.safer === null ? "" : ` Plus sûr : ${pct(share.safer)}.`;
  const full = share.sector_full ? " Une autre bande du secteur est, ou passerait, au-dessus de 80 % : l’équilibrage seul ne suffit pas." : "";
  return `Pour passer sous 80 % de PRB, environ ${pct(share.needed)} des utilisateurs doivent partir.${safer} C’est la part nécessaire, pas l’effet d’un réglage.${full}`;
}

/**
 * What-if simulator for one cell: pick an action and its amount, the server
 * re-solves the interference-coupled loads of the surrounding cells for each
 * observed busy hour and re-applies the congestion rule. An ensemble over the
 * uncalibrated coefficients gives how often it ends below the congestion limits.
 */
export function V3Simulator({ apiUrl, cellKey, technology, suggested }: Props) {
  const [offered, setOffered] = useState<NvAction[] | null>(null);
  // Only offer the actions the server says can apply to this cell.
  useEffect(() => {
    const controller = new AbortController();
    fetchCellActions(apiUrl, cellKey, controller.signal, false)
      .then((list) => setOffered(list.filter((a) => a.applicable)))
      .catch(() => undefined);
    return () => controller.abort();
  }, [apiUrl, cellKey]);
  const actions = [...new Set([...suggested, ...Object.keys(V3_SIM_PARAMS)])].filter(
    (a) => (technology === "4G" || a !== "add_band") && (offered === null || offered.some((o) => o.action_id === a)),
  );
  const [picked, setActionId] = useState<string | null>(null);
  const actionId = picked && actions.includes(picked) ? picked : actions[0] ?? "neighbour_offload";
  const [auto, setAuto] = useState(true);
  const [chosenValue, setValue] = useState<number | null>(null);
  const [state, setState] = useState<"idle" | "running" | "done" | "error">("idle");
  const [result, setResult] = useState<V3SimResult | null>(null);
  const [learned, setLearned] = useState<V3LearnedResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const known = offered?.find((a) => a.action_id === actionId);
  const param = simParam(actionId, known?.share_range);
  const share = known?.share_needed ?? null;
  const value = chosenValue ?? share?.needed ?? param?.fallback ?? 0;

  /** Counts the runs and choices: an answer to an older one is not shown. */
  const request = useRef(0);

  const choose = (id: string) => {
    request.current += 1;
    setActionId(id);
    const p = V3_SIM_PARAMS[id];
    setValue(null);
    setAuto(Boolean(p?.auto));
    setResult(null);
    setLearned(null);
    setState("idle");
  };

  const run = () => {
    const current = ++request.current;
    setState("running");
    setError(null);
    const body: Parameters<typeof runV3Simulation>[2] = { action_id: actionId, ensemble: 16 };
    if (param && !(param.auto && auto)) body[param.key] = value;
    runV3Simulation(apiUrl, cellKey, body)
      .then((res) => {
        if (current !== request.current) return;
        setResult(isLearned(res) ? null : res);
        setLearned(isLearned(res) ? res : null);
        setState("done");
      })
      .catch((err: unknown) => {
        if (current !== request.current) return;
        setError(err instanceof Error ? err.message : String(err));
        setState("error");
      });
  };

  const range = learned?.cells.find((c) => c.role === "target")?.prb_after_range;
  const target = result?.cells.find((c) => c.role === "target");
  const ens = result?.ensemble ?? null;
  const shown = param?.unit === "%" ? `${Math.round(value * 100)} %` : `${value > 0 && param?.key === "power_delta_db" ? "+" : ""}${value} ${param?.unit ?? ""}`;

  return (
    <section className="radio-card v3-sim" aria-labelledby="v3-sim-title" data-testid="v3-simulator">
      <h4 id="v3-sim-title">Simulateur d’action</h4>
      <div className="radio-sim-row">
        <select value={actionId} onChange={(e) => choose(e.target.value)} aria-label="Action à simuler">
          {actions.map((a) => (
            <option key={a} value={a}>{suggested.includes(a) ? "★ " : ""}{V3_ACTION_LABELS[a] ?? a}</option>
          ))}
        </select>
        <button type="button" className="radio-primary" onClick={run} disabled={state === "running"}>
          {state === "running" ? "Calcul…" : "Simuler"}
        </button>
      </div>
      {param && (
        <div className="v3-sim-param">
          <label>
            <span>{param.label}</span>
            <strong>{param.auto && auto ? "auto" : shown}</strong>
          </label>
          <input type="range" min={param.min} max={param.max} step={param.step} value={value}
            disabled={param.auto && auto}
            onChange={(e) => setValue(Number(e.target.value))} aria-label={param.label} />
          {share && <p className="radio-footnote">{shareNeededText(share)}</p>}
          {param.auto && (
            <label className="v3-sim-auto">
              <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
              Automatique (viser 65 % PRB sans dépasser 70 % sur les cellules d’appui)
            </label>
          )}
        </div>
      )}
      {state === "error" && <p className="radio-footnote v3-sim-error" role="alert">{error}</p>}
      {learned && (
        <div className="v3-sim-result" data-testid="v3-learned-result">
          <table className="v3-sim-table">
            <thead>
              <tr><th>Cellule</th><th>{!learned.busy_hour ? "PRB moyen, toutes heures" : learned.is_synthetic ? "PRB moyen à l’heure de pointe" : "PRB des 4 heures les plus chargées"}</th></tr>
            </thead>
            <tbody>
              {learned.cells.slice(0, 10).map((c) => (
                <tr key={c.cell_key} className={c.role}>
                  <td><em>{ROLE_LABELS[c.role]}</em> {simCellLabel(c.cell_key)}</td>
                  <td>{formatNumber(c.prb_before, 0)} → {c.prb_after === null && c.prb_after_range ? `${formatNumber(c.prb_after_range[0], 0)} à ${formatNumber(c.prb_after_range[1], 0, "%")}` : formatNumber(c.prb_after, 0, "%")}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {learned.throughput_kbps && learned.active_users && (
            <p className="radio-footnote">
              Débit {formatNumber(learned.throughput_kbps[0] / 1000, 1)} → {formatNumber(learned.throughput_kbps[1] / 1000, 1)} Mbps ·
              utilisateurs actifs {formatNumber(learned.active_users[0], 1)} → {formatNumber(learned.active_users[1], 1)}
            </p>
          )}
          {(learned.warnings ?? []).map((w) => <p key={w} className="radio-footnote v3-sim-warn" role="alert">{w}</p>)}
          {learned.action_id === "neighbour_offload" && <p className="radio-footnote">La charge reçue par les voisines n’est pas prédite.</p>}
          <p className="radio-footnote">
            {learned.validated === false
              ? learned.action_id === "downtilt"
                ? "Estimation non validée : elle vient de la comparaison de secteurs et de modèles radio, pas de changements de tilt mesurés. Une cellule peut s’en écarter beaucoup. "
                : "Non validé : charge en proportion des utilisateurs. Le modèle testé n’est pas installé sur ce serveur. "
              : `Méthode testée sur des cas réels avant/après, erreur moyenne de ${formatNumber(learned.error_points, 1)} points de PRB au test${learned.throughput_error_percent != null ? `, ${formatNumber(learned.throughput_error_percent, 0)} % pour le débit` : ""}${learned.active_error_percent != null ? `, ${formatNumber(learned.active_error_percent, 0)} % pour les utilisateurs actifs` : ""}${learned.helper_error_points != null ? `, ${formatNumber(learned.helper_error_points, 1)} points pour les bandes qui reçoivent les utilisateurs` : ""}. ${range ? `9 cas de test sur 10 finiraient entre ${formatNumber(range[0], 0)} et ${formatNumber(range[1], 0)} %. ` : ""}`}
            Le modèle ne prédit pas {learned.throughput_kbps ? "" : "le débit ni "}les jours congestionnés.
            {learned.notes.length ? ` ${learned.notes.join(" · ")}.` : ""}
          </p>
        </div>
      )}
      {result && target && (
        <div className="v3-sim-result" data-testid="v3-sim-result">
          <div className="radio-tiles radio-tiles-3">
            <div className="radio-tile">
              <strong>{result.target_congested_before} → {result.target_congested_after}</strong>
              <span>Jours congestionnés</span>
            </div>
            <div className="radio-tile">
              <strong>{formatNumber(result.net_users_recovered_month, 1)}</strong>
              <span>UE nets récupérés / mois</span>
            </div>
            <div className="radio-tile">
              <strong>{ens ? pct(ens.p_solved) : "—"}</strong>
              <span>Tirages sous les seuils</span>
            </div>
          </div>
          {ens && (
            <p className="radio-footnote">
              Incertitude ({ens.runs} tirages des coefficients non calibrés) : UE nets {formatNumber(ens.net_users_p10, 1)} à {formatNumber(ens.net_users_p90, 1)},
              PRB moyen après {formatNumber(ens.target_prb_after_p10, 0, "%")} à {formatNumber(ens.target_prb_after_p90, 0, "%")},
              jours congestionnés après {ens.target_days_after_p10} à {ens.target_days_after_p90}.
            </p>
          )}
          {result.helpers_newly_congested.length > 0 && (
            <p className="radio-footnote v3-sim-warn" role="alert">
              Nouvelle congestion chronique sur : {result.helpers_newly_congested.map(simCellLabel).join(", ")}.
            </p>
          )}
          <div className="v3-sim-strips">
            <span>Avant</span><Strip values={target.prb_before} label="PRB avant" />
            <span>Après</span><Strip values={target.prb_after} label="PRB après" />
          </div>
          <table className="v3-sim-table">
            <thead>
              <tr><th>Cellule</th><th>PRB moyen</th><th>Jours congest.</th></tr>
            </thead>
            <tbody>
              {result.cells.slice(0, 10).map((c) => (
                <tr key={c.cell_key} className={c.role}>
                  <td><em>{ROLE_LABELS[c.role]}</em> {simCellLabel(c.cell_key)}</td>
                  <td>{formatNumber(meanOf(c.prb_before), 0)} → {formatNumber(meanOf(c.prb_after), 0, "%")}</td>
                  <td>{c.congested_before} → {c.congested_after}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="radio-footnote">
            Convergence : {result.converged_days}/{result.days.length} jours résolus, {result.max_iterations} itérations au plus,
            résidu {result.max_residual.toExponential(1)} · {result.cluster_cells} cellules dans le voisinage
            {Object.entries(result.params).map(([k, v]) => ` · ${k === "share" ? `charge déplacée ${Math.round(v * 100)} %` : k === "tilt_delta_deg" ? `tilt ${v}°` : `puissance ${v} dB`}`).join("")}
            {result.notes.length ? ` · ${result.notes.join(" · ")}` : ""}.
          </p>
          <p className="radio-footnote">
            Modèle analytique de couplage de charge (SINR, interférences pondérées par la charge, calé sur le CQI et le PRB observés), pas une simulation radio complète.
            {result.is_synthetic ? " Réseau synthétique." : ""}
          </p>
        </div>
      )}
    </section>
  );
}
