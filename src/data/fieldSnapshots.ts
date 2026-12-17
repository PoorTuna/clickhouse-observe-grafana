/**
 * The fields discovered for a table, remembered per browser so the field list shows at once on the
 * next visit while discovery refreshes it (FieldsContext). One storage entry per table (a load
 * parses only its own table), a few tables, bounded in total.
 *
 * Stored compact: a JSON path is a short tuple (the id, name and display name are derived from the
 * column and path), about 5x smaller than the full model, so a table with thousands of paths still
 * fits instead of being skipped. An entry written by an older version (a plain array of models)
 * still loads.
 */
import { FieldModel, FieldType } from '../sql/fieldModel';
import { quoteDottedPath } from '../sql/queryBuilder';

const PREFIX = 'poortuna-clickhouse-observe:fields:';
const INDEX = 'poortuna-clickhouse-observe:fields-index';
const MAX_TABLES = 12;
/** Characters of JSON per table, in the compact form (about 15,000 JSON paths). */
const MAX_CHARS = 1_000_000;
/** Characters of JSON over all tables: the oldest tables are dropped first (a browser keeps ~5 MB per origin). */
const MAX_TOTAL_CHARS = 2_000_000;

/** `[column, path, sqlExpr suffix after the quoted path, type, rawType]` of a source === 'json' field. */
type JsonTuple = [string, string, string, FieldType, string | undefined];

const isField = (f: unknown): f is FieldModel =>
  !!f &&
  typeof f === 'object' &&
  typeof (f as FieldModel).id === 'string' &&
  typeof (f as FieldModel).name === 'string' &&
  typeof (f as FieldModel).displayName === 'string' &&
  typeof (f as FieldModel).sqlExpr === 'string';

function decodeJson(t: JsonTuple): FieldModel {
  const [column, path, suffix, type, rawType] = t;
  return {
    id: `json:${column}:${path}`,
    name: path,
    displayName: `${column}.${path}`,
    sqlExpr: quoteDottedPath(column, path) + suffix,
    type,
    source: 'json',
    jsonColumn: column,
    jsonPath: path,
    ...(rawType !== undefined ? { rawType } : {}),
  };
}

const isTuple = (e: unknown): e is JsonTuple =>
  Array.isArray(e) && e.length === 5 && typeof e[0] === 'string' && typeof e[1] === 'string' && typeof e[2] === 'string' && typeof e[3] === 'string';

const canonical = (f: FieldModel): string => JSON.stringify(Object.entries(f).sort(([a], [b]) => (a < b ? -1 : 1)));

function encode(f: FieldModel): JsonTuple | FieldModel {
  if (f.source === 'json' && f.jsonColumn && f.jsonPath) {
    const base = quoteDottedPath(f.jsonColumn, f.jsonPath);
    if (f.sqlExpr.startsWith(base)) {
      const tuple: JsonTuple = [f.jsonColumn, f.jsonPath, f.sqlExpr.slice(base.length), f.type, f.rawType];
      // Only when decoding gives back exactly this model; anything unusual is stored whole.
      if (canonical(decodeJson(tuple)) === canonical(f)) {
        return tuple;
      }
    }
  }
  return f;
}

/** The compact text of a field list ('' for an empty list). */
export function encodeFieldSnapshot(fields: FieldModel[]): string {
  return fields.length > 0 ? JSON.stringify({ v: 2, f: fields.map(encode) }) : '';
}

/** The fields of a stored entry (compact or the older plain array); undefined when it is not one. */
export function decodeFieldSnapshot(text: string | null): FieldModel[] | undefined {
  const parsed: unknown = JSON.parse(text ?? 'null');
  const raw: unknown[] | undefined = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { f?: unknown }).f)
      ? (parsed as { f: unknown[] }).f
      : undefined;
  if (!raw || raw.length === 0) {
    return undefined;
  }
  const out: FieldModel[] = [];
  for (const e of raw) {
    const f = isTuple(e) ? decodeJson(e) : e;
    if (!isField(f)) {
      return undefined;
    }
    out.push(f);
  }
  return out;
}

function readIndex(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(INDEX) ?? '[]');
    return Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

export function loadFieldSnapshot(key: string): FieldModel[] | undefined {
  try {
    return decodeFieldSnapshot(localStorage.getItem(PREFIX + key));
  } catch {
    return undefined;
  }
}

export function saveFieldSnapshot(key: string, fields: FieldModel[]): void {
  const text = encodeFieldSnapshot(fields);
  if (!text || text.length > MAX_CHARS) {
    return;
  }
  const index = [...readIndex().filter((k) => k !== key), key];
  try {
    for (const old of index.splice(0, Math.max(0, index.length - MAX_TABLES))) {
      localStorage.removeItem(PREFIX + old);
    }
    // Total bound: drop the oldest other tables until this one fits.
    let total = text.length;
    const sizes = new Map(index.filter((k) => k !== key).map((k) => [k, (localStorage.getItem(PREFIX + k) ?? '').length] as const));
    for (const s of sizes.values()) {
      total += s;
    }
    for (const k of [...index]) {
      if (total <= MAX_TOTAL_CHARS || k === key) {
        break;
      }
      total -= sizes.get(k) ?? 0;
      localStorage.removeItem(PREFIX + k);
      index.splice(index.indexOf(k), 1);
    }
    localStorage.setItem(PREFIX + key, text);
    localStorage.setItem(INDEX, JSON.stringify(index));
  } catch {
    // storage full or unavailable: the next visit discovers again
    try {
      localStorage.removeItem(PREFIX + key);
    } catch {}
  }
}
