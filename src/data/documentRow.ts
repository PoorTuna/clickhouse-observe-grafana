/**
 * Rows loaded by a grid query that selected `*` (the Document column is shown) already carry the
 * whole document, so the detail drawer can use them directly instead of fetching the row again.
 * Rows are marked by identity when loaded; a copy (e.g. a column merge) must be re-marked.
 */
import { CORE_ALIAS } from '../sql/queryBuilder';
import { isRowIdAlias } from '../sql/rowId';
import { isConvertedTimestamp } from '../sql/timeExpr';
import { SourceConfig } from '../types';

type Row = Record<string, unknown>;

const FULL_ROWS = new WeakSet<object>();

export function markFullRows(rows: Row[]): void {
  for (const r of rows) {
    FULL_ROWS.add(r);
  }
}

export function isFullRow(row: Row | null | undefined): boolean {
  return !!row && FULL_ROWS.has(row);
}

/**
 * The 'full' projection shape of a grid row loaded with `*`: only the internal aliases the grid
 * adds are dropped (core aliases, row ids), so the drawer's field list, Map / JSON flattening and
 * JSON tab read the same keys a hydrated row has. The converted time alias is part of the full
 * projection too (it is not a real column), so it stays then.
 */
export function fullRowFromGrid(row: Row, config: SourceConfig): Row {
  const keepTime = isConvertedTimestamp(config);
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    if (isRowIdAlias(k)) {
      continue;
    }
    if (k === CORE_ALIAS.timestamp ? !keepTime : (Object.values(CORE_ALIAS) as string[]).includes(k)) {
      continue;
    }
    out[k] = v;
  }
  return out;
}
