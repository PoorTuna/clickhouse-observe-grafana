import { TraceGroup } from '../contracts/traces';
import { exploreColumns } from '../tracesHandoff';
import { parsePage, parsePageSize, parseTraceSort, runtimeBadge, runtimeOf, sortTraceGroups } from '../tracesTable';
import { formatThroughput } from '../format';

const g = (service: string, name: string, avgMs: number | null, tpm: number, impact: number): TraceGroup => ({
  service,
  name,
  transactionType: 'request',
  language: '',
  runtime: '',
  avgMs,
  tpm,
  failureRate: 0,
  impact,
  traces: 1,
});
const groups = [g('b', 'GET /', 10, 5, 20), g('a', 'POST /x', null, 0.05, 100), g('c', 'sync', 300, 1, 0)];

describe('traces table state', () => {
  it('defaults to impact descending and ignores unknown URL values', () => {
    expect(parseTraceSort(undefined, undefined)).toEqual({ field: 'impact', direction: 'desc' });
    expect(parseTraceSort('bogus', 'asc')).toEqual({ field: 'impact', direction: 'desc' });
    expect(parseTraceSort('__proto__', 'asc')).toEqual({ field: 'impact', direction: 'desc' });
    expect(parseTraceSort('transactionsPerMinute', 'asc')).toEqual({ field: 'transactionsPerMinute', direction: 'asc' });
  });

  it('sorts every column in both directions, nulls last when descending', () => {
    const names = (f: string, d: string) => sortTraceGroups(groups, parseTraceSort(f, d)).map((x) => x.name);
    expect(names('impact', 'desc')).toEqual(['POST /x', 'GET /', 'sync']);
    expect(names('transactionName', 'asc')).toEqual(['GET /', 'POST /x', 'sync']);
    expect(names('serviceName', 'desc')).toEqual(['sync', 'GET /', 'POST /x']);
    expect(names('averageResponseTime', 'desc')).toEqual(['sync', 'GET /', 'POST /x']);
    expect(names('transactionsPerMinute', 'asc')).toEqual(['POST /x', 'sync', 'GET /']);
  });

  it('clamps page and page size', () => {
    expect(parsePageSize('50')).toBe(50);
    expect(parsePageSize('7')).toBe(25);
    expect(parsePage('3', 60, 25)).toBe(2);
    expect(parsePage('9', 60, 25)).toBe(2);
    expect(parsePage('-1', 60, 25)).toBe(0);
    expect(parsePage('x', 0, 25)).toBe(0);
  });

  it('picks the runtime from the SDK language, else the runtime name', () => {
    expect(runtimeOf({ language: 'Python', runtime: 'cpython' })).toBe('python');
    expect(runtimeOf({ language: '', runtime: 'OpenJDK Runtime Environment' })).toBe('openjdk runtime environment');
    expect(runtimeBadge('')).toBeNull();
    expect(runtimeBadge('openjdk runtime environment')?.label).toBe('Jv');
    expect(runtimeBadge('zig')?.label).toBe('zi');
  });

  it('formats tiny rates as "< 0.1 tpm"', () => {
    expect(formatThroughput(0.05)).toBe('< 0.1 tpm');
    expect(formatThroughput(0.1)).toBe('0.1 tpm');
  });

  it('opens Discover with the explorer columns', () => {
    expect(exploreColumns({ timestamp: 'Timestamp', serviceName: 'ServiceName' }).map((c) => c.sqlExpr)).toEqual(['Timestamp', 'ServiceName', 'SpanName', 'SpanKind', 'Duration', 'StatusCode']);
  });
});
