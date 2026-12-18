import { memo } from "react";
import { TUNISIA_GOVERNORATES, TUNISIA_VIEWBOX } from "../assets/tunisiaGeography";
import type { LaunchPhase } from "../launch/launchState";

interface TunisiaCanvasProps {
  phase: LaunchPhase;
  activeCount: number;
}

export const TunisiaCanvas = memo(function TunisiaCanvas({
  phase,
  activeCount,
}: TunisiaCanvasProps) {
  return (
    <div className={`launch-canvas-wrapper phase-${phase}`} aria-hidden="true">
      <svg
        className="launch-tunisia-svg"
        viewBox={TUNISIA_VIEWBOX}
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <linearGradient id="govHighlightGradient" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FF7900" stopOpacity="0.4" />
            <stop offset="100%" stopColor="#FF7900" stopOpacity="0.05" />
          </linearGradient>
          <filter id="canvasGlow" x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow dx="0" dy="0" stdDeviation="4" floodColor="#FF7900" floodOpacity="0.25" />
          </filter>
        </defs>

        <g className="tunisia-governorates">
          {TUNISIA_GOVERNORATES.map((gov, index) => {
            const isActive = index < activeCount;
            return (
              <path
                key={gov.code}
                d={gov.path}
                className={`gov-polygon ${isActive ? "is-active" : ""}`}
                data-code={gov.code}
                data-name={gov.name}
              />
            );
          })}
        </g>
      </svg>
    </div>
  );
});
