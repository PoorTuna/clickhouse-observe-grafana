/**
 * "Edit panel in Visualize" in Grafana's command palette (Ctrl+K). Grafana drops plugin items from
 * the panel menu while a dashboard is in edit mode (its panel menu code checks `isEditing`); the
 * command palette has no such rule. From a dashboard page this opens the panel being edited
 * (`editPanel` / `viewPanel` in the URL) or, when none is, Visualize's "Open panel" picker on that
 * dashboard. Visualize reads the saved dashboard, so unsaved edits are not included.
 *
 * The picker request is handed over in session storage plus an event (not the URL), so it works
 * whether Visualize is already open or not and is used exactly once.
 */
import { PLUGIN_BASE_URL } from '../constants';
import { importPanelPath, isDashboardUid, isTimeParam } from './panelSource';

const PICKER_KEY = 'poortuna-clickhouse-observe:open-panel';
export const OPEN_PANEL_EVENT = 'clickhouse-observe:open-panel';

export interface PaletteTarget {
  path: string;
  /** Open the "Open panel" picker on this dashboard ('' = none chosen). */
  picker?: string;
}

export function paletteTarget(href: string, now = Date.now()): PaletteTarget {
  const visualize = `${PLUGIN_BASE_URL}/visualize`;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return { path: visualize, picker: '' };
  }
  const m = /\/d\/([^/?#]+)/.exec(url.pathname);
  const uid = m ? decodeURIComponent(m[1]) : '';
  if (!isDashboardUid(uid)) {
    return { path: visualize, picker: '' };
  }
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  const timeRange = isTimeParam(from) && isTimeParam(to) ? { from: from!, to: to! } : undefined;
  // `panel-3` (scenes keys) or `3`.
  const raw = url.searchParams.get('editPanel') ?? url.searchParams.get('viewPanel') ?? '';
  const panel = /^(?:panel-)?(\d{1,10})$/.exec(raw)?.[1];
  const path = panel ? importPanelPath({ dashboard: { uid }, id: Number(panel), timeRange }, now) : undefined;
  if (path) {
    return { path };
  }
  const qs = timeRange ? `?${new URLSearchParams(timeRange).toString()}` : '';
  return { path: `${visualize}${qs}`, picker: uid };
}

export function requestPicker(uid: string): void {
  try {
    sessionStorage.setItem(PICKER_KEY, uid);
  } catch {}
  window.dispatchEvent(new Event(OPEN_PANEL_EVENT));
}

/** The pending picker request, consumed (undefined = none). */
export function takePickerRequest(): string | undefined {
  try {
    const v = sessionStorage.getItem(PICKER_KEY);
    sessionStorage.removeItem(PICKER_KEY);
    return v ?? undefined;
  } catch {
    return undefined;
  }
}
