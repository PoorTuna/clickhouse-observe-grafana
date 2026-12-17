import { createHash } from 'crypto';
import { dateTime } from '@grafana/data';
import { formatDuration, formatRate, formatThroughput, NOT_AVAILABLE } from '../format';
import { bucketSeconds, rangeSecondsOf } from '../sql/buckets';
import { pickDefaultType, pickMainTypes, serviceInventoryQuery, serviceSparklinesQuery } from '../contracts/inventory';
import {
  overviewSource,
  serviceTimeseriesQuery,
  transactionGroupsQuery,
  transactionTypesQuery,
} from '../contracts/serviceOverview';
import { comparisonHint, comparisonOf, comparisonOptions, shiftRange } from '../pages/ServicePage';

const base = {
  database: 'otel',
  tracesTable: 'otel_traces',
  service: 'checkout',
  transactionType: 'request',
  conditions: [] as string[],
  hasNonSmRoots: false,
};

const range = (hours: number) => {
  const to = dateTime(Date.UTC(2026, 11, 16, 12));
  const from = dateTime(to.valueOf() - hours * 3600_000);
  return { from, to, raw: { from, to } };
};

describe('APM formats (GLOBAL-05)', () => {
  it('prints durations in μs / ms / s / min / h', () => {
    expect(formatDuration(0.05)).toBe('50 μs');
    expect(formatDuration(9.74)).toBe('9.7 ms');
    expect(formatDuration(1238)).toBe('1.2 s');
    expect(formatDuration(90_000)).toBe('1.5 min');
    expect(formatDuration(16_500_000)).toBe('4.6 h');
    expect(formatDuration(3_600_000)).toBe('1 h');
    expect(formatDuration(59 * 60_000)).toBe('59 min');
    expect(formatDuration(null)).toBe(NOT_AVAILABLE);
  });

  it('never prints a tiny non-zero throughput or rate as zero', () => {
    expect(formatThroughput(0.04)).toBe('< 0.1 tpm');
    expect(formatThroughput(22)).toBe('22 tpm');
    expect(formatRate(0.0004)).toBe('< 0.1 %');
    expect(formatRate(0.137)).toBe('14 %');
    expect(formatRate(0)).toBe('0 %');
    expect(formatRate(1)).toBe('100 %');
    expect(formatRate(0.999)).toBe('99.9 %');
    expect(formatRate(0.9996)).toBe('> 99.9 %');
    expect(formatRate(0.9972)).toBe('99.7 %');
  });
});

describe('bucketSeconds (DC-SHARED-01)', () => {
  it('rounds up to a calendar step', () => {
    expect(bucketSeconds(3600, 100)).toBe(60);
    expect(bucketSeconds(900, 100)).toBe(10);
    expect(bucketSeconds(3600, 20)).toBe(300);
    expect(bucketSeconds(30 * 86400, 20)).toBe(86400);
  });
  it('measures a range in seconds', () => {
    expect(rangeSecondsOf(range(1))).toBe(3600);
  });
});

describe('service inventory (DC-INV-01)', () => {
  it('reads spanmetrics without filters and raw spans with a span filter', () => {
    expect(serviceInventoryQuery({ ...base, rangeSeconds: 3600 }).source).toBe('sm');
    const filtered = serviceInventoryQuery({ ...base, conditions: ["SpanName = 'GET'"], rangeSeconds: 3600 });
    expect(filtered.source).toBe('raw');
    expect(filtered.sql).toContain("SpanName = 'GET'");
  });
  it('corrects spanmetrics requests for untyped server spans, in the table and the sparklines', () => {
    const sql = serviceInventoryQuery({ ...base, rangeSeconds: 3600 }).sql;
    expect(sql).toContain('arrayJoin([1, -1]) AS sign');
    expect(sql).toContain("SpanKind = 'Server'");
    const spark = serviceSparklinesQuery({ ...base, rangeSeconds: 3600, bucketSeconds: 60, services: ['flagd'] });
    expect(spark.sql).toContain('arrayJoin([1, -1]) AS sign');
  });
});

describe('default transaction type (D2)', () => {
  const g = (service: string, type: string, calls: number, failures = 0) => ({
    service,
    type,
    calls,
    failures,
    sumMs: calls,
    language: '',
    environments: [],
  });
  it('picks by volume: fraud-detection is messaging, not its 5 failed requests', () => {
    const [row] = pickMainTypes([g('fraud-detection', 'request', 5, 5), g('fraud-detection', 'messaging', 3715)]);
    expect(row.type).toBe('messaging');
    expect(row.failures).toBe(0);
  });
  it('flagd: numbers are the chosen type only, untyped servers move to unknown', () => {
    // spanmetrics request = 35167 servers; correction removes the 16971 untyped ones.
    const [row] = pickMainTypes([g('flagd', 'request', 35167), g('flagd', 'unknown', 16971), g('flagd', 'request', -16971)]);
    expect(row.type).toBe('request');
    expect(row.calls).toBe(18196);
  });
  it('drops types a correction emptied', () => {
    const [row] = pickMainTypes([g('a', 'request', 100), g('a', 'request', -100), g('a', 'unknown', 100)]);
    expect(row.type).toBe('unknown');
  });
  it('breaks ties by the preferred order, then name', () => {
    expect(pickDefaultType([{ type: 'unknown', calls: 4 }, { type: 'messaging', calls: 4 }, { type: 'request', calls: 4 }])).toBe('request');
    expect(pickDefaultType([{ type: 'unknown', calls: 4 }, { type: 'messaging', calls: 4 }])).toBe('messaging');
    expect(pickDefaultType([])).toBeUndefined();
  });
});

describe('service overview source', () => {
  it('uses spanmetrics for request with minute buckets', () => {
    expect(overviewSource({ ...base, bucketSeconds: 60 })).toBe('sm');
  });
  it('falls back to raw spans for root spans spanmetrics cannot see', () => {
    expect(overviewSource({ ...base, hasNonSmRoots: true, bucketSeconds: 60 })).toBe('raw');
  });
  it('falls back to raw spans for types spanmetrics cannot express', () => {
    expect(overviewSource({ ...base, transactionType: 'page-load', bucketSeconds: 60 })).toBe('raw');
  });
  it('falls back to raw spans for sub-minute buckets', () => {
    expect(overviewSource({ ...base, bucketSeconds: 10 })).toBe('raw');
  });
});

describe('transaction types (DC-OVR-13)', () => {
  it('orders types by count and drops empty ones', () => {
    const q = transactionTypesQuery(base);
    expect(q.sql).toContain("ServiceName = 'checkout'");
    expect(q.sql).toContain('ORDER BY n DESC');
    expect(q.map([{ ttype: 'request', n: 9 }, { ttype: '', n: 3 }, { ttype: 'messaging', n: 1 }])).toEqual(['request', 'messaging']);
  });
  it('puts the type with most transactions first, ties to request', () => {
    const q = transactionTypesQuery(base);
    expect(q.map([{ ttype: 'unknown', n: 5 }, { ttype: 'messaging', n: 5 }, { ttype: 'request', n: 5 }, { ttype: 'page-load', n: 7 }])).toEqual([
      'page-load',
      'request',
      'messaging',
      'unknown',
    ]);
  });
});

describe('service time series (DC-OVR-01..03)', () => {
  it('turns raw rows into per-minute throughput and 0..1 failure rate', () => {
    const q = serviceTimeseriesQuery({ ...base, hasNonSmRoots: true, bucketSeconds: 30 });
    expect(q.source).toBe('raw');
    expect(q.sql).toContain('INTERVAL 30 SECOND');
    const [p] = q.map([{ bucket: '2026-12-16 12:00:00', calls: 10, failures: 2, avgMs: 5, p95Ms: 9, p99Ms: 12 }]);
    expect(p.tpm).toBe(20);
    expect(p.failureRate).toBeCloseTo(0.2);
    expect(p.p99Ms).toBe(12);
  });

  it('gives empty buckets no latency or rate', () => {
    const q = serviceTimeseriesQuery({ ...base, hasNonSmRoots: true, bucketSeconds: 60 });
    const [p] = q.map([{ bucket: '2026-12-16 12:00:00', calls: 0, failures: 0, avgMs: 0, p95Ms: 0, p99Ms: 0 }]);
    expect(p.avgMs).toBeNull();
    expect(p.failureRate).toBeNull();
  });
});

describe('transaction groups (DC-OVR-04)', () => {
  it('computes impact as the share of total time and per-minute throughput', () => {
    const q = transactionGroupsQuery({ ...base, hasNonSmRoots: true, bucketSeconds: 60, rangeSeconds: 600 });
    const groups = q.map([
      { name: 'POST /cart', calls: 30, failures: 3, sumMs: 300, p95Ms: 20, p99Ms: 40 },
      { name: 'GET /', calls: 10, failures: 0, sumMs: 100, p95Ms: 15, p99Ms: 18 },
    ]);
    expect(groups[0]).toMatchObject({ name: 'POST /cart', tpm: 3, avgMs: 10, p95Ms: 20, p99Ms: 40, impact: 75 });
    expect(groups[0].failureRate).toBeCloseTo(0.1);
    expect(groups[1].impact).toBe(25);
  });

  it('interpolates p95 / p99 from spanmetrics buckets', () => {
    const q = transactionGroupsQuery({ ...base, bucketSeconds: 60, rangeSeconds: 600 });
    expect(q.source).toBe('sm');
    const [g] = q.map([{ name: 'POST /cart', calls: 100, failures: 0, sumMs: 1000, buckets: [50, 50, 0, 0], bounds: [10, 50, 100] }]);
    expect(g.p95Ms).toBeCloseTo(46);
    expect(g.p99Ms).toBeCloseTo(49.2);
  });
});

describe('comparison', () => {
  const NOW_RETAINED = Date.UTC(2026, 11, 16, 12); // range(h) ends here
  const NOW_FRESH = Date.UTC(2026, 11, 16, 12) + 3600_000;
  it('defaults to Day before up to 24 h (range edge included), Week before beyond', () => {
    expect(comparisonOf(undefined, range(1), NOW_RETAINED).value).toBe('1d');
    expect(comparisonOf(undefined, range(24), NOW_RETAINED).value).toBe('1d');
    // 24 h + 1 s: Week before is the default, but its window is gone in a 72 h lab
    expect(comparisonOf(undefined, range(24 + 1 / 3600), NOW_RETAINED).value).toBe('off');
  });
  it('turns a comparison off when its window starts before the 72 h retention', () => {
    // range 12:00-13:00 minus 1 d starts 47 h before now: kept
    expect(comparisonOf('1d', range(1), NOW_RETAINED).value).toBe('1d');
    // 72 h ago exactly is the edge: kept; one hour later it is not
    expect(comparisonOf('1d', range(1), range(1).from.valueOf() - 86400_000 + 72 * 3600_000).value).toBe('1d');
    expect(comparisonOf('1d', range(1), range(1).from.valueOf() - 86400_000 + 72 * 3600_000 + 1).value).toBe('off');
    expect(comparisonOf('1w', range(1), NOW_FRESH).value).toBe('off');
    expect(comparisonOf('off', range(1), NOW_RETAINED).value).toBe('off');
  });
  it('offers only the comparisons that can have data, and says why', () => {
    expect(comparisonOptions(range(1), NOW_RETAINED).map((o) => o.value)).toEqual(['off', '1d']);
    expect(comparisonHint(range(1), NOW_RETAINED)).toContain('Week before');
  });
  it('shifts the range back by the offset', () => {
    const r = range(1);
    const shifted = shiftRange(r, 86400);
    expect(r.from.valueOf() - shifted.from.valueOf()).toBe(86400_000);
    expect(r.to.valueOf() - shifted.to.valueOf()).toBe(86400_000);
  });
});

describe('services inventory probe mode (DC-INV-01 / DC-INV-02)', () => {
  const input = { database: 'otel', tracesTable: 'otel_traces', conditions: [] as string[], rangeSeconds: 3 * 3600 };
  const spark = { ...input, bucketSeconds: 600, services: ['a'] };

  it('keeps the exact SQL byte for byte up to 3 h (sha256 prefix of the SQL before the probe existed)', () => {
    const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
    expect(hash(serviceInventoryQuery(input).sql)).toBe('923cc9aef760bb07');
    expect(hash(serviceSparklinesQuery(spark).sql)).toBe('a98694bb3520c93a');
  });

  it('above 3 h counts the raw parts once on ordering-key columns and learns types from windows', () => {
    const sql = serviceInventoryQuery({ ...input, rangeSeconds: 24 * 3600 }).sql;
const volume = sql.slice(sql.indexOf('FROM (SELECT ServiceName AS service, SpanName AS spanName'), sql.indexOf('INNER JOIN ('));    expect(volume).not.toContain('SpanAttributes');    expect(sql).toContain('INTERVAL 17244 SECOND');    // One scan for roots and untyped servers (signed correction rows): the exact path's two raw scans are gone.    expect(sql.match(/arrayJoin/g)).toHaveLength(1);
    expect(serviceSparklinesQuery({ ...spark, rangeSeconds: 24 * 3600 }).sql).toContain('toStartOfInterval(Timestamp, INTERVAL 600 SECOND)');
  });
});
