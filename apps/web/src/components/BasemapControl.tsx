import { useCallback, useEffect, useRef, useState } from "react";
import type { MapMode, LoadState } from "../types/overlay";
import { IconChevronDown } from "./icons";

interface VisualizationModeControlProps {
  mode: MapMode;
  contextState: LoadState;
  satelliteState: LoadState;
  /** False when the satellite proxy has no imagery (e.g. no ArcGIS token): the option is hidden. */
  satelliteAvailable?: boolean;
  onModeChange: (mode: MapMode) => void;
  isOpen?: boolean;
  onToggle?: () => void;
  onClose?: () => void;
}

export function VisualizationModeControl({
  mode,
  contextState,
  satelliteState,
  satelliteAvailable = true,
  onModeChange,
  isOpen: controlledIsOpen,
  onToggle: controlledOnToggle,
  onClose: controlledOnClose,
}: VisualizationModeControlProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const isOpen = controlledIsOpen !== undefined ? controlledIsOpen : internalOpen;
  const toggle = controlledOnToggle ?? (() => setInternalOpen((prev) => !prev));
  const handleClose = useCallback(() => { if (controlledOnClose) controlledOnClose(); else setInternalOpen(false); }, [controlledOnClose]);
  const containerRef = useRef<HTMLDivElement>(null);

  const activeLabel = mode === "satellite" ? "Satellite" : mode === "territory" ? "Territoire" : "Plan";

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        handleClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, handleClose]);

  return (
    <div className="basemap-dropdown-container" ref={containerRef}>
      <button
        type="button"
        className={`basemap-dropdown-trigger ${isOpen ? "active" : ""}`}
        onClick={toggle}
        aria-expanded={isOpen}
        aria-haspopup="menu"
        aria-label="Sélectionner le fond de carte"
        title="Fond de carte"
      >
        <span className="basemap-current-label">{activeLabel}</span>
        <IconChevronDown size={12} className={`dropdown-chevron ${isOpen ? "rotated" : ""}`} />
      </button>

      {isOpen && (
        <div className="basemap-dropdown-menu" role="menu" aria-label="Fonds de carte disponibles">
          <div className="basemap-menu-header">Fond de carte</div>

          <button
            type="button"
            className={`basemap-option ${mode === "plan" ? "selected" : ""}`}
            role="menuitemradio"
            aria-checked={mode === "plan"}
            onClick={() => {
              onModeChange("plan");
              handleClose();
            }}
          >
            <span className="radio-indicator">{mode === "plan" ? "●" : "○"}</span>
            <span className="option-title">Plan (Vectoriel)</span>
            <span className={`status-dot dot-${contextState}`} title={`État : ${contextState}`} />
          </button>

          <button
            type="button"
            className={`basemap-option ${mode === "territory" ? "selected" : ""}`}
            role="menuitemradio"
            aria-checked={mode === "territory"}
            onClick={() => {
              onModeChange("territory");
              handleClose();
            }}
          >
            <span className="radio-indicator">{mode === "territory" ? "●" : "○"}</span>
            <span className="option-title">Territoire</span>
            <span className="option-subtitle">Fond neutre</span>
          </button>

          {satelliteAvailable && <button
            type="button"
            className={`basemap-option ${mode === "satellite" ? "selected" : ""}`}
            role="menuitemradio"
            aria-checked={mode === "satellite"}
            onClick={() => {
              onModeChange("satellite");
              handleClose();
            }}
          >
            <span className="radio-indicator">{mode === "satellite" ? "●" : "○"}</span>
            <span className="option-title">Satellite (Esri)</span>
            <span className={`status-dot dot-${satelliteState}`} title={`État : ${satelliteState}`} />
          </button>}
        </div>
      )}
    </div>
  );
}

export const BasemapControl = VisualizationModeControl;
