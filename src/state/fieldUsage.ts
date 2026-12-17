/**
 * Field usage counts behind the field list's "Popular fields" group (spec DISC-SIDEBAR-01: the
 * group appears once fields are used). A field is "used" when it's added as a column or filtered
 * on from the field list. Per viewer and per table, in localStorage — a convenience, so every
 * read and write tolerates blocked storage.
 */
const STORAGE_KEY = 'clickhouse-observe.fieldUsage';

type UsageStore = Record<string, Record<string, number>>;

function readStore(): UsageStore {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

/** Usage counts for one table (`database.table`), field id → times used. */
export function loadFieldUsage(table: string): Record<string, number> {
  const t = readStore()[table];
  return t && typeof t === 'object' ? t : {};
}

/** Records one use of a field and returns the table's updated counts. `base` is the caller's
 *  current in-memory counts, so counting still works for the page view when storage is blocked. */
export function recordFieldUse(table: string, fieldId: string, base?: Record<string, number>): Record<string, number> {
  const store = readStore();
  const counts = { ...(base ?? store[table] ?? {}) };
  counts[fieldId] = (Number(counts[fieldId]) || 0) + 1;
  store[table] = counts;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Storage blocked — the count still applies for this page view.
  }
  return counts;
}

/** Most-used field ids first (ties by id for a stable order), at most `limit`, considering only
 *  ids `eligible` accepts (filter before the cut, so ineligible ids never take a slot). */
export function popularFieldIds(
  counts: Record<string, number>,
  limit = 5,
  eligible: (id: string) => boolean = () => true
): string[] {
  return Object.entries(counts)
    .filter(([id, n]) => Number(n) > 0 && eligible(id))
    .sort(([a, n], [b, m]) => Number(m) - Number(n) || a.localeCompare(b))
    .slice(0, limit)
    .map(([id]) => id);
}

/** Fields pinned by hand into "Popular fields". Same scope as the usage counts (per viewer and
 *  table, localStorage); pinned ids are listed first and never count against the automatic cap. */
const PINS_KEY = 'clickhouse-observe.fieldPins';
const MAX_PINS = 50;
const MAX_ID_LEN = 300;

/** Untrusted storage: keep only a bounded, de-duplicated list of short strings. */
export function cleanPins(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v === 'string' && v.length > 0 && v.length <= MAX_ID_LEN && !out.includes(v)) {
      out.push(v);
    }
    if (out.length >= MAX_PINS) {
      break;
    }
  }
  return out;
}

function readPinStore(): Record<string, unknown> {
  try {
    const raw = JSON.parse(localStorage.getItem(PINS_KEY) ?? '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

/** Pinned field ids for one table (`database.table`), in pin order. */
export function loadFieldPins(table: string): string[] {
  const store = readPinStore();
  return Object.prototype.hasOwnProperty.call(store, table) ? cleanPins(store[table]) : [];
}

/** Pins or unpins a field and returns the table's updated pins. `base` is the caller's in-memory
 *  list, so pinning still works for the page view when storage is blocked. */
export function toggleFieldPin(table: string, fieldId: string, base?: string[]): string[] {
  const store = readPinStore();
  const current = cleanPins(base ?? store[table]);
  const next = current.includes(fieldId) ? current.filter((id) => id !== fieldId) : cleanPins([...current, fieldId]);
  store[table] = next;
  try {
    localStorage.setItem(PINS_KEY, JSON.stringify(store));
  } catch {
    // Storage blocked — the pin still applies for this page view.
  }
  return next;
}

/** Admin pins first (they are locked), then the viewer's own pins in the order they were pinned. */
export function mergePins(admin: string[], personal: string[]): string[] {
  return cleanPins([...admin, ...personal]);
}

/** Popular ids: pinned first (pin order, only ids `eligible` accepts), then the most-used others
 *  up to `limit` — pins never take an automatic slot. */
export function popularWithPins(
  counts: Record<string, number>,
  pins: string[],
  limit = 5,
  eligible: (id: string) => boolean = () => true,
  /** Ids an explicit unpin dismissed: never auto-promoted (pins still list them). */
  dismissed?: ReadonlySet<string>
): { ids: string[]; pinned: Set<string> } {
  const pinnedIds = pins.filter(eligible);
  const pinned = new Set(pinnedIds);
  const auto = popularFieldIds(counts, limit, (id) => eligible(id) && !pinned.has(id) && !dismissed?.has(id));
  return { ids: [...pinnedIds, ...auto], pinned };
}
