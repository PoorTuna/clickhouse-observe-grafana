import { CORE_ALIAS, rowIdKey } from '../sql/queryBuilder';
import { SelectedColumn, SourceConfig } from '../types';
import { isDocumentColumn } from './columns';

type Row = Record<string, unknown>;

/** Columns of `wanted` the loaded rows do not carry yet, or null when one cannot be fetched by
 *  row id (the Document column needs the whole row): the caller re-runs the grid query. */
export function missingColumns(wanted: SelectedColumn[], have: ReadonlySet<string>): SelectedColumn[] | null {
  const missing = wanted.filter((c) => !c.isCore && !have.has(c.id));
  return missing.some((c) => isDocumentColumn(c)) ? null : missing;
}

/**
 * Copies the fetched columns onto the loaded rows (new row objects, same order). Null when any row
 * has no fetched counterpart or its time differs (a merge moved the row between the two queries):
 * the caller re-runs the grid query instead of showing wrong values.
 */
export function mergeColumnRows(config: SourceConfig, rows: Row[], fetched: Row[], columns: SelectedColumn[]): Row[] | null {
  const byId = new Map<string, Row>();
  for (const f of fetched) {
    const key = rowIdKey(config, f);
    if (key) {
      byId.set(key, f);
    }
  }
  const out: Row[] = [];
  for (const row of rows) {
    const key = rowIdKey(config, row);
    const f = key ? byId.get(key) : undefined;
    if (!f || JSON.stringify(f[CORE_ALIAS.timestamp]) !== JSON.stringify(row[CORE_ALIAS.timestamp])) {
      return null;
    }
    const next: Row = { ...row };
    for (const c of columns) {
      next[c.key] = f[c.key];
    }
    out.push(next);
  }
  return out;
}
