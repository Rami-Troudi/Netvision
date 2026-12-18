import React, { memo } from "react";
import type { ViewMode2D3D } from "../map/threeD";

export interface ViewModeSwitchProps {
  mode: ViewMode2D3D;
  onChange: (mode: ViewMode2D3D) => void;
  disabled?: boolean;
  className?: string;
}

export const ViewModeSwitch: React.FC<ViewModeSwitchProps> = memo(({
  mode,
  onChange,
  disabled = false,
  className = "",
}) => {
  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      onChange(mode === "2d" ? "3d" : "2d");
    }
  };

  return (
    <div
      className={`view-mode-switch ${className}`}
      role="radiogroup"
      aria-label="Mode d'exploration territoriale (2D ou 3D)"
      tabIndex={0}
      onKeyDown={handleKeyDown}
    >
      <button
        type="button"
        role="radio"
        aria-checked={mode === "2d"}
        disabled={disabled}
        className={`view-mode-btn ${mode === "2d" ? "active" : ""}`}
        onClick={() => onChange("2d")}
        title="Vue plane orthogonale 2D"
      >
        <span className="view-mode-label">2D</span>
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={mode === "3d"}
        disabled={disabled}
        className={`view-mode-btn ${mode === "3d" ? "active" : ""}`}
        onClick={() => onChange("3d")}
        title="Exploration territoriale 3D avec relief; bâti schématique si publié"
      >
        <span className="view-mode-label">3D</span>
      </button>
    </div>
  );
});

ViewModeSwitch.displayName = "ViewModeSwitch";
