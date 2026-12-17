import { cleanPins } from '../state/fieldUsage';
import { DataView, AppJsonData, EMPTY_COLUMN_MAPPING } from '../types';

const PERSONAL_VIEWS_KEY = 'poortuna-clickhouse-observe:data-views';
const ACTIVE_VIEW_KEY = 'poortuna-clickhouse-observe:active-data-view';

/**
 * One shape for every view, whichever store it came from (hand-written provisioning, plugin
 * settings, local storage): every column key present, a usable timeout or the default.
 */
function normalizeView(view: DataView, origin: DataView['origin']): DataView {
  const timeout = Number(view.queryTimeoutSeconds);
  const out: DataView = { ...view, origin, columns: { ...EMPTY_COLUMN_MAPPING, ...view.columns } };
  if (Number.isFinite(timeout) && timeout > 0) {
    out.queryTimeoutSeconds = timeout;
  } else {
    delete out.queryTimeoutSeconds;
  }
  // Untrusted jsonData (provisioning, hand edits): strings only, de-duplicated, bounded.
  const popular = cleanPins(view.popularFields);
  if (popular.length > 0) {
    out.popularFields = popular;
  } else {
    delete out.popularFields;
  }
  return out;
}

/** One malformed entry must not cost the other views. */
function isView(v: unknown): v is DataView {
  return Boolean(v) && typeof v === 'object' && typeof (v as DataView).id === 'string';
}

function readAll(): DataView[] {
  try {
    const raw = localStorage.getItem(PERSONAL_VIEWS_KEY);
    const stored: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(stored) ? stored.filter(isView).map((v) => normalizeView(v, 'personal')) : [];
  } catch {
    return [];
  }
}

function writeAll(views: DataView[]): void {
  try {
    localStorage.setItem(PERSONAL_VIEWS_KEY, JSON.stringify(views));
  } catch {
    // Storage full or unavailable — silently swallow.
  }
}

export function loadPersonalViews(): DataView[] {
  return readAll();
}

export function savePersonalView(view: Omit<DataView, 'id' | 'createdAt' | 'origin'>): DataView {
  const all = readAll();
  const entry: DataView = {
    ...view,
    id: `dv_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    origin: 'personal',
    createdAt: new Date().toISOString(),
  };
  writeAll([...all, entry]);
  return entry;
}

export function deletePersonalView(id: string): void {
  writeAll(readAll().filter((v) => v.id !== id));
}

/** Update an existing personal view in place, preserving its id/origin/createdAt. */
export function updatePersonalView(id: string, updates: Omit<DataView, 'id' | 'createdAt' | 'origin'>): DataView | null {
  const all = readAll();
  const idx = all.findIndex((v) => v.id === id);
  if (idx === -1) {
    return null;
  }
  const updated: DataView = { ...all[idx], ...updates };
  const next = [...all];
  next[idx] = updated;
  writeAll(next);
  return updated;
}

/** Combined list: shared views first, then personal. */
export function mergeViews(shared: DataView[], personal: DataView[]): DataView[] {
  return [...shared, ...personal];
}

export function getActiveViewId(): string | null {
  try {
    return localStorage.getItem(ACTIVE_VIEW_KEY);
  } catch {
    return null;
  }
}

export function persistActiveViewId(id: string): void {
  try {
    localStorage.setItem(ACTIVE_VIEW_KEY, id);
  } catch {}
}

/**
 * If jsonData has no dataViews but has a legacy sourceConfig, synthesize one shared
 * view from it so existing installs work without reconfiguration.
 * Non-destructive — does not persist; only persisted when admin next saves config.
 */
export function migrateLegacyConfig(jsonData: AppJsonData): DataView[] {
  if (jsonData.dataViews && jsonData.dataViews.length > 0) {
    return jsonData.dataViews.filter(isView).map((v) => normalizeView(v, 'shared'));
  }
  if (!jsonData.sourceConfig?.datasourceUid) {
    return [];
  }
  const sc = jsonData.sourceConfig;
  const view: DataView = {
    ...sc,
    id: 'default',
    name: sc.logsTable || 'Default',
    origin: 'shared',
    createdAt: new Date().toISOString(),
  };
  return [normalizeView(view, 'shared')];
}
