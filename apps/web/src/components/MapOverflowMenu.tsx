import { useEffect, useState } from "react";
import { IconCamera, IconCpu, IconMaximize, IconMinimize } from "./icons";

interface MapOverflowMenuProps {
  onMessage: (message: string) => void;
  onExportPng: () => void;
  onOpenDiagnostics?: () => void;
  isOpen: boolean;
  onToggle: () => void;
  onClose: () => void;
}

export function MapOverflowMenu({
  onMessage,
  onExportPng,
  onOpenDiagnostics,
  isOpen,
  onToggle,
  onClose,
}: MapOverflowMenuProps) {
  const [isFullscreen, setIsFullscreen] = useState(Boolean(document.fullscreenElement));

  useEffect(() => {
    const handleFullscreenChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", handleFullscreenChange);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
      onClose();
    } catch {
      onMessage("Mode plein écran indisponible");
    }
  };

  return (
    <div className="map-overflow-container">
      <button
        type="button"
        className={`map-overflow-btn ${isOpen ? "active" : ""}`}
        onClick={onToggle}
        aria-label="Actions cartographiques supplémentaires"
        aria-expanded={isOpen}
        aria-haspopup="menu"
        title="Plus d’actions (⋯)"
      >
        <span aria-hidden="true" className="overflow-dots">⋯</span>
      </button>

      {isOpen && (
        <div className="map-overflow-menu" role="menu" aria-label="Menu d’actions">
          <button
            type="button"
            className="overflow-menu-item"
            role="menuitem"
            onClick={() => {
              onClose();
              onExportPng();
            }}
          >
            <IconCamera size={14} />
            <span>Exporter la carte en PNG</span>
          </button>

          <button
            type="button"
            className="overflow-menu-item"
            role="menuitem"
            onClick={() => void toggleFullscreen()}
          >
            {isFullscreen ? <IconMinimize size={14} /> : <IconMaximize size={14} />}
            <span>{isFullscreen ? "Quitter le plein écran" : "Plein écran"}</span>
          </button>

          {onOpenDiagnostics && (
            <button
              type="button"
              className="overflow-menu-item"
              role="menuitem"
              onClick={() => {
                onClose();
                onOpenDiagnostics();
              }}
            >
              <IconCpu size={14} />
              <span>Diagnostic d’exécution</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
