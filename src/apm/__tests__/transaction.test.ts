import { serviceTimeseriesQuery, transactionGroupsQuery } from '../contracts/serviceOverview';
import {
  binIndexOf,
  groupMetadata,
  latencyDistributionQuery,
  sampleDetailQuery,
  SAMPLE_LIMIT,
  traceSamplesQuery,
} from '../contracts/transaction';
import { logY, msAtPosition, niceMax, positionOfMs, selectionMicros } from '../components/distributionScale';

const group = {
  database: 'otel',
  tracesTable: 'otel_traces',
  service: "check'out",
  transactionType: 'request',
  transactionName: 'GET /cart',
  conditions: ["ResourceAttributes['service.version'] = '2'"],
};

describe('transaction group scope on the overview contracts', () => {
  const base = { ...group, bucketSeconds: 60, hasNonSmRoots: false };
  it('filters spanmetrics by span.name and raw spans by SpanName', () => {
    const sm = serviceTimeseriesQuery(base);
    expect(sm.source).toBe('sm');
    expect(sm.sql).toContain("Attributes['span.name'] = 'GET /cart'");
    const raw = serviceTimeseriesQuery({ ...base, hasNonSmRoots: true });
    expect(raw.source).toBe('raw');
    expect(raw.sql).toContain("SpanName = 'GET /cart'");
  });
  it('leaves the service level queries unscoped', () => {
    const q = serviceTimeseriesQuery({ ...base, transactionName: undefined });
    expect(q.sql).not.toContain('GET /cart');
    expect(transactionGroupsQuery({ ...base, transactionName: undefined, rangeSeconds: 60 }).sql).not.toContain('GET /cart');
  });
});

describe('DC-TXN-01 latency distribution', () => {
  const q = latencyDistributionQuery(group);
  it('reads raw spans of the group with escaped values', () => {
    expect(q.source).toBe('raw');
    expect(q.sql).toContain("ServiceName = 'check\\'out'");
    expect(q.sql).toContain("SpanName = 'GET /cart'");
    expect(q.sql).toContain('99');
  });
  it('maps bins, zero-filling the empty ones, and the p95', () => {
    const bounds = [1000, 2000, 4000];
    const out = q.map([
      { idx: 1, c: 5, f: 1, bnds: bounds, p95: 3500 },
      { idx: 3, c: 2, f: 0, bnds: bounds, p95: 3500 },
    ]);
    expect(out.total).toBe(7);
    expect(out.p95Ms).toBe(3.5);
    expect(out.bins).toHaveLength(4);
    expect(out.bins[0]).toEqual({ fromMs: 0, toMs: 1, count: 0, failed: 0 });
    expect(out.bins[1]).toEqual({ fromMs: 1, toMs: 2, count: 5, failed: 1 });
    expect(out.bins[3]).toEqual({ fromMs: 4, toMs: Infinity, count: 2, failed: 0 });
  });
  it('maps no rows to an empty distribution', () => {
    expect(q.map([])).toEqual({ total: 0, bins: [], p95Ms: 0 });
  });
  it('finds the bin of a latency, the last bin being open ended', () => {
    const bins = q.map([{ idx: 1, c: 1, f: 0, bnds: [1000, 2000, 4000], p95: 0 }]).bins;
    expect(binIndexOf(bins, 1.5)).toBe(1);
    expect(binIndexOf(bins, 9000)).toBe(3);
  });
});

describe('DC-TXN-02 trace samples', () => {
  it('is newest first and capped', () => {
    const q = traceSamplesQuery(group);
    expect(q.sql).toContain('ORDER BY Timestamp DESC');
    expect(q.sql).toContain(`LIMIT ${SAMPLE_LIMIT}`);
    expect(q.sql).not.toContain('BETWEEN');
  });
  it('applies the drag range in microseconds, as whole numbers', () => {
    const q = traceSamplesQuery({ ...group, fromUs: 1000.4, toUs: 2000.2 });
    expect(q.sql).toContain('intDiv(Duration, 1000) BETWEEN 1000 AND 2001');
  });
  it('maps rows', () => {
    const q = traceSamplesQuery(group);
    expect(q.map([{ traceId: 't', spanId: 's', ts: 5, durMs: 1.5, failed: 1 }])).toEqual([
      { traceId: 't', spanId: 's', timestamp: 5, durationMs: 1.5, failed: true },
    ]);
  });
});

describe('DC-TXN-03 sample detail and logs', () => {
  const q = sampleDetailQuery({ database: 'otel', tracesTable: 'otel_traces', traceId: "a'b", spanId: 's', timestamp: 1_000 });
  it('looks the span up by trace and span id, escaped', () => {
    expect(q.sql).toContain("TraceId = 'a\\'b' AND SpanId = 's'");
  });
  it('parses attribute maps and tolerates garbage', () => {
    const d = q.map([{ name: 'n', ts: 1, durMs: 2, traceMs: 4, failed: 0, resource: '{"a":"1"}', attributes: 'oops', parentSpanId: '' }]);
    expect(d).toMatchObject({ name: 'n', traceDurationMs: 4, resource: { a: '1' }, attributes: {}, failed: false });
    expect(q.map([])).toBeNull();
  });
});

describe('metadata grouping', () => {
  it('groups by first dotted segment, sorted', () => {
    const out = groupMetadata([
      ['resource.b', '1'],
      ['http.route', 'r'],
      ['http.method', 'GET'],
      ['plain', 'x'],
    ]);
    expect(out.map((g) => g.section)).toEqual(['http', 'other', 'resource']);
    expect(out[0].rows.map(([k]) => k)).toEqual(['http.method', 'http.route']);
  });
});

describe('distribution geometry', () => {
  const bins = [
    { fromMs: 0, toMs: 1, count: 0, failed: 0 },
    { fromMs: 1, toMs: 100, count: 0, failed: 0 },
    { fromMs: 100, toMs: Infinity, count: 0, failed: 0 },
  ];
  it('round trips a latency through the bin axis', () => {
    const pos = positionOfMs(bins, 10);
    expect(pos).toBeCloseTo(1.5, 5);
    expect(msAtPosition(bins, pos)).toBeCloseTo(10, 5);
  });
  it('turns a drag into ordered whole microseconds', () => {
    expect(selectionMicros(bins, 1.5, 1)).toEqual({ fromUs: 1000, toUs: 10_000 });
  });
  it('puts the open last bin marker in its centre and clamps outside latencies', () => {
    expect(positionOfMs(bins, 5000)).toBe(2.5);
    expect(msAtPosition(bins, 99)).toBe(100);
  });
  it('scales counts on a log axis with a floor for zero', () => {
    expect(niceMax(250)).toBe(1000);
    expect(logY(0, 250)).toBe(0);
    expect(logY(1000, 250)).toBeCloseTo(1, 5);
  });
});
