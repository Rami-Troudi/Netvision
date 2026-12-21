import { useEffect, useState } from "react";

import { meanOf, runV3Simulation, simCellLabel, V3_SIM_PARAMS, type V3SimResult, type V3Validation } from "../radio/v3Model";
import { confidenceText, fetchCellActions, fmt, signed, simVerdict, VERDICT_TEXT, type NvAction } from "./netvisionModel";

function Bars({ values, label }: { values: Array<number | null>; label: string }) {
  return (
    <div className="nv-bars" role="img" aria-label={label}>
      {values.map((v, i) => (
        <span key={i} className={v !== null && v > 80 ? "hot" : ""} style={{ height: `${Math.max(4, Math.min(100, v ?? 0))}%` }} />
      ))}
      <i style={{ bottom: "80%" }} />
    </div>
  );
}

/** Actions where the validation found the model least reliable (about one case in two). */
const LESS_RELIABLE = new Set(["tilt_power", "interband_balancing", "downtilt", "uptilt_facing"]);

const ROLE: Record<string, string> = { target: "Cette cellule", helper: "Reçoit du trafic", new: "Nouvelle cellule", neighbour: "Voisine" };

interface Props {
  apiUrl: string;
  cellKey: string;
  validation: V3Validation | null;
}

/**
 * "What can we do?": the actions that apply to this cell, recommended first.
 * Picking one simulates it right away with automatic settings.
 */
export function ActionPanel({ apiUrl, cellKey, validation }: Props) {
  const [actions, setActions] = useState<NvAction[] | null>(null);
  const [actionsError, setActionsError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [comparing, setComparing] = useState(true);
  const [firstShown, setFirstShown] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [manual, setManual] = useState<number | null>(null);
  const [draft, setDraft] = useState<number | null>(null);
  const [outcome, setOutcome] = useState<{ key: string; result: V3SimResult | null; error: string | null } | null>(null);

  // Fast list first: the chosen action starts simulating at once.
  useEffect(() => {
    const controller = new AbortController();
    fetchCellActions(apiUrl, cellKey, controller.signal, false)
      .then((list) => {
        setActions((current) => current ?? list);
        const first = (list.find((a) => a.recommended && a.applicable) ?? list.find((a) => a.applicable))?.action_id ?? null;
        setChosen(first);
        if (!first) setFirstShown(true);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setComparing(false);
        setActionsError(err instanceof Error ? err.message : String(err));
      });
    return () => controller.abort();
  }, [apiUrl, cellKey]);

  // Side-by-side outcomes take a few seconds: ask for them only once the first
  // result is on screen, so the two computations do not slow each other down.
  useEffect(() => {
    if (!firstShown) return;
    const controller = new AbortController();
    fetchCellActions(apiUrl, cellKey, controller.signal, true)
      .then((full) => {
        setActions(full);
        setComparing(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setComparing(false);
      });
    return () => controller.abort();
  }, [apiUrl, cellKey, firstShown]);

  const param = chosen ? V3_SIM_PARAMS[chosen] ?? null : null;

  useEffect(() => {
    if (!chosen) return;
    const controller = new AbortController();
    const key = `${chosen}|${manual}|${attempt}`;
    const body: Parameters<typeof runV3Simulation>[2] = { action_id: chosen, ensemble: 16 };
    if (param && manual !== null) body[param.key] = manual;
    runV3Simulation(apiUrl, cellKey, body, controller.signal)
      .then((res) => setOutcome({ key, result: res, error: null }))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setOutcome({ key, result: null, error: err instanceof Error ? err.message : String(err) });
      })
      .finally(() => {
        if (!controller.signal.aborted) setFirstShown(true);
      });
    return () => controller.abort();
  }, [apiUrl, cellKey, chosen, manual, param, attempt]);

  const running = chosen !== null && outcome?.key !== `${chosen}|${manual}|${attempt}`;
  // While a new setting is simulated, the previous result of the same action
  // stays on screen (dimmed), so the slider keeps its place and focus.
  const sameAction = outcome?.key.startsWith(`${chosen}|`) ?? false;
  const result = running ? (sameAction ? outcome?.result ?? null : null) : outcome?.result ?? null;
  const error = running ? null : outcome?.error ?? null;

  // Simulate once the slider rests, not on every step of a drag.
  useEffect(() => {
    if (draft === null || draft === manual) return;
    const timer = window.setTimeout(() => setManual(draft), 400);
    return () => window.clearTimeout(timer);
  }, [draft, manual]);

  const pick = (id: string) => {
    setChosen(id);
    setManual(null);
    setDraft(null);
  };

  const rank = (a: NvAction) => (a.recommended ? 2 : 0) + (a.best_simulated ? 1 : 0);
  const usable = [...(actions?.filter((a) => a.applicable) ?? [])].sort((a, b) => rank(b) - rank(a));
  const ruleChoice = actions?.find((a) => a.recommended);
  const advised = actions?.find((a) => a.best_simulated);
  const blocked = actions?.filter((a) => !a.applicable) ?? [];
  const target = result?.cells.find((c) => c.role === "target");
  const verdict = result ? simVerdict(result) : null;
  const check = chosen ? validation?.actions[chosen] : undefined;
  const sliderValue = draft ?? manual ?? (result && param ? result.params[param.key] ?? param.fallback : param?.fallback ?? 0);
  const shownValue = param?.unit === "%" ? `${Math.round(sliderValue * 100)}\u00a0%` : `${param?.key === "power_delta_db" && sliderValue > 0 ? "+" : ""}${sliderValue}\u00a0${param?.unit ?? ""}`;
  const chosenLabel = actions?.find((a) => a.action_id === chosen)?.label;

  return (
    <section className="nv-section" aria-labelledby="nv-actions-title">
      <h3 id="nv-actions-title">Que faire ?</h3>
      {actionsError && !actions && <p className="nv-error" role="alert">Actions indisponibles ({actionsError}).</p>}
      {!actions && !actionsError && <p className="nv-muted">Recherche des actions possibles…</p>}
      {actions && usable.length === 0 && <p className="nv-muted">Aucune action ne s’applique à cette cellule.</p>}
      {usable[0]?.outcome && <p className="nv-muted">Chaque action est simulée sur les {usable[0].outcome.days_before} jours saturés. Choisissez-en une pour le détail.</p>}

      <div className="nv-actions" role="group" aria-label="Action à évaluer">
        {usable.map((a) => (
          <button key={a.action_id} type="button" aria-pressed={chosen === a.action_id} onClick={() => pick(a.action_id)}>
            <span className="nv-action-top">
              <span className="nv-action-name">{a.label}</span>
              <span className="nv-action-tags">
                {a.recommended && <em>Recommandée</em>}
                {a.best_simulated && !a.recommended && <em className="nv-tag-alt">Meilleur résultat simulé</em>}
                <span>{a.family === "OPEX" ? "Réglage" : "Investissement"}</span>
              </span>
            </span>
            {!a.outcome && comparing && <span className="nv-action-outcome">Comparaison en cours…</span>}
            {a.outcome && (
              <span className="nv-action-outcome">
                {a.outcome.days_before} → {a.outcome.days_after} jours saturés · {signed(a.outcome.net_users_month)} utilisateurs · chance de résoudre {confidenceText(a.outcome.p_solved)}
                {a.outcome.newly_congested.length > 0 && <strong> · sature une voisine</strong>}
              </span>
            )}
          </button>
        ))}
      </div>
      {ruleChoice && advised && ruleChoice.action_id !== advised.action_id && (
        <p className="nv-muted">
          La simulation donne un meilleur résultat avec « {advised.label} ».
          {[ruleChoice, advised].some((a) => LESS_RELIABLE.has(a.action_id)) && " À confirmer : le modèle est moins fiable pour les réglages de tilt et l’équilibrage entre bandes."}
        </p>
      )}
      {!comparing && !advised && usable.some((a) => a.outcome) && (
        <p className="nv-muted">
          Aucune action ne règle la saturation de façon sûre : chacune échoue souvent ou sature une voisine. Comparez les chiffres avant de choisir.
        </p>
      )}
      {blocked.length > 0 && (
        <details className="nv-details">
          <summary>Non applicables ici ({blocked.length})</summary>
          <ul className="nv-plain">
            {blocked.map((a) => <li key={a.action_id}><strong>{a.label}</strong> : {a.reason}</li>)}
          </ul>
        </details>
      )}

      {chosen && (
        <div className="nv-result" aria-live="polite" aria-busy={running} data-testid="nv-result">
          {chosenLabel && <h3 className="nv-result-title">Si l’on fait : {chosenLabel}</h3>}
          {running && <p className="nv-muted">Simulation en cours…</p>}
          {error && !running && (
            <p className="nv-error" role="alert">
              Simulation impossible ({error}).{" "}
              <button type="button" className="nv-link" onClick={() => setAttempt(attempt + 1)}>Réessayer</button>
            </p>
          )}
          {result && target && (
            <div className={`nv-result-body${running ? " nv-stale" : ""}`}>
              <p className={`nv-verdict ${verdict}`}>{verdict ? VERDICT_TEXT[verdict] : ""}</p>
              <dl className="nv-figures">
                <div><dt>Jours saturés</dt><dd>{result.target_congested_before} → {result.target_congested_after}</dd></div>
                <div><dt>Utilisateurs récupérés / mois</dt><dd>{signed(result.net_users_recovered_month)}</dd></div>
                <div>
                  <dt>Chance de résoudre</dt>
                  <dd>{result.ensemble ? `${Math.round(result.ensemble.p_solved * 100)} %` : "—"}<small>{confidenceText(result.ensemble?.p_solved)}</small></dd>
                </div>
              </dl>
              {result.helpers_newly_congested.length > 0 && (
                <p className="nv-warn" role="alert">
                  Attention : {result.helpers_newly_congested.length === 1 ? "la cellule" : "les cellules"} {result.helpers_newly_congested.map(simCellLabel).join(", ")} deviendrai{result.helpers_newly_congested.length === 1 ? "t" : "ent"} saturée{result.helpers_newly_congested.length === 1 ? "" : "s"} à son tour.
                </p>
              )}
              <div className="nv-compare">
                <span>Avant</span><Bars values={target.prb_before} label="Charge par jour avant l’action" />
                <span>Après</span><Bars values={target.prb_after} label="Charge par jour après l’action" />
              </div>

              {param && (
                <details className="nv-details">
                  <summary>Ajuster : {param.label.toLowerCase()} {manual === null && draft === null ? `(auto, ${shownValue})` : shownValue}</summary>
                  <input type="range" min={param.min} max={param.max} step={param.step} value={sliderValue}
                    onChange={(e) => setDraft(Number(e.target.value))} aria-label={param.label} />
                  {manual !== null && <button type="button" className="nv-link" onClick={() => { setManual(null); setDraft(null); }}>Revenir au réglage automatique</button>}
                </details>
              )}

              <details className="nv-details">
                <summary>Effet sur les cellules voisines</summary>
                <table className="nv-table">
                  <thead><tr><th>Cellule</th><th>Charge moyenne</th><th>Jours saturés</th></tr></thead>
                  <tbody>
                    {result.cells.slice(0, 8).map((c) => (
                      <tr key={c.cell_key}>
                        <td><span className="nv-muted">{ROLE[c.role]}</span><br />{simCellLabel(c.cell_key)}</td>
                        <td>{fmt(meanOf(c.prb_before), 0)} → {fmt(meanOf(c.prb_after), 0)} %</td>
                        <td>{c.congested_before} → {c.congested_after}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>

              <details className="nv-details">
                <summary>Comment c’est calculé</summary>
                <p>
                  Pour chacun des {result.days.length} jours observés, le modèle recalcule la charge de cette cellule et des {result.cluster_cells - 1} cellules
                  dans un rayon de 9 km, en tenant compte des interférences entre elles. Il est calé sur la charge et la qualité radio mesurées.
                  Le calcul a convergé pour {result.converged_days} jours sur {result.days.length}.
                </p>
                {result.ensemble && (
                  <p>
                    La chance de résoudre vient de {result.ensemble.runs} reprises avec des hypothèses différentes : l’action règle la saturation (moins de 5 jours saturés) dans {Math.round(result.ensemble.p_solved * 100)} % des cas
                    (utilisateurs récupérés entre {fmt(result.ensemble.net_users_p10)} et {fmt(result.ensemble.net_users_p90)}).
                  </p>
                )}
                {check && (
                  <p>
                    Test sur un réseau de contrôle : pour cette action, le modèle prédit correctement si la saturation disparaît dans {Math.round(check.solved_agreement * 100)} % des {check.cases} cas.
                    Ce n’est pas une mesure terrain.
                  </p>
                )}
                {result.is_synthetic && <p>Données synthétiques.</p>}
              </details>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
