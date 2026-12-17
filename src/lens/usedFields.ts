/**
 * Fields a Visualize chart uses that discovery has not listed yet (R11 lens save): the chart (and
 * Save) must not wait for every field to load.
 *
 *  - A Map key's field is fully determined by its column's type (`Map(K, V)`): it is built at once.
 *  - A declared JSON path is determined by the column's `JSON(...)` type: built at once.
 *  - A dynamic JSON path needs its observed type: one bounded single-path lookup (see
 *    buildJsonPathTypeLookupQuery) instead of the column's whole path list.
 *
 * The lens comes from an untrusted URL, so nothing here uses the URL's text as SQL: each candidate
 * string is parsed into (column, key / path), the field is rebuilt by the discovery's own builders
 * and kept only when it re-serialises to exactly that string.
 */
import { FieldModel, parseJsonTypedPaths } from '../sql/fieldModel';
import { jsonPathField, isTypedSubcolumnType } from '../sql/jsonPaths';
import { buildMapKeyField } from '../sql/keys';

export interface PathLookup {
  /** The lens's expression this lookup would confirm. */
  expr: string;
  column: string;
  path: string;
  declared?: string;
}

export interface UsedFields {
  ready: FieldModel[];
  lookups: PathLookup[];
}

function strings(v: unknown, out: Set<string>, depth = 0): void {
  if (typeof v === 'string') {
    if (v.length <= 400) {
      out.add(v);
    }
  } else if (depth < 12 && v && typeof v === 'object') {
    for (const x of Object.values(v)) {
      strings(x, out, depth + 1);
    }
  }
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAP_REF = /^([A-Za-z_][A-Za-z0-9_]*)\['((?:[^'\\]|\\.)*)'\]$/;
const SUFFIX = /\.:(?:([A-Za-z][A-Za-z0-9]*)|`([A-Za-z0-9()]+)`)$/;
const SEG = /^(?:[A-Za-z_][A-Za-z0-9_]*|"(?:[^"\\]|\\.)*")(?:\.(?:[A-Za-z_][A-Za-z0-9_]*|"(?:[^"\\]|\\.)*"))*$/;

/** The dotted path text after `Column.` as plain segments joined by '.', or undefined. */
function unquotePath(rest: string): string | undefined {
  if (!SEG.test(rest)) {
    return undefined;
  }
  const segs = rest.match(/[A-Za-z_][A-Za-z0-9_]*|"(?:[^"\\]|\\.)*"/g) ?? [];
  return segs.map((s) => (s.startsWith('"') ? s.slice(1, -1).replace(/\\(.)/g, '$1') : s)).join('.');
}

export function usedFieldsOf(lens: unknown, fields: FieldModel[]): UsedFields {
  const known = new Set(fields.map((f) => f.sqlExpr));
  const maps = new Map(fields.filter((f) => f.source === 'column' && f.type === 'map').map((f) => [f.name, f]));
  const jsons = new Map(fields.filter((f) => f.source === 'column' && f.type === 'json').map((f) => [f.name, f]));
  if (maps.size === 0 && jsons.size === 0) {
    return { ready: [], lookups: [] };
  }
  const cands = new Set<string>();
  strings(lens, cands);
  const ready: FieldModel[] = [];
  const lookups: PathLookup[] = [];
  for (const s of cands) {
    if (known.has(s)) {
      continue;
    }
    const m = MAP_REF.exec(s);
    if (m && maps.has(m[1])) {
      const f = buildMapKeyField(m[1], { key: m[2].replace(/\\(.)/g, '$1') }, maps.get(m[1])!.rawType);
      if (f.sqlExpr === s) {
        ready.push(f);
      }
      continue;
    }
    const dot = s.indexOf('.');
    const col = dot > 0 ? s.slice(0, dot) : '';
    if (!IDENT.test(col) || !jsons.has(col)) {
      continue;
    }
    const suffix = SUFFIX.exec(s);
    const typed = suffix ? (suffix[1] ?? suffix[2]) : undefined;
    if (typed !== undefined && !isTypedSubcolumnType(typed)) {
      continue;
    }
    const path = unquotePath((suffix ? s.slice(0, suffix.index) : s).slice(dot + 1));
    if (!path) {
      continue;
    }
    const declared = new Map(parseJsonTypedPaths(jsons.get(col)!.rawType ?? '').map((p) => [p.path, p.type])).get(path);
    if (declared) {
      const f = jsonPathField(col, path, declared);
      if (f.sqlExpr === s) {
        ready.push(f);
      }
    } else {
      lookups.push({ expr: s, column: col, path });
    }
  }
  return { ready, lookups };
}

/** The field a lookup's observed type makes, when it is the very expression the lens uses. */
export function lookedUpField(l: PathLookup, type: string | undefined): FieldModel | undefined {
  const f = jsonPathField(l.column, l.path, undefined, type ? [type] : []);
  return f.sqlExpr === l.expr ? f : undefined;
}
