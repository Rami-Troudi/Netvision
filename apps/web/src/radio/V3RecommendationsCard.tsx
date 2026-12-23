import { compactNumber, formatNumber } from "./radioModel";
import { cellShortLabel, V3_ACTION_LABELS, V3_EXCLUSION_LABELS, type V3Filters, type V3Summary } from "./v3Model";
import type { V3Workspace } from "./useV3Recommendations";

interface Props {
  v3: V3Workspace;
  selectedKey: string | null;
  onSelect: (cellKey: string) => void;
}

function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: Array<[T, string]>;
  onChange: (value: T) => void;
}) {
  return (
    <div className="radio-segmented" role="radiogroup" aria-label={label}>
      {options.map(([key, text]) => (
        <button key={key} type="button" role="radio" aria-checked={value === key}
          className={value === key ? "active" : ""} onClick={() => onChange(key)}>
          {text}
        </button>
      ))}
    </div>
  );
}

function SimulatorQuality({ engine }: { engine: V3Summary["engine"] }) {
  const sim = engine?.simulation;
  const val = engine?.validation;
  if (!sim) return null;
  const pc = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v * 100)} %`);
  return (
    <details className="v3-quality" data-testid="v3-sim-quality">
      <summary>
        Simulateur : {compactNumber(sim.solved)} / {compactNumber(sim.runs)} actions sans jour congestionné restant ·
        convergence {compactNumber(sim.days_converged)}/{compactNumber(sim.days_solved)} jours
      </summary>
      <p className="radio-footnote">
        Couplage de charge résolu pour chaque heure chargée ({sim.max_iterations} itérations au plus, résidu &lt; {sim.max_residual.toExponential(0)}).
        {" "}{compactNumber(sim.creates_new_congestion)} actions rendraient une cellule voisine congestionnée.
      </p>
      {val && (
        <>
          <p className="radio-footnote">
            Fiabilité, test sur réseau caché (coefficients tirés au hasard, utilisateurs qui ne basculent pas, demande refoulée) :
            « plus de jour congestionné » bien prédit dans {pc(val.solved_agreement)} des {compactNumber(val.cases)} cas, erreur moyenne de PRB {formatNumber(val.prb_mae_target, 1)} points.
            Ce n’est pas une précision terrain : il faut des mesures avant/après sur de vrais changements.
          </p>
          <table className="v3-sim-table">
            <thead><tr><th>Action</th><th>Cas</th><th>Bien prédit</th><th>Erreur PRB</th></tr></thead>
            <tbody>
              {Object.entries(val.actions).map(([id, a]) => (
                <tr key={id}>
                  <td>{V3_ACTION_LABELS[id] ?? id}</td>
                  <td>{a.cases}</td>
                  <td>{pc(a.solved_agreement)}</td>
                  <td>{formatNumber(a.prb_mae_target, 1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </details>
  );
}

/**
 * Backend congestion and recommendations (NetVision V3 engine): chronic cells,
 * P0/P1, users and GB at stake, and the ranked action list. Independent of the
 * per-period KPI view below it, so it shows even without a KPI publication.
 */
export function V3RecommendationsCard({ v3, selectedKey, onSelect }: Props) {
  if (v3.state === "idle" || v3.state === "loading") {
    return <section className="radio-card"><h4>Recommandations</h4><p className="radio-footnote">Chargement du moteur V3…</p></section>;
  }
  if (v3.state !== "ready" || !v3.summary) {
    return (
      <section className="radio-card" data-testid="v3-unavailable">
        <h4>Recommandations</h4>
        <p className="radio-footnote">{v3.error ?? "Moteur V3 indisponible."}</p>
      </section>
    );
  }
  const s = v3.summary;
  const set = (patch: Partial<V3Filters>) => v3.setFilters({ ...v3.filters, ...patch });
  const recoverableUsers = s.actions.reduce((sum, a) => sum + a.users, 0);
  const excluded = Object.entries(s.excluded);
  return (
    <section className="radio-card v3-card" aria-labelledby="v3-title" data-testid="v3-recommendations">
      <h4 id="v3-title">Recommandations <span className="radio-count">{compactNumber(s.chronic_cells)}</span></h4>
      {s.is_synthetic && <p className="radio-synthetic-badge" role="note">Réseau synthétique · réponses cachées non utilisées</p>}
      <p className="radio-footnote">Heure chargée, du {s.period_start} au {s.period_end}. Congestion chronique : au moins {s.rules.chronic_min_days} jours congestionnés.</p>
      <div className="radio-tiles">
        <div className="radio-tile"><strong>{compactNumber(s.chronic_cells)}</strong><span>Cellules chroniques</span></div>
        <div className="radio-tile"><strong>{compactNumber(s.p0)}</strong><span><i className="radio-swatch" style={{ background: "var(--state-congested)" }} />P0</span></div>
        <div className="radio-tile"><strong>{compactNumber(s.lost_users_month)}</strong><span>UE impactés / mois</span></div>
        <div className="radio-tile"><strong>{compactNumber(recoverableUsers)}</strong><span>UE récupérables / mois</span></div>
      </div>
      <dl className="radio-metrics v3-actions">
        {s.actions.map((a) => (
          <div key={a.action_id}>
            <dt><span className={`radio-badge ${a.family.toLowerCase()}`}>{a.family}</span> {a.label}</dt>
            <dd>{compactNumber(a.cells)}</dd>
          </div>
        ))}
        {excluded.map(([key, count]) => (
          <div key={key}><dt>Exclue · {V3_EXCLUSION_LABELS[key] ?? key}</dt><dd>{compactNumber(count)}</dd></div>
        ))}
      </dl>
      <SimulatorQuality engine={s.engine} />
      <div className="radio-controls v3-filters">
        <Segmented label="Technologie" value={v3.filters.technology} onChange={(technology) => set({ technology })}
          options={[["all", "Tout"], ["4G", "4G"], ["5G", "5G"]]} />
        <Segmented label="Priorité" value={v3.filters.priority} onChange={(priority) => set({ priority })}
          options={[["all", "Tout"], ["P0", "P0"], ["P1", "P1"]]} />
        <Segmented label="Famille" value={v3.filters.family} onChange={(family) => set({ family })}
          options={[["all", "Tout"], ["OPEX", "OPEX"], ["CAPEX", "CAPEX"]]} />
      </div>
      <p className="radio-footnote">{compactNumber(v3.total)} cellules · classées par UE récupérés{v3.listState === "loading" ? " · chargement…" : ""}</p>
      <ol className="radio-alerts v3-list">
        {v3.items.slice(0, 80).map((item) => (
          <li key={item.cell_key}>
            <button type="button" className={item.cell_key === selectedKey ? "selected" : ""} onClick={() => onSelect(item.cell_key)}>
              <span className="radio-swatch" style={{ background: item.priority === "P0" ? "var(--state-congested)" : "var(--state-high-load)" }} />
              <span className="radio-alert-name">#{item.rank ?? "—"} {item.site_name ?? item.site_id} · {cellShortLabel(item.cell_key)}</span>
              <span className="radio-alert-meta">
                {item.priority} · {item.label ?? "—"} · +{formatNumber(item.recovered_users_month, 1)} UE / mois · {item.days_congested}/{item.days_observed} j
                {item.sim_target_days_after != null ? ` · simulé ${item.sim_target_days_after} j après` : ""}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
