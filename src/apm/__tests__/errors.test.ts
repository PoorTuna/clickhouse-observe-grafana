import { dateTime } from '@grafana/data';
import { quoteString } from '../../sql/queryBuilder';
import {
  clampSample,
  selectedSampleIndex,
  errorDetailQuery,
  errorDistributionQuery,
  errorGroupSparklinesQuery,
  errorGroupsQuery,
  spanErrorKeysQuery,
  parseErrorSort,
  sortErrorGroups,
  traceScopeConditions,
  errorSamplesQuery,
  failedRateQuery,
  fillBuckets,
  isGroupId,
  messageTitle,
  shortGroupId,
} from '../contracts/errors';
import { errorScope, filterGroups, traceSearch } from '../pages/ErrorsTab';

const base = { database: 'otel', tracesTable: 'otel_traces', service: "pay'ment", conditions: ["(SpanName = 'x')"] };
const GROUP = 'a'.repeat(32);

describe('error contracts (DC-ERR-01..07)', () => {
  it('groups exception events of the service on raw spans, escaping the service', () => {
    const q = errorGroupsQuery(base);
    expect(q.source).toBe('raw');
    expect(q.sql).toContain("has(Events.Name, 'exception')");
    expect(q.sql).toContain(`ServiceName = ${quoteString(base.service)}`);
    expect(q.sql).toContain("(SpanName = 'x')");
    expect(q.sql).toContain('GROUP BY grouping_key');
    expect(q.sql).toContain('LIMIT 501');
  });

  it('keeps the span lookback so a span started before the range can still throw inside it', () => {
    expect(errorGroupsQuery(base).sql).toContain('$__fromTime - INTERVAL 5 MINUTE');
    expect(errorGroupsQuery(base).sql).toContain('ts >= $__fromTime AND ts <= $__toTime');
  });

  it('maps group rows', () => {
    const [g] = errorGroupsQuery(base).map([
      { groupId: GROUP, occurrences: '12', lastSeen: 5, message: 'm', type: 'T', handled: 0, traceId: 't' },
    ]);
    expect(g).toEqual({
      groupId: GROUP,
      occurrences: 12,
      lastSeen: 5,
      message: 'm',
      type: 'T',
      handled: false,
      traceId: 't',
    });
  });

  it('scopes sparklines, distribution and samples to the group ids', () => {
    expect(errorGroupSparklinesQuery({ ...base, groupIds: [GROUP], bucketSeconds: 60 }).sql).toContain(
      `grouping_key IN ('${GROUP}')`
    );
    expect(errorDistributionQuery({ ...base, groupId: GROUP, bucketSeconds: 60 }).sql).toContain(
      `grouping_key = '${GROUP}'`
    );
    expect(errorDistributionQuery({ ...base, bucketSeconds: 60 }).sql).not.toContain('grouping_key =');
    expect(errorSamplesQuery({ ...base, groupId: GROUP }).sql).toContain('ORDER BY ts DESC');
  });

  it('groups sparkline points per group', () => {
    const m = errorGroupSparklinesQuery({ ...base, groupIds: [GROUP], bucketSeconds: 60 }).map([
      { groupId: GROUP, bucket: 60000, n: 2 },
      { groupId: GROUP, bucket: 120000, n: 3 },
    ]);
    expect(m.get(GROUP)).toEqual([
      { time: 60000, count: 2 },
      { time: 120000, count: 3 },
    ]);
  });

  it('pins the detail query to the sample trace and span', () => {
    const q = errorDetailQuery({ ...base, sample: { errorId: 'e1', traceId: 't1', spanId: 's1', time: 1 } });
    expect(q.sql).toContain("TraceId = 't1'");
    expect(q.sql).toContain("SpanId = 's1'");
    expect(q.sql).toContain("error_id = 'e1'");
    expect(q.map([])).toBeNull();
    const d = q.map([{ errorId: 'e1', isTxn: 1, spanAttributes: { a: 1 }, transactionName: 'GET /' }])!;
    expect(d.isTransaction).toBe(true);
    expect(d.spanAttributes).toEqual({ a: '1' });
  });

  it('computes the failed rate of transactions', () => {
    const q = failedRateQuery({ ...base, bucketSeconds: 60 });
    expect(q.sql).toContain("StatusCode = 'Error'");
    expect(
      q.map([
        { bucket: 1000, calls: 4, failures: 1 },
        { bucket: 2000, calls: 0, failures: 0 },
      ])
    ).toEqual([
      { time: 1000, rate: 0.25 },
      { time: 2000, rate: null },
    ]);
  });

  it('looks up the exception types of the sample traces of log groups', () => {
    expect(spanErrorKeysQuery({ database: 'otel', tracesTable: 'otel_traces', traceIds: [''] })).toBeNull();
    const q = spanErrorKeysQuery({ database: 'otel', tracesTable: 'otel_traces', traceIds: ['ab', 'ab'] })!;
    expect(q.sql).toContain("TraceId IN ('ab')");
    expect(q.sql).toContain("EvName = 'exception'");
    expect([...q.map([{ traceId: 't', type: 'E' }])]).toEqual(['t/E']);
  });
});

describe('groups table state', () => {
  const g = (groupId: string, occurrences: number, lastSeen: number, type = 'T') => ({ groupId, occurrences, lastSeen, message: 'm', type, handled: true, traceId: '' });
  it('parses the URL sort and falls back to occurrences desc', () => {
    expect(parseErrorSort(undefined, undefined)).toEqual({ field: 'occurrences', direction: 'desc' });
    expect(parseErrorSort('lastSeen', 'asc')).toEqual({ field: 'lastSeen', direction: 'asc' });
    expect(parseErrorSort('__proto__', 'asc')).toEqual({ field: 'occurrences', direction: 'desc' });
  });
  it('sorts stably in both directions', () => {
    const rows = [g('a', 1, 30), g('b', 5, 10), g('c', 5, 20)];
    expect(sortErrorGroups(rows, { field: 'occurrences', direction: 'desc' }).map((r) => r.groupId)).toEqual(['b', 'c', 'a']);
    expect(sortErrorGroups(rows, { field: 'lastSeen', direction: 'asc' }).map((r) => r.groupId)).toEqual(['b', 'c', 'a']);
  });
  it('scopes to a trace (and span) only for hex ids', () => {
    expect(traceScopeConditions('ab12', '9f')).toEqual(["TraceId = 'ab12'", "SpanId = '9f'"]);
    expect(traceScopeConditions('ab12', undefined)).toEqual(["TraceId = 'ab12'"]);
    expect(traceScopeConditions("x' OR 1=1", '9f')).toEqual([]);
    expect(traceScopeConditions(undefined, '9f')).toEqual([]);
  });
  it('picks the most frequent message of a group, the latest on ties', () => {
    const sql = errorGroupsQuery(base).sql;
    expect(sql).toContain('argMax(message, (n, last))');
    expect(sql).toContain('GROUP BY grouping_key, message, type, handled');
  });
});

describe('error helpers', () => {
  it('zero-fills buckets over the range', () => {
    expect(fillBuckets([{ time: 60000, count: 2 }], 0, 150000, 60000)).toEqual([
      { time: 0, count: 0 },
      { time: 60000, count: 2 },
      { time: 120000, count: 0 },
    ]);
  });

  it('shortens ids, titles messages and validates group ids', () => {
    expect(shortGroupId(GROUP)).toBe('aaaaa');
    expect(messageTitle('\nfirst line\n\nDETAIL')).toBe('first line');
    expect(isGroupId(GROUP)).toBe(true);
    expect(isGroupId('deadbeef')).toBe(false);
    expect(isGroupId("x' OR 1=1")).toBe(false);
  });

  it('selects the sample by errorId, falling back to the clamped index', () => {
    const list = ['a', 'b', 'c'].map((errorId, i) => ({ errorId, traceId: 't', spanId: 's', time: i }));
    expect(selectedSampleIndex(list, 'c', 0)).toBe(2);
    // a newer error shifted the list: the id still finds its occurrence, the stale index would not
    expect(selectedSampleIndex([{ ...list[0], errorId: 'new' }, ...list], 'b', 2)).toBe(2);
    expect(selectedSampleIndex(list, 'gone', 1)).toBe(1);
    expect(selectedSampleIndex(list, undefined, 9)).toBe(2);
    expect(selectedSampleIndex([], 'a', 0)).toBe(0);
  });

  it('clamps the sample index', () => {
    expect(clampSample(5, 3)).toBe(2);
    expect(clampSample(-1, 3)).toBe(0);
    expect(clampSample(NaN, 3)).toBe(0);
    expect(clampSample(1, 0)).toBe(0);
  });

  it('filters groups by message or type, case-insensitively', () => {
    const g = (message: string, type: string) => ({
      groupId: message,
      occurrences: 1,
      lastSeen: 0,
      message,
      type,
      handled: true,
      traceId: '',
    });
    const all = [g('card declined', 'PaymentError'), g('timeout', 'Deadline')];
    expect(filterGroups(all, 'DECLINED')).toHaveLength(1);
    expect(filterGroups(all, 'deadline')).toHaveLength(1);
    expect(filterGroups(all, 'zzzz')).toHaveLength(0);
    expect(filterGroups(all, '')).toHaveLength(2);
  });

  it('narrows the hand-off scope to failed spans and builds trace links', () => {
    const range = { from: dateTime(0), to: dateTime(1000), raw: { from: dateTime(0), to: dateTime(1000) } };
    const s = { view: {} as never, search: 'a or b', filters: [], timeRange: range, service: 's' };
    expect(errorScope(s).search).toBe('(a or b) and StatusCode:Error');
    expect(errorScope({ ...s, search: '' }).search).toBe('StatusCode:Error');
    expect(traceSearch('?q=x&sample=3', 'abc')).toBe('q=x&span=abc');
  });
});
