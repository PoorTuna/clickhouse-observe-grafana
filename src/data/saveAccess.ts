/**
 * Save permissions for the save dialogs and buttons (Visualize Save, Discover Add to dashboard).
 * Based on what Grafana says the user may edit, so a Viewer with Editor permission on a dashboard
 * or folder can save there (the org role alone blocked them before).
 */
import { useCallback, useEffect, useState } from 'react';
import { errMsg } from '../errMsg';
import { loadSaveAccess, NO_SAVE_ACCESS, SaveAccess } from './dashboards';

/** The top level ("Dashboards") in folder pickers; saved without a folder uid. */
export const ROOT_FOLDER = '__root__';

/** The user's save access, loaded while `active` (undefined until known); `retry` after an error. */
export function useSaveAccess(active = true): { access?: SaveAccess; error?: string; retry: () => void } {
  const [state, setState] = useState<{ access?: SaveAccess; error?: string }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!active) {
      return;
    }
    let cancelled = false;
    loadSaveAccess().then(
      (access) => !cancelled && setState({ access }),
      (e) => !cancelled && setState({ error: errMsg(e) })
    );
    return () => {
      cancelled = true;
    };
  }, [active, attempt]);
  const retry = useCallback(() => {
    setState({});
    setAttempt((n) => n + 1);
  }, []);
  return { ...state, retry };
}

export const canSaveAnywhere = (a: SaveAccess): boolean => a.root || a.folders.length > 0 || a.dashboards.length > 0;
export const canCreateDashboard = (a: SaveAccess): boolean => a.root || a.folders.length > 0;

/** Why nothing can be saved (undefined when something can, or while unknown). */
export function noSaveReason(access?: SaveAccess): string | undefined {
  return access && !canSaveAnywhere(access) ? NO_SAVE_ACCESS : undefined;
}

/** Folders a new dashboard or library panel can go to: the top level first when allowed. */
export function folderOptions(a: SaveAccess): Array<{ label: string; value: string }> {
  return [
    ...(a.root ? [{ label: 'Dashboards (top level)', value: ROOT_FOLDER }] : []),
    ...a.folders.map((f) => ({ label: f.folderTitle ? `${f.folderTitle} / ${f.title}` : f.title, value: f.uid })),
  ];
}

/** The folder uid to save with (undefined = top level). */
export const folderUidOf = (v?: string): string | undefined => (v && v !== ROOT_FOLDER ? v : undefined);

export const dashboardOptions = (a: SaveAccess): Array<{ label: string; value: string }> =>
  a.dashboards.map((h) => ({ label: h.folderTitle ? `${h.folderTitle} / ${h.title}` : h.title, value: h.uid }));
