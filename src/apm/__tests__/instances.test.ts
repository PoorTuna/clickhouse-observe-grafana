import { deploymentsQuery } from '../contracts/deployments';
import {
  instanceDetailsQuery,
  instanceRuntimeQuery,
  instanceRuntimeSparklinesQuery,
  instancesQuery,
  instanceSparklinesQuery,
} from '../contracts/instances';

const base = {
  database: 'otel',
  tracesTable: 'otel_traces',
  service: "che'ckout",
  transactionType: 'request',
  conditions: [] as string[],
  bucketSeconds: 60,
  hasNonSmRoots: false,
};

describe('DC-OVR-06 instances', () => {
  it('reads spanmetrics grouped by the instance expression, escaped', () => {
    const q = instancesQuery({ ...base, rangeSeconds: 900 });
    expect(q.source).toBe('sm');
    expect(q.sql).toContain("ResourceAttributes['service.instance.id']");
    expect(q.sql).toContain("ResourceAttributes['host.name']");
    expect(q.sql).toContain("ResourceAttributes['container.id']");
    expect(q.sql).toContain("'_service_node_name_missing_'");
    expect(q.sql).toContain("ServiceName = 'che\\'ckout'");
    expect(q.sql).toContain('GROUP BY node');
  });
  it('falls back to raw spans when the service has other root spans', () => {
    const q = instancesQuery({ ...base, hasNonSmRoots: true, rangeSeconds: 900 });
    expect(q.source).toBe('raw');
    expect(q.sql).toContain('quantileTDigest(0.95)');
  });
  it('maps raw rows to per-minute throughput and failure rate', () => {
    const q = instancesQuery({ ...base, hasNonSmRoots: true, rangeSeconds: 600 });
    const [row] = q.map([{ node: 'n1', attribute: 'host.name', calls: 100, failures: 5, sumMs: 2000, p95Ms: 40, p99Ms: 90 }]);
    expect(row).toMatchObject({ node: 'n1', attribute: 'host.name', calls: 100, avgMs: 20, p95Ms: 40, tpm: 10, failureRate: 0.05, cpu: null });
  });
  it('maps spanmetrics buckets to percentiles', () => {
    const q = instancesQuery({ ...base, rangeSeconds: 60 });
    const [row] = q.map([{ node: 'n', attribute: '', calls: 10, failures: 0, sumMs: 100, buckets: [10, 0], bounds: [10] }]);
    expect(row.p95Ms).toBeCloseTo(9.5);
  });
});

describe('DC-OVR-06/07 CPU and memory', () => {
  const input = { database: 'otel', service: 'ad', bucketSeconds: 60, nodes: ["a'b", 'c'] };
  it('unions the gauge and sum tables, first CPU metric wins', () => {
    const sql = instanceRuntimeQuery(input).sql;
    expect(sql).toContain('otel_metrics_gauge');
    expect(sql).toContain('otel_metrics_sum');
    expect(sql).toContain("Attributes['state'] = 'idle'");
    expect(sql).toContain('jvm.memory.limit');
  });
  it('restricts the sparklines to the visible nodes and buckets them', () => {
    const sql = instanceRuntimeSparklinesQuery(input).sql;
    expect(sql).toContain("IN ('a\\'b', 'c')");
    expect(sql).toContain('INTERVAL 60 SECOND');
  });
  it('groups points per node, pairing cpu and memory by bucket', () => {
    const q = instanceRuntimeSparklinesQuery(input);
    const out = q.map([
      { node: 'a', x: 2000, kind: 'cpu', value: 0.5 },
      { node: 'a', x: 1000, kind: 'cpu', value: 0.25 },
      { node: 'a', x: 1000, kind: 'memory', value: 0.75 },
      { node: 'a', x: 2000, kind: 'memory', value: null },
    ]);
    expect(out.get('a')).toEqual([
      { time: 1000, cpu: 0.25, memory: 0.75 },
      { time: 2000, cpu: 0.5, memory: null },
    ]);
  });
  it('summarises one value per instance', () => {
    const out = instanceRuntimeQuery(input).map([
      { node: 'a', x: 0, kind: 'cpu', value: 0.1 },
      { node: 'a', x: 0, kind: 'memory', value: 0.4 },
      { node: 'b', x: 0, kind: 'cpu', value: 'NaN' },
    ]);
    expect(out.get('a')).toEqual({ cpu: 0.1, memory: 0.4 });
    expect(out.get('b')).toEqual({ cpu: null, memory: null });
  });
});

describe('DC-OVR-07 sparklines', () => {
  it('filters by node and keys the series by node', () => {
    const q = instanceSparklinesQuery({ ...base, nodes: ['n1'] });
    expect(q.sql).toContain("IN ('n1')");
    const out = q.map([
      { node: 'n1', bucket: '2026-12-16 09:04:00', calls: 6, failures: 3, sumMs: 60 },
      { node: 'n1', bucket: '2026-12-16 09:05:00', calls: 0, failures: 0, sumMs: 0 },
    ]);
    expect(out.get('n1')).toHaveLength(2);
    expect(out.get('n1')![0]).toMatchObject({ avgMs: 10, tpm: 6, failureRate: 0.5 });
    expect(out.get('n1')![1].avgMs).toBeNull();
  });
});

describe('DC-OVR-08 details', () => {
  it('reads the latest span of the instance and maps the attributes', () => {
    const q = instanceDetailsQuery({ database: 'otel', tracesTable: 'otel_traces', service: 'ad', node: 'n1' });
    expect(q.sql).toContain('ORDER BY Timestamp DESC');
    expect(q.sql).toContain("= 'n1'");
    const d = q.map([{ version: '3.2.0', runtimeName: 'OpenJDK', containerId: 'abc', sdkLanguage: 'java' }]);
    expect(d).toMatchObject({ node: 'n1', version: '3.2.0', containerId: 'abc', agent: 'opentelemetry/java', pod: '' });
    expect(q.map([]).agent).toBe('');
  });
});

describe('DC-OVR-09 deployments', () => {
  const q = deploymentsQuery({ database: 'otel', service: 'checkout' });
  it('reads the first spanmetrics point per service.version', () => {
    expect(q.source).toBe('sm');
    expect(q.sql).toContain("ResourceAttributes['service.version']");
    expect(q.sql).toContain('min(TimeUnix)');
    expect(q.sql).toContain('HAVING inRange > 0');
  });
  it('gives no markers with one version in range', () => {
    expect(q.map([{ version: '1', firstSeen: '2026-12-16 09:00:00', isNew: 1 }])).toEqual([]);
  });
  it('marks the versions first seen inside the range when several are in range', () => {
    const out = q.map([
      { version: '1', firstSeen: '2026-12-15 09:00:00', isNew: 0 },
      { version: '2', firstSeen: '2026-12-16 09:13:00', isNew: 1 },
    ]);
    expect(out).toEqual([{ version: '2', time: Date.UTC(2026, 11, 16, 9, 13) }]);
  });
});
