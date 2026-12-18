import type { MapFilterDescriptor } from "../workspace/filters";
import { activeFilterChips } from "../workspace/filters";

interface GenericFilterPanelProps {
  filters: MapFilterDescriptor[];
  roadsAvailable: boolean;
  activeLayerIds: Set<string>;
  onActivateLayer: (layerId: string) => void;
  onChange: (filters: MapFilterDescriptor[]) => void;
  onDisableAll: () => void;
  onClearActive: () => void;
  onReset: () => void;
}

export function GenericFilterPanel({ filters, roadsAvailable, activeLayerIds, onActivateLayer, onChange, onDisableAll, onClearActive, onReset }: GenericFilterPanelProps) {
  const update = (id: string, patch: Partial<MapFilterDescriptor>) => onChange(filters.map((filter) => filter.id === id ? { ...filter, ...patch } : filter));
  const roads = filters.find((filter) => filter.id === "roads-class");
  const ins = filters.find((filter) => filter.id === "ins-range");
  const chips = activeFilterChips(filters);

  return <div className="generic-filter-stack">
    {chips.length > 0 && <div className="active-filter-chips" aria-label="Filtres actifs">
      {chips.map((chip) => <button key={chip.id} type="button" onClick={() => update(chip.id, { enabled: false })} aria-label={`Retirer ${chip.label}`}>{chip.label}<span aria-hidden="true">×</span></button>)}
    </div>}

    {roads && <fieldset className="filter-card" disabled={!roadsAvailable}>
      <legend>Réseau routier</legend>
      <label className="compare-mode-toggle"><input type="checkbox" checked={roads.enabled} onChange={(event) => update(roads.id, { enabled: event.target.checked })} /><span>Appliquer le filtre de classes</span></label>
      <div className="filter-choice-grid">
        {roads.allowedValues?.map((choice) => {
          const selected = (roads.configuredValue as string[]).includes(choice.value);
          return <label key={choice.value}><input type="checkbox" disabled={!roads.enabled} checked={selected} onChange={(event) => {
            const current = roads.configuredValue as string[];
            update(roads.id, { configuredValue: event.target.checked ? [...current, choice.value] : current.filter((value) => value !== choice.value) });
          }} />{choice.label}</label>;
        })}
      </div>
      {!roadsAvailable && <p className="filter-card-text">Disponible après publication du réseau routier gouverné.</p>}
    </fieldset>}
    {filters.filter((filter) => filter.kind === "categorical" && filter.id !== "roads-class").map((filter) => (
      <fieldset className="filter-card" key={filter.id}>
        <legend>{filter.label}</legend>
        <label className="compare-mode-toggle"><input type="checkbox" checked={filter.enabled} onChange={(event) => {
          if (event.target.checked && !activeLayerIds.has(filter.layerId)) onActivateLayer(filter.layerId);
          update(filter.id, { enabled: event.target.checked });
        }} /><span>Appliquer le filtre</span></label>
        {!activeLayerIds.has(filter.layerId) && <p className="filter-card-text">L’activation du filtre affiche aussi la couche correspondante.</p>}
        <div className="filter-choice-grid">
          {filter.allowedValues?.map((choice) => {
            const selected = (filter.configuredValue as string[]).includes(choice.value);
            return <label key={choice.value}><input type="checkbox" disabled={!filter.enabled} checked={selected} onChange={(event) => {
              const current = filter.configuredValue as string[];
              update(filter.id, { configuredValue: event.target.checked ? [...current, choice.value] : current.filter((value) => value !== choice.value) });
            }} />{choice.label}</label>;
          })}
        </div>
      </fieldset>
    ))}

    {ins && <fieldset className="filter-card">
      <legend>Indicateur INS actif</legend>
      <label className="compare-mode-toggle"><input type="checkbox" checked={ins.enabled} onChange={(event) => update(ins.id, { enabled: event.target.checked })} /><span>Limiter la plage visible</span></label>
      <div className="filter-range-row">
        <label>Minimum<input type="number" value={(ins.configuredValue as [number, number])[0]} onChange={(event) => update(ins.id, { configuredValue: [Number(event.target.value), (ins.configuredValue as [number, number])[1]] })} /></label>
        <label>Maximum<input type="number" value={(ins.configuredValue as [number, number])[1]} onChange={(event) => update(ins.id, { configuredValue: [(ins.configuredValue as [number, number])[0], Number(event.target.value)] })} /></label>
      </div>
    </fieldset>}

    <div className="filter-actions">
      <button type="button" onClick={onDisableAll}>Désactiver tout</button>
      <button type="button" onClick={onClearActive}>Effacer les filtres actifs</button>
      <button type="button" onClick={onReset}>Réinitialiser la configuration</button>
    </div>
  </div>;
}
