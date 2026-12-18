import { useCallback, useEffect, useState } from "react";
import {
  readWorkspace,
  viewSnapshot,
  viewSnapshotsEqual,
  writeWorkspace,
  type MapCameraState,
  type PersistedMapWorkspace,
  type SavedMapView,
  type SavedMapViewSnapshot,
} from "../workspace/persistence";

export interface UseSavedViewsOptions {
  /** Snapshot using the live MapLibre camera (event handlers). */
  captureCurrentView: () => SavedMapViewSnapshot;
  /** Snapshot for a given camera (render-safe). */
  captureViewSnapshot: (camera: MapCameraState) => SavedMapViewSnapshot;
  mapCamera: MapCameraState;
  setMessage: (message: string) => void;
}

/** Locally persisted named views (the "Vues" tab): CRUD and dirty tracking. */
export function useSavedViews({ captureCurrentView, captureViewSnapshot, mapCamera, setMessage }: UseSavedViewsOptions) {
  const [workspace, setWorkspace] = useState<PersistedMapWorkspace>(() => readWorkspace());

  useEffect(() => {
    writeWorkspace(workspace);
  }, [workspace]);

  const activeSavedView = workspace.views.find((view) => view.id === workspace.activeViewId);
  const activeViewDirty = Boolean(activeSavedView && !viewSnapshotsEqual(captureViewSnapshot(mapCamera), viewSnapshot(activeSavedView)));

  const updateWorkspace = useCallback((updater: (current: PersistedMapWorkspace) => PersistedMapWorkspace) => {
    setWorkspace((current) => updater(current));
  }, []);

  const handleSaveView = useCallback((name: string) => {
    const trimmed = name.trim().slice(0, 80);
    if (!trimmed) return;
    const now = new Date().toISOString();
    const view: SavedMapView = {
      ...captureCurrentView(),
      id: crypto.randomUUID(),
      name: trimmed,
      favorite: false,
      createdAt: now,
      updatedAt: now,
    };
    updateWorkspace((current) => ({ ...current, views: [...current.views, view], activeViewId: view.id }));
    setMessage(`Vue « ${view.name} » enregistrée`);
  }, [captureCurrentView, setMessage, updateWorkspace]);

  const handleRenameView = useCallback((viewId: string, name: string) => {
    const trimmed = name.trim().slice(0, 80);
    if (!trimmed) return;
    updateWorkspace((current) => ({
      ...current,
      views: current.views.map((view) => view.id === viewId ? { ...view, name: trimmed, updatedAt: new Date().toISOString() } : view),
    }));
  }, [updateWorkspace]);

  const handleToggleViewFavorite = useCallback((viewId: string) => {
    updateWorkspace((current) => ({
      ...current,
      views: current.views.map((view) => view.id === viewId ? { ...view, favorite: !view.favorite, updatedAt: new Date().toISOString() } : view),
    }));
  }, [updateWorkspace]);

  const handleUpdateView = useCallback((viewId: string) => {
    updateWorkspace((current) => ({
      ...current,
      views: current.views.map((view) => view.id === viewId
        ? { ...view, ...captureCurrentView(), id: view.id, name: view.name, favorite: view.favorite, createdAt: view.createdAt, updatedAt: new Date().toISOString() }
        : view),
      activeViewId: viewId,
    }));
    setMessage("Vue enregistrée mise à jour");
  }, [captureCurrentView, setMessage, updateWorkspace]);

  const handleDeleteView = useCallback((viewId: string) => {
    updateWorkspace((current) => ({
      ...current,
      views: current.views.filter((view) => view.id !== viewId),
      activeViewId: current.activeViewId === viewId ? undefined : current.activeViewId,
    }));
  }, [updateWorkspace]);

  return {
    workspace,
    updateWorkspace,
    activeViewDirty,
    handleSaveView,
    handleRenameView,
    handleToggleViewFavorite,
    handleUpdateView,
    handleDeleteView,
  };
}
