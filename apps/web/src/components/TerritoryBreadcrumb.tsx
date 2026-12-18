import type { AdminDetail } from "../types/admin";

export interface TerritoryBreadcrumbProps {
  selectedAdminUnit: AdminDetail | null;
  /** Return to the national view and clear the territorial focus. */
  onReset: () => void;
  onSelectUnit: (unit: { code: string }) => void;
}

/** Tunisie › ancestors › selected unit navigation in the floating header. */
export function TerritoryBreadcrumb({ selectedAdminUnit, onReset, onSelectUnit }: TerritoryBreadcrumbProps) {
  return (
    <div className="breadcrumb-container" role="navigation" aria-label="Fil d'Ariane territorial">
      <button
        type="button"
        className={`breadcrumb-crumb-btn ${!selectedAdminUnit ? "active" : ""}`}
        onClick={onReset}
      >
        Tunisie
      </button>
      {(selectedAdminUnit?.ancestors ?? []).map((ancestor) => (
        <span key={ancestor.code}>
          <span className="breadcrumb-sep">›</span>
          <button
            type="button"
            className="breadcrumb-crumb-btn"
            onClick={() => onSelectUnit({ code: ancestor.code })}
          >
            {ancestor.name_fr}
          </button>
        </span>
      ))}
      {selectedAdminUnit && (
        <>
          <span className="breadcrumb-sep">›</span>
          <span className="breadcrumb-crumb-btn active">{selectedAdminUnit.name_fr}</span>
        </>
      )}
    </div>
  );
}
