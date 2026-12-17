import {
  collapseByName,
  dependencyInventoryQuery,
  dependencySeriesQuery,
  dependencyStats,
  DependencyRow,
  mergeSeries,
  serviceDependenciesQuery,
  withImpact,
} from '../contracts/dependencies';
import {
  latencyDistributionQuery,
  operationSamplesQuery,
  operationsQuery,
  toDistribution,
  traceRootsQuery,
  upstreamServicesQuery,
} from '../contracts/dependencyDetail';
import { dependencyKql } from '../dependencyHandoff';
import { destinationIn } from '../sql/dependency';
import { parseRange } from '../pages/OperationDetail';
import { timeSpentSeries } from '../pages/ServiceDependenciesTab';

const base = { database: 'otel', tracesTable: 'otel_traces', conditions: [] as string[] };
const input = { ...base, rangeSeconds: 600 };

describe('dependency inventory (DC-DEP-02)', () => {
  const q = dependencyInventoryQuery(input);
  it('reads raw client and producer spans, leaves out browser spans and instrumented callees', () => {
    expect(q.source).toBe('raw');
    expect(q.sql).toContain("SpanKind IN ('Client', 'Producer')");
    // Browser services are found from a probe at both ends of the range, not per exit span.
    expect(q.sql).toContain('ServiceName NOT IN (SELECT DISTINCT ServiceName');
    expect(q.sql).toContain("ResourceAttributes['telemetry.sdk.language'] = 'webjs'");
    expect(q.sql).toContain("HAVING countIf(callee != '') = 0");
  });
  it('applies the search conditions to the exit spans', () => {
    const sql = dependencyInventoryQuery({ ...input, conditions: ["ServiceName = 'cart'"] }).sql;
    expect(sql).toContain("ServiceName = 'cart'");
  });
  it('maps rows to latency, throughput, failed rate and impact', () => {
    const rows = q.map([
      { dep: 'postgresql', dtype: 'db', dsub: 'postgresql', calls: 600, failures: 60, sumUs: 6_000_000, calleeName: '' },
      { dep: 'redis', dtype: 'db', dsub: 'redis', calls: 100, failures: 0, sumUs: 100_000, calleeName: '' },
    ]);
    expect(rows[0]).toMatchObject({ name: 'postgresql', latencyMs: 10, throughput: 60, failureRate: 0.1, type: 'db', subtype: 'postgresql', impact: 100 });
    expect(rows[1].impact).toBe(0);
  });
});

describe('service dependencies (DC-DEP-04)', () => {
  it('scopes to the calling service and keeps instrumented callees, named by callee', () => {
    const q = serviceDependenciesQuery({ ...input, service: "ch'eckout" });
    expect(q.sql).toContain("ServiceName = 'ch\\'eckout'");
    expect(q.sql).not.toContain('HAVING');
    const rows = q.map([
      { dep: '172.26.0.4:7001', dtype: 'external', dsub: 'grpc', calls: 6, failures: 0, sumUs: 6000, calleeName: 'currency' },
      { dep: 'currency:7001', dtype: 'external', dsub: 'grpc', calls: 4, failures: 1, sumUs: 4000, calleeName: 'currency' },
      { dep: 'redis', dtype: 'db', dsub: 'redis', calls: 2, failures: 0, sumUs: 200, calleeName: '' },
    ]);
    expect(rows).toHaveLength(2);
    const currency = rows.find((r) => r.name === 'currency')!;
    expect(currency).toMatchObject({ isService: true, calls: 10, failures: 1, destinations: ['172.26.0.4:7001', 'currency:7001'] });
    expect(currency.latencyMs).toBeCloseTo(1);
  });
});

describe('impact and stats helpers', () => {
  it('has no latency for no calls and no impact for one row', () => {
    expect(dependencyStats(0, 0, 0, 10)).toEqual({ latencyMs: null, throughput: 0, failureRate: null });
    expect(withImpact([{ latencyMs: 5, throughput: 2, impact: 0 }])[0].impact).toBe(0);
  });
  it('normalises latency x throughput between the min and the max', () => {
    const out = withImpact([
      { latencyMs: 10, throughput: 1, impact: 0 },
      { latencyMs: 10, throughput: 3, impact: 0 },
      { latencyMs: 10, throughput: 2, impact: 0 },
    ]);
    expect(out.map((r) => r.impact)).toEqual([0, 100, 50]);
  });
  it('collapses rows with one name', () => {
    const row = (calls: number): DependencyRow => ({
      name: 'a', destinations: [`d${calls}`], isService: true, type: '', subtype: '', calls, failures: 0, totalMs: calls, latencyMs: 1, throughput: 0, failureRate: 0, impact: 0,
    });
    expect(collapseByName([row(1), row(2)], 60)[0]).toMatchObject({ calls: 3, destinations: ['d1', 'd2'], throughput: 3 });
  });
  it('sums the series of merged names per bucket', () => {
    const p = (time: number, calls: number) => ({ time, calls, failures: 0, totalMs: calls });
    const merged = mergeSeries(
      new Map([
        ['x', [p(1, 1), p(2, 1)]],
        ['y', [p(2, 2)]],
      ]),
      () => 'n'
    );
    expect(merged.get('n')).toEqual([p(1, 1), p(2, 3)]);
  });
});

describe('dependency series (DC-DEP-03/05/07/08/09)', () => {
  it('groups by the requested key and scopes by service, destination and span name', () => {
    const sql = dependencySeriesQuery({
      ...base,
      bucketSeconds: 60,
      by: 'span',
      scope: { service: 'cart', destinations: ['redis'], spanName: 'GET' },
      keys: ['GET'],
    }).sql;
    expect(sql).toContain('spanName AS k');
    expect(sql).toContain("ServiceName = 'cart'");
    expect(sql).toContain("dep IN ('redis')");
    expect(sql).toContain("SpanName = 'GET'");
    expect(sql).toContain("WHERE spanName IN ('GET')");
    expect(sql).toContain('INTERVAL 60 SECOND');
  });
  it('maps rows to a list per key', () => {
    const q = dependencySeriesQuery({ ...base, bucketSeconds: 60, by: 'dependency', scope: {} });
    const out = q.map([
      { k: 'redis', bucket: 1000, calls: 2, failures: 1, sumUs: 4000 },
      { k: 'redis', bucket: 2000, calls: 1, failures: 0, sumUs: 1000 },
    ]);
    expect(out.get('redis')).toEqual([
      { time: 1000, calls: 2, failures: 1, totalMs: 4 },
      { time: 2000, calls: 1, failures: 0, totalMs: 1 },
    ]);
  });
  it('stacks the dependencies that take the most time', () => {
    const rows = ['a', 'b'].map((name, i) => ({ name, totalMs: i }) as DependencyRow);
    const out = timeSpentSeries(rows, new Map([['a', [{ time: 1, totalMs: 5 }]]]), (i) => `c${i}`);
    expect(out.map((s) => s.name)).toEqual(['b', 'a']);
    expect(out[1].points).toEqual([{ time: 1, value: 5 }]);
  });
});

describe('dependency detail contracts', () => {
  const scope = { ...base, name: "api'.stripe.com:443" };
  it('scopes every query to the destination, escaped', () => {
    for (const q of [
      upstreamServicesQuery({ ...scope, rangeSeconds: 60 }),
      operationsQuery({ ...scope, rangeSeconds: 60 }),
      operationSamplesQuery({ ...scope, spanName: 'POST' }),
      latencyDistributionQuery({ ...scope, spanName: 'POST' }),
    ]) {
      expect(q.sql).toContain("dep IN ('api\\'.stripe.com:443')");
      expect(q.source).toBe('raw');
    }
  });
  it('groups upstream services and operations and computes impact over them', () => {
    const rows = operationsQuery({ ...scope, rangeSeconds: 60 }).map([
      { name: 'INSERT', calls: 10, failures: 1, sumUs: 100_000, lang: 'go' },
      { name: 'SELECT', calls: 10, failures: 0, sumUs: 10_000, lang: 'go' },
    ]);
    expect(rows.map((r) => [r.name, Math.round(r.impact)])).toEqual([['INSERT', 100], ['SELECT', 0]]);
    expect(rows[0].failureRate).toBe(0.1);
    expect(upstreamServicesQuery({ ...scope, rangeSeconds: 60 }).map([{ name: 'cart', calls: 1, failures: 0, sumUs: 1000, lang: 'go' }])[0]).toMatchObject({ isService: true, language: 'go' });
  });
  it('filters samples by latency range in nanoseconds and caps them', () => {
    const sql = operationSamplesQuery({ ...scope, spanName: 'POST', latencyFromMs: 1.5, latencyToMs: 20 }).sql;
    expect(sql).toContain('Duration >= 1500000');
    expect(sql).toContain('Duration <= 20000000');
    expect(sql).toContain('LIMIT 1000');
  });
  it('maps samples and looks trace roots up by id', () => {
    const [s] = operationSamplesQuery({ ...scope, spanName: 'POST' }).map([
      { spanId: 's', traceId: 't', ts: 1000, service: 'cart', spanName: 'POST', us: 2500, failed: 1 },
    ]);
    expect(s).toMatchObject({ durationMs: 2.5, failed: true, traceId: 't' });
    const roots = traceRootsQuery({ ...base, traceIds: ["t'1"] });
    expect(roots.sql).toContain("TraceId IN ('t\\'1')");
    expect(roots.map([{ traceId: 't', rootSpanId: 'r', rootName: 'GET /', rootService: 'frontend' }]).get('t')?.rootService).toBe('frontend');
  });
});

describe('latency distribution (DC-DEP-11)', () => {
  it('fills empty steps and estimates the 95th percentile from the counts', () => {
    const d = toDistribution(
      [
        { step: 20, n: 90, failedN: 0 },
        { step: 22, n: 10, failedN: 10 },
      ],
      20
    );
    expect(d.buckets).toHaveLength(3);
    expect(d.buckets[1].all).toBe(0);
    expect(d.buckets[0].fromMs).toBeCloseTo(0.01);
    expect(d.total).toBe(100);
    expect(d.failedTotal).toBe(10);
    expect(d.p95Ms).toBeGreaterThan(d.buckets[2].fromMs);
  });
  it('is empty without rows', () => {
    expect(toDistribution([], 20)).toMatchObject({ buckets: [], total: 0, p95Ms: null });
  });
  it('reads the latency range of the URL', () => {
    expect(parseRange('1.5-20')).toEqual({ fromMs: 1.5, toMs: 20 });
    expect(parseRange('20-1')).toBeUndefined();
    expect(parseRange("1-2'; drop")).toBeUndefined();
    expect(parseRange(undefined)).toBeUndefined();
  });
});

describe('Discover hand-off KQL', () => {
  it('matches every attribute a destination is derived from', () => {
    const kql = dependencyKql('kafka/orders', 'orders publish');
    expect(kql).toContain('SpanKind:(Client or Producer)');
    expect(kql).toContain('SpanAttributes.db.system:"kafka/orders"');
    expect(kql).toContain('SpanAttributes.messaging.system:"kafka" and SpanAttributes.messaging.destination.name:"orders"');
    expect(kql).toContain('SpanName:"orders publish"');
    expect(dependencyKql('ad:9555')).toContain('SpanAttributes.server.address:"ad" and SpanAttributes.server.port:"9555"');
  });
  it('escapes quotes and backslashes', () => {
    expect(dependencyKql('a"b\\c')).toContain('"a\\"b\\\\c"');
  });
});

describe('map and service graph names of a backend', () => {
  it('destinationIn also matches the server address, peer service and messaging system', () => {
    const sql = destinationIn(['astronomy-db']);
    expect(sql).toContain("dep IN ('astronomy-db')");
    expect(sql).toContain("SpanAttributes['server.address'] IN ('astronomy-db')");
    expect(sql).toContain("SpanAttributes['peer.service'] IN ('astronomy-db')");
    expect(sql).toContain("SpanAttributes['messaging.system'] IN ('astronomy-db')");
  });

  it('the dependency detail contracts take the alias, the inventory sparklines do not', () => {
    expect(upstreamServicesQuery({ ...input, name: 'valkey-cart' }).sql).toContain("SpanAttributes['server.address'] IN ('valkey-cart')");
    const alias = dependencySeriesQuery({ ...base, bucketSeconds: 60, by: 'span', scope: { destinations: ['kafka'], aliases: true } });
    expect(alias.sql).toContain("SpanAttributes['messaging.system'] IN ('kafka')");
    const plain = dependencySeriesQuery({ ...base, bucketSeconds: 60, by: 'dependency', scope: { destinations: ['redis'] } });
    expect(plain.sql).not.toContain("server.address'] IN");
  });
});

describe('probe mode for long ranges (DC-DEP-02 / DC-DEP-03)', () => {
  const HOUR = 3600;
  const long = { ...base, rangeSeconds: 24 * HOUR };

  it('keeps the exact queries, byte for byte, up to EXACT_MAX_SECONDS', () => {
    const exact = dependencyInventoryQuery({ ...base, rangeSeconds: 600 }).sql;
    expect(dependencyInventoryQuery({ ...base, rangeSeconds: 3 * HOUR }).sql).toBe(exact);
    expect(exact).not.toContain('routes AS');
    const series = { ...base, bucketSeconds: 600, by: 'dependency' as const, scope: { destinations: ['redis'] } };
    const exactSeries = dependencySeriesQuery(series).sql;
    expect(dependencySeriesQuery({ ...series, rangeSeconds: 3 * HOUR }).sql).toBe(exactSeries);
    expect(dependencySeriesQuery({ ...series, rangeSeconds: 24 * HOUR, scope: { destinations: ['redis'], aliases: true } }).sql).toBe(
      dependencySeriesQuery({ ...series, scope: { destinations: ['redis'], aliases: true } }).sql
    );
  });

  it('learns destinations from the windows and counts the range on ordering-key columns only', () => {
    const sql = dependencyInventoryQuery(long).sql;
    const [routes, volume] = sql.split('volume AS');
    expect(routes).toContain('routes AS');
    expect(routes).toContain("SpanAttributes['db.system']");
    expect(routes).toContain('INTERVAL 17244 SECOND');
    expect(volume).not.toContain('SpanAttributes');
    expect(volume).toContain('GROUP BY service, spanName, bucket');
    expect(sql).toContain('HAVING countIf(r.callee != \'\') = 0');
    // Browser services are looked up once (a scalar), not once per subquery.
    expect(sql.match(/telemetry\.sdk\.language/g)).toHaveLength(1);
  });

  it('buckets the volume for the sparkline and filters by destination and key', () => {
    const sql = dependencySeriesQuery({
      ...long,
      bucketSeconds: 10800,
      by: 'dependency',
      scope: { destinations: ['redis'] },
      keys: ['redis'],
    }).sql;
    expect(sql).toContain('toStartOfInterval(Timestamp, INTERVAL 10800 SECOND) AS bucket');
    expect(sql).toContain("r.dep IN ('redis')");
    expect(sql).toContain('GROUP BY k, bucket');
  });
});
