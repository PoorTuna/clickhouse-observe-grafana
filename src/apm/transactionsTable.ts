/**
 * Pure state of the Transactions tab table (APM-TXN-05): which column sorts and in which direction
 * (URL `sortField` / `sortDirection`, as on the Traces list), the page and rows per page (URL
 * `page` / `pageSize`). URL values are untrusted: anything unknown falls back to the default.
 */
import { TransactionGroup } from './contracts/serviceOverview';
import { parsePage, SortDirection } from './tracesTable';

export type TxnSortField = 'name' | 'latency' | 'throughput' | 'failureRate' | 'impact';
export type TxnLatencyAgg = 'avg' | 'p95' | 'p99';

export interface TxnSort {
  field: TxnSortField;
  direction: SortDirection;
}

export const DEFAULT_TXN_SORT: TxnSort = { field: 'impact', direction: 'desc' };
export const TXN_PAGE_SIZES = [10, 25, 50, 100];
export const DEFAULT_TXN_PAGE_SIZE = 10;
export { parsePage };

/** Table column id -> URL sortField. */
export const TXN_SORT_FIELD_OF_COLUMN: Record<string, TxnSortField> = {
  name: 'name',
  avgMs: 'latency',
  tpm: 'throughput',
  failureRate: 'failureRate',
  impact: 'impact',
};

export function txnColumnOfField(field: TxnSortField): string {
  return Object.keys(TXN_SORT_FIELD_OF_COLUMN).find((k) => TXN_SORT_FIELD_OF_COLUMN[k] === field)!;
}

export function parseTxnSort(field: string | undefined, direction: string | undefined): TxnSort {
  if (!field || !Object.values(TXN_SORT_FIELD_OF_COLUMN).includes(field as TxnSortField)) {
    return DEFAULT_TXN_SORT;
  }
  return { field: field as TxnSortField, direction: direction === 'asc' ? 'asc' : 'desc' };
}

export function parseTxnPageSize(raw: string | undefined): number {
  const n = Number(raw);
  return TXN_PAGE_SIZES.includes(n) ? n : DEFAULT_TXN_PAGE_SIZE;
}

export function latencyOf(g: TransactionGroup, agg: TxnLatencyAgg): number | null {
  return agg === 'p95' ? g.p95Ms : agg === 'p99' ? g.p99Ms : g.avgMs;
}

/** Sorted copy; nulls last whatever the direction, ties keep the contract's order (impact descending). */
export function sortTransactions(groups: TransactionGroup[], sort: TxnSort, agg: TxnLatencyAgg): TransactionGroup[] {
  const sign = sort.direction === 'asc' ? 1 : -1;
  const pick = (g: TransactionGroup): string | number | null => {
    switch (sort.field) {
      case 'name':
        return g.name.toLowerCase();
      case 'latency':
        return latencyOf(g, agg);
      case 'throughput':
        return g.tpm;
      case 'failureRate':
        return g.failureRate;
      default:
        return g.impact;
    }
  };
  return [...groups].sort((a, b) => {
    const x = pick(a);
    const y = pick(b);
    if (x === y) {
      return 0;
    }
    if (x === null) {
      return 1;
    }
    if (y === null) {
      return -1;
    }
    return x > y ? sign : -sign;
  });
}
