import { TransactionGroup } from '../contracts/serviceOverview';
import { parseTxnPageSize, parseTxnSort, sortTransactions } from '../transactionsTable';

const g = (name: string, o: Partial<TransactionGroup>): TransactionGroup => ({
  name, avgMs: 1, p95Ms: 1, p99Ms: 1, tpm: 1, failureRate: 0, impact: 1, calls: 1, ...o,
});
const groups = [g('b', { avgMs: 5, p95Ms: 1, failureRate: null, impact: 9 }), g('A', { avgMs: 2, p95Ms: 8, failureRate: 0.5, impact: 3 }), g('c', { avgMs: 9, p95Ms: 4, failureRate: 0.1, impact: 5 })];
const names = (f: string, d: string, agg: 'avg' | 'p95' | 'p99' = 'avg') => sortTransactions(groups, parseTxnSort(f, d), agg).map((x) => x.name);

describe('transactions table state', () => {
  it('falls back to impact desc for unknown sort values', () => {
    expect(parseTxnSort(undefined, undefined)).toEqual({ field: 'impact', direction: 'desc' });
    expect(parseTxnSort('__proto__', 'asc')).toEqual({ field: 'impact', direction: 'desc' });
    expect(parseTxnSort('latency', 'asc')).toEqual({ field: 'latency', direction: 'asc' });
  });

  it('sorts by name, the chosen latency aggregation and failure rate (nulls last)', () => {
    expect(names('name', 'asc')).toEqual(['A', 'b', 'c']);
    expect(names('latency', 'desc')).toEqual(['c', 'b', 'A']);
    expect(names('latency', 'desc', 'p95')).toEqual(['A', 'c', 'b']);
    expect(names('failureRate', 'desc')).toEqual(['A', 'c', 'b']);
    expect(names('failureRate', 'asc')).toEqual(['c', 'A', 'b']);
  });

  it('accepts only the known page sizes', () => {
    expect(parseTxnPageSize('50')).toBe(50);
    expect(parseTxnPageSize('7')).toBe(10);
  });
});
