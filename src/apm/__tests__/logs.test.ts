import { SourceConfig } from '../../types';
import {
  changeOf,
  dedupeLogErrors,
  bodySql,
  logCorrelationQuery,
  poorlyCorrelated,
  patternCondition,
  patternLiteral,
  errorLogGroupsQuery,
  levelSql,
  logEventsQuery,
  logPatternsQuery,
  logVolumeQuery,
  PATTERN_BUCKETS,
  patternSql,
  sharedWithLogs,
  spanErrorKey,
  toPatterns,
  traceLogCountsQuery,
  traceLogsQuery,
} from '../contracts/logs';
import { logRolesOf } from '../settings';
import { errorPoints } from '../components/LogVolumeChart';

const view = {
  database: 'otel',
  logsTable: 'otel_logs',
  columns: { timestamp: 'Timestamp', body: 'Body', severity: 'SeverityText', traceId: 'TraceId', serviceName: 'ServiceName' },
} as unknown as SourceConfig;
const scope = { view, conditions: ["`ResourceAttributes`['x'] = 'y'"], service: 'cart' };

describe('log events and volume (APM-LOGS-02)', () => {
  it('scopes to the service, the range and the search, newest first, raw', () => {
    const q = logEventsQuery(scope);
    expect(q.source).toBe('raw');
    expect(q.sql).toContain("\"ServiceName\" = 'cart'");
    expect(q.sql).toContain('$__fromTime');
    expect(q.sql).toContain("`ResourceAttributes`['x']");
    expect(q.sql).toContain('ORDER BY t DESC');
  });
  it('maps rows with a known level and falls back to unknown', () => {
    const [a, b] = logEventsQuery(scope).map([
      { t: 1000, level: 'error', severityText: 'ERROR', body: 'b', service: 's', traceId: 't', spanId: 'p' },
      { t: 2000, level: 'weird' },
    ]);
    expect(a).toMatchObject({ level: 'error', spanId: 'p', body: 'b' });
    expect(b.level).toBe('unknown');
  });
  it('buckets the volume by normalised level', () => {
    const q = logVolumeQuery(scope, 30);
    expect(q.sql).toContain('INTERVAL 30 SECOND');
    expect(q.sql).toContain('GROUP BY bucket, level');
    expect(q.map([{ bucket: 5000, level: 'info', n: '3' }])).toEqual([{ time: 5000, level: 'info', count: 3 }]);
  });
});

describe('severity (APM-LOGS-08)', () => {
  it('uses the number ranges, then the text when the number is 0', () => {
    const sql = levelSql(view);
    expect(sql.indexOf('\"SeverityNumber\" >= 17')).toBeLessThan(sql.indexOf("IN ('err'"));
    expect(sql).toContain("'unknown'");
  });
  it('takes the severity number column from the settings roles', () => {
    expect(levelSql(view, logRolesOf({ logsSeverityNumberColumn: 'SevNum' }))).toContain('\"SevNum\" >= 21');
    expect(logRolesOf({})).toEqual({ spanId: 'SpanId', severityNumber: 'SeverityNumber' });
  });
});

describe('patterns (APM-LOGS-04)', () => {
  it('collapses every token holding a digit and braces blobs', () => {
    const sql = patternSql('`Body`');
    expect(sql).toContain('substring(`Body`, 1, 200)');
    expect(sql).toContain('[A-Za-z0-9_-]*[0-9]');
  });
  it('buckets by the range', () => {
    const q = logPatternsQuery(scope, { from: 0, to: 14_000 });
    expect(q.sql).toContain('intDiv(');
    expect(q.sql).toContain('GROUP BY pattern, b');
  });
  it('sums buckets per pattern, sorts by count and flags spikes', () => {
    const spike = new Array<number>(PATTERN_BUCKETS).fill(0);
    spike[9] = 50;
    const flat = new Array<number>(PATTERN_BUCKETS).fill(1);
    const rows = [
      ...flat.map((n, b) => ({ pattern: 'flat *', b, n })),
      { pattern: 'boom *', b: 9, n: 50 },
    ];
    const out = toPatterns(rows, 1000, 100);
    expect(out.map((p) => p.pattern)).toEqual(['boom *', 'flat *']);
    expect(out[0]).toMatchObject({ count: 50, change: 'spike', changeAt: 1900 });
    expect(out[1]).toMatchObject({ count: PATTERN_BUCKETS, change: 'none' });
    expect(out[1].changeAt).toBeUndefined();
    expect(changeOf(spike, 0, 10).change).toBe('spike');
  });
  it('gives each pattern its own change point instead of the range start', () => {
    const n = PATTERN_BUCKETS;
    const steady = new Array<number>(n).fill(40);
    const rampUp = steady.map((_, i) => (i < 6 ? 2 : 20));
    const newPattern = steady.map((_, i) => (i < 9 ? 0 : 8));
    expect(changeOf(steady, 1000, 100)).toEqual({ change: 'none', changeAt: undefined });
    expect(changeOf(rampUp, 1000, 100)).toEqual({ change: 'step', changeAt: 1600 });
    expect(changeOf(newPattern, 1000, 100)).toEqual({ change: 'step', changeAt: 1900 });
    const burst = steady.map((_, i) => (i === 4 ? 30 : 8));
    expect(changeOf(burst, 1000, 100)).toEqual({ change: 'spike', changeAt: 1400 });
    expect(changeOf(steady.map((_, i) => (i % 2 ? 6 : 8)), 0, 100).change).toBe('none');
  });
});

describe('pattern actions and sampling (APM-LOGS-04)', () => {
  it('filters for / out a pattern with the same normalisation as the patterns query', () => {
    expect(patternCondition(view, "a *'b")).toContain("= 'a *\\'b'");
    expect(patternCondition(view, 'x', true)).toMatch(/ != 'x'$/);
    expect(patternCondition(view, 'x')).toContain(patternSql(bodySql('Body')));
  });
  it('samples ~30% only when asked', () => {
    const range = { from: 0, to: 14_000 };
    expect(logPatternsQuery(scope, range).sql).not.toContain('cityHash64');
    expect(logPatternsQuery(scope, range, true).sql).toContain('cityHash64("Timestamp") % 10 < 3');
  });
  it('names the longest literal run for Discover', () => {
    expect(patternLiteral('Listed * products in * ms')).toBe('products in');
    expect(patternLiteral('slow query on catalog.products: GetProduct took *')).toBe('slow query on catalog.products: GetProduct took');
    expect(patternLiteral('*')).toBe('');
  });
});

describe('correlation health (APM-LOGS-10)', () => {
  const traces = { ...view, logsTable: 'otel_traces' } as SourceConfig;
  it('counts logs with a trace id, a found trace and a found span per service', () => {
    const q = logCorrelationQuery(view, traces);
    expect(q.sql).toContain("countIf(\"TraceId\" != '') AS withTrace");
    expect(q.sql).toContain('("TraceId", "SpanId") IN (');
    expect(q.sql).toContain('"otel"."otel_traces"');
    expect(q.sql).toContain('GROUP BY service');
    expect(q.map([{ service: 'a', n: 10, withTrace: 8, traceFound: 7, spanFound: 4 }])[0]).toEqual({ service: 'a', logs: 10, withTrace: 8, traceFound: 7, spanFound: 4 });
  });
  it('flags services where under half the logs reach a span', () => {
    expect(poorlyCorrelated({ service: 'kafka', logs: 100, withTrace: 0, traceFound: 0, spanFound: 0 })).toBe(true);
    expect(poorlyCorrelated({ service: 'cart', logs: 100, withTrace: 100, traceFound: 100, spanFound: 99 })).toBe(false);
    expect(poorlyCorrelated({ service: 'idle', logs: 0, withTrace: 0, traceFound: 0, spanFound: 0 })).toBe(false);
  });
  it('sums error and fatal logs per bucket for the overview line', () => {
    expect(
      errorPoints([
        { time: 2, level: 'error', count: 3 },
        { time: 1, level: 'info', count: 9 },
        { time: 2, level: 'fatal', count: 1 },
        { time: 1, level: 'error', count: 2 },
      ])
    ).toEqual([
      { time: 1, value: 2 },
      { time: 2, value: 4 },
    ]);
  });
});

describe('empty bodies (APM-LOGS-14)', () => {
  it('falls back to the event name, then the scope, in events and trace logs', () => {
    expect(bodySql('Body')).toBe(`if("Body" != '', "Body", if(EventName != '', EventName, ScopeName))`);
    expect(logEventsQuery(scope).sql).toContain(bodySql('Body'));
    expect(traceLogsQuery(view, 'abc').sql).toContain(bodySql('Body'));
    expect(logEventsQuery(scope).map([{ t: 1, eventName: 'browser.resource_timing' }])[0].eventName).toBe('browser.resource_timing');
  });
});

describe('trace logs (APM-LOGS-05/07/09)', () => {
  it('reads one trace oldest first and optionally one span', () => {
    const q = traceLogsQuery(view, 'abc', 'span1');
    expect(q.sql).toContain("\"TraceId\" = 'abc'");
    expect(q.sql).toContain("\"SpanId\" = 'span1'");
    expect(q.sql).toContain('ORDER BY t\n');
    expect(traceLogsQuery(view, 'abc').sql).not.toContain('"SpanId" =');
  });
  it('escapes a hostile trace id', () => {
    expect(traceLogsQuery(view, "x' OR 1=1 --").sql).not.toContain("'x' OR");
  });
  it('totals counts and errors across spans', () => {
    const c = traceLogCountsQuery(view, 'abc').map([
      { spanId: 's1', n: 3, errors: 1, services: ['a', 'b'] },
      { spanId: '', n: 2, errors: 0, services: ['a'] },
    ]);
    expect(c).toMatchObject({ total: 5, errors: 1, services: 2 });
    expect(c.bySpan.get('s1')).toBe(3);
  });
});

describe('error logs (APM-LOGS-11)', () => {
  it('is severity >= error or an exception.type, grouped by service and type', () => {
    const q = errorLogGroupsQuery(scope);
    expect(q.sql).toContain("LogAttributes['exception.type'] != ''");
    expect(q.sql).toContain('\"SeverityNumber\" >= 17');
    expect(q.sql).toContain('GROUP BY service, type');
  });
  it('drops groups whose sample trace already has the span error', () => {
    const g = (type: string, trace: string) => ({ service: 's', type, message: '', count: 1, lastSeen: 0, sampleTraceId: trace, sampleSpanId: 'p' });
    const out = dedupeLogErrors([g('E', 't1'), g('E', 't2')], new Set([spanErrorKey('t1', 'E')]));
    expect(out.both).toHaveLength(1);
    expect(out.kept.map((x) => x.sampleTraceId)).toEqual(['t2']);
  });
});

describe('sharedWithLogs', () => {
  it('keeps service / resource / trace / span pills and drops span fields', () => {
    expect(sharedWithLogs('ServiceName', view)).toBe(true);
    expect(sharedWithLogs("ResourceAttributes['a']", view)).toBe(true);
    expect(sharedWithLogs('SpanName', view)).toBe(false);
    expect(sharedWithLogs('Dur', view, { spanId: 'Dur', severityNumber: 'x' })).toBe(true);
  });
});
