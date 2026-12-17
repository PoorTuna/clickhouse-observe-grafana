/**
 * The Databases list's client-side state: sort (total time, HyperDX's "top time consuming", or
 * most frequent), system / namespace filters and the page, all read from the URL.
 */
import { DbQueryRow } from './contracts/databases';

export type DbSort = 'time' | 'calls';
export const DEFAULT_DB_SORT: DbSort = 'time';
export const DB_PAGE_SIZE = 25;
/** Share of a middle-truncated statement taken from its start. */
const HEAD_SHARE = 0.6;

export const DB_SORTS: Array<{ value: DbSort; label: string; description: string }> = [
  { value: 'time', label: 'Most time consuming', description: 'Queries by total time spent in them' },
  { value: 'calls', label: 'Most frequent', description: 'Queries by number of calls' },
];

export interface DbListState {
  sort: DbSort;
  system?: string;
  namespace?: string;
  /** 0-based. */
  page: number;
}

export function parseSort(value: string | undefined): DbSort {
  return value === 'calls' ? 'calls' : DEFAULT_DB_SORT;
}

export function filterAndSort(
  rows: DbQueryRow[],
  state: Pick<DbListState, 'sort' | 'system' | 'namespace'>
): DbQueryRow[] {
  const key = state.sort === 'calls' ? 'calls' : 'totalMs';
  return rows
    .filter(
      (r) => (!state.system || r.system === state.system) && (!state.namespace || r.namespace === state.namespace)
    )
    .sort((a, b) => b[key] - a[key]);
}

/** The requested page, clamped to the rows that exist (a stale `page` after a filter shows the last one). */
export function pageOf<T>(rows: T[], page: number, size = DB_PAGE_SIZE): { rows: T[]; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const clamped = Math.min(Math.max(0, Number.isFinite(page) ? page : 0), pages - 1);
  return { rows: rows.slice(clamped * size, (clamped + 1) * size), page: clamped, pages };
}

/**
 * One line of at most `max` characters; a longer statement keeps its head and its tail (the part
 * that tells similar statements apart, e.g. the end of an INSERT) around an ellipsis.
 */
export function truncateMiddle(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) {
    return flat;
  }
  const head = Math.ceil((max - 1) * HEAD_SHARE);
  const tail = max - 1 - head;
  return `${flat.slice(0, head)}…${flat.slice(flat.length - tail)}`;
}

/** Distinct values of a column, for a filter's options. */
export function distinct(rows: DbQueryRow[], pick: (r: DbQueryRow) => string): string[] {
  return [...new Set(rows.map(pick).filter(Boolean))].sort();
}
