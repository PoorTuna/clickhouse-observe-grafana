import {
  consumerStats,
  isProbeRange,
  languageMap,
  mapStats,
  messagingConsumersQuery,
  probeWindows,
  sampleEveryOf,
  serviceLanguagesQuery,
  serviceMapDependenciesQuery,
  serviceMapEdgesQuery,
  serviceMapNeighboursQuery,
  withoutRum,
} from '../contracts/serviceMap';
import { buildServiceGraph, focusGraph } from '../serviceMap/graph';
import { callStats } from '../serviceMap/flow/popover/stats';

const input = { database: 'otel', tracesTable: 'otel_traces', conditions: [] as string[], sampleEvery: 10 };

describe('service map query (DC-MAP-01, HyperDX style)', () => {
  it('samples both sides by trace, joins server to parent client with grouping sets and scales counts', () => {
    const q = serviceMapEdgesQuery(input);
    expect(q.source).toBe('raw');
    expect(q.sql).toContain('cityHash64(TraceId) % 10 = 0');
    expect(q.sql).toContain('LEFT ANY JOIN exits AS c ON s.TraceId = c.TraceId AND s.ParentSpanId = c.SpanId');
    expect(q.sql).toContain('GROUPING SETS ((s.ServiceName, c.ServiceName), (s.ServiceName))');
    expect(q.sql).not.toContain('LEFT ANTI JOIN');
    expect(q.sql).toContain('count() * 10 AS calls');
    expect(q.sql).toContain('quantiles(0.5, 0.95, 0.99)');
    expect(q.sql).toContain('max_execution_time = 60');
    expect(q.sql).not.toContain('traces_service_graph');
  });

  it('does not sample at 100 % and applies the search to the exit spans', () => {
    const q = serviceMapEdgesQuery({ ...input, sampleEvery: 1, conditions: ["ServiceName = 'frontend'"] });
    expect(q.sql).not.toContain('cityHash64');
    expect(q.sql).toContain("ServiceName = 'frontend'");
    // Browser services are left out client-side (DC-MAP-03 languages), not by a sub-select.
    expect(q.sql).not.toContain("'webjs'");
    expect(q.sql).not.toContain('NOT IN');
  });

  it('turns a percentage into one trace in N', () => {
    expect([100, 50, 10, 5, 1].map(sampleEveryOf)).toEqual([1, 2, 10, 20, 100]);
    expect(sampleEveryOf(0)).toBe(10);
  });

  it('maps edge, node and dependency rows (quantiles ns -> ms), dropping self and empty callers', () => {
    const q = [5e6, 20e6, 90e6];
    const data = mapStats([
      { kind: 'edge', source: 'web', target: 'api', calls: 100, failed: 10, avgMs: 8, q },
      { kind: 'edge', source: '', target: 'api', calls: 50, failed: 0, avgMs: 8, q },
      { kind: 'edge', source: 'api', target: 'api', calls: 5, failed: 0, avgMs: 8, q },
      { kind: 'node', source: '', target: 'api', calls: 160, failed: 10, avgMs: 9, q },
      {
        kind: 'dep',
        source: 'api',
        target: 'postgresql',
        depType: 'db',
        subtype: 'postgresql',
        calls: 70,
        failed: 0,
        avgMs: 2,
        q,
      },
    ]);
    expect(data.edges).toHaveLength(2);
    expect(data.edges[0]).toMatchObject({ source: 'web', target: 'api', dependency: false, calls: 100, failed: 10 });
    expect(data.edges[0].quantiles).toEqual({ p50: 5, p95: 20, p99: 90 });
    expect(data.edges[1]).toMatchObject({ dependency: true, depType: 'db', subtype: 'postgresql' });
    expect(data.nodes).toEqual([
      { service: 'api', calls: 160, failed: 10, latencyMs: 9, quantiles: { p50: 5, p95: 20, p99: 90 } },
    ]);
  });

  it('node stats override the sums of incoming edges for services only', () => {
    const edges = mapStats([
      { kind: 'edge', source: 'web', target: 'api', calls: 100, failed: 0, avgMs: 8 },
      { kind: 'dep', source: 'api', target: 'pg', depType: 'db', calls: 70, failed: 0, avgMs: 2 },
    ]).edges;
    const g = buildServiceGraph(edges, {
      nodes: [
        { service: 'api', calls: 160, failed: 3, latencyMs: 9 },
        { service: 'pg', calls: 1, failed: 0, latencyMs: 1 },
      ],
    });
    expect(g.nodes.find((n) => n.id === 'api')).toMatchObject({ calls: 160, failed: 3, latencyMs: 9 });
    expect(g.nodes.find((n) => n.id === '>pg')).toMatchObject({ calls: 70 });
  });

  it('popover stats show percentiles and mark sampled values with ~', () => {
    const q = { p50: 5, p95: 20, p99: 90 };
    const sampled = callStats(600, 6, 8, { rangeSeconds: 600, sampleEvery: 10 }, q);
    expect(sampled.map((s) => s.label)).toEqual(expect.arrayContaining(['Latency p50', 'Latency p95', 'Latency p99']));
    expect(sampled.find((s) => s.label.startsWith('Throughput'))!.value.startsWith('~')).toBe(true);
    const exact = callStats(600, 6, 8, { rangeSeconds: 600, sampleEvery: 1 });
    expect(exact.find((s) => s.label.startsWith('Throughput'))!.value.startsWith('~')).toBe(false);
    expect(exact).toHaveLength(3);
  });
});

describe('probe mode for long ranges (DC-MAP-01)', () => {
  const HOUR = 3600;

  it('keeps the exact query, byte for byte, up to EXACT_MAX_SECONDS', () => {
    const exact = serviceMapEdgesQuery(input).sql;
    expect(serviceMapEdgesQuery({ ...input, rangeSeconds: 3 * HOUR }).sql).toBe(exact);
    expect(serviceMapEdgesQuery({ ...input, rangeSeconds: 600 }).sql).toBe(exact);
    expect(isProbeRange(3 * HOUR)).toBe(false);
    expect(isProbeRange(3 * HOUR + 1)).toBe(true);
    expect(isProbeRange(undefined)).toBe(false);
  });

  it('switches to the probe query above the threshold: sampled volume, joins only on the windows', () => {
    const sql = serviceMapEdgesQuery({ ...input, rangeSeconds: 24 * HOUR }).sql;
    expect(sql).toContain('probeCalls');
    // The volume and node scans honour the sampling choice and scale back; the probe windows do not sample.
    const volume = sql.slice(sql.indexOf('volume AS ('), sql.indexOf('SELECT multiIf(r.kind'));
    expect(volume).toContain('cityHash64(TraceId) % 10 = 0');
    expect(volume).toContain('count() * 10 AS vCalls');
    expect(sql.slice(sql.indexOf('UNION ALL'))).toContain('cityHash64(TraceId) % 10 = 0');
    expect(sql.slice(sql.indexOf('UNION ALL'))).toContain('count() * 10 AS calls');
    expect(sql.slice(0, sql.indexOf('volume AS ('))).not.toContain('cityHash64');
    expect(serviceMapEdgesQuery({ ...input, sampleEvery: 1, rangeSeconds: 24 * HOUR }).sql).not.toContain('cityHash64');
    expect(sql).not.toContain('NOT IN');
    expect(sql).not.toContain('LEFT ANTI JOIN servers');
    expect(sql).toContain('max_execution_time = 60');
    // The attribute reads (destination) are on the probe exits only, not on the volume CTE.
    expect(volume).not.toContain('SpanAttributes');
    expect(volume).toContain('GROUP BY ServiceName, SpanName');
  });

  it('applies the search to the volume of the exit spans only', () => {
    const sql = serviceMapEdgesQuery({
      ...input,
      rangeSeconds: 24 * HOUR,
      conditions: ["ServiceName = 'frontend'"],
    }).sql;
    const volume = sql.slice(sql.indexOf('volume AS ('), sql.indexOf('SELECT multiIf(r.kind'));
    expect(volume).toContain("AND ServiceName = 'frontend'");
    expect(sql.slice(0, sql.indexOf('volume AS ('))).not.toContain("ServiceName = 'frontend'");
  });

  it('spreads the probe windows from the range start to its end', () => {
    expect(probeWindows(24 * HOUR, 3, 5)).toEqual([
      [0, 300],
      [43050, 43350],
      [86100, 86400],
    ]);
    expect(probeWindows(4 * HOUR, 1, 5)).toEqual([[0, 300]]);
    expect(probeWindows(120, 3, 5)).toEqual([
      [0, 120],
      [0, 120],
      [0, 120],
    ]);
  });

  it('maps the coverage rows and leaves them out of the edges and nodes', () => {
    const data = mapStats([
      { kind: 'edge', source: 'web', target: 'api', calls: 100, failed: 1, avgMs: 8, q: [1e6, 2e6, 3e6] },
      { kind: 'none', source: '', target: '', calls: 880, failed: 0, avgMs: 0, q: [0, 0, 0] },
      { kind: 'unseen', source: '', target: '', calls: 20, failed: 0, avgMs: 0, q: [0, 0, 0] },
    ]);
    expect(data.edges).toHaveLength(1);
    expect(data.nodes).toHaveLength(0);
    expect(data.probe).toEqual({ total: 1000, unseen: 20 });
    expect(mapStats([{ kind: 'edge', source: 'web', target: 'api', calls: 5 }]).probe).toBeUndefined();
  });
});

describe('graph building (DC-MAP-02)', () => {
  const stats = [
    {
      source: 'web',
      target: 'api',
      dependency: false,
      depType: 'external' as const,
      calls: 10,
      failed: 1,
      latencyMs: 20,
    },
    { source: 'api', target: 'pg', dependency: true, depType: 'db' as const, calls: 30, failed: 0, latencyMs: 2 },
    {
      source: 'api',
      target: 'cache',
      dependency: true,
      depType: 'external' as const,
      calls: 5,
      failed: 0,
      latencyMs: null,
    },
    {
      source: 'api',
      target: 'worker',
      dependency: false,
      depType: 'external' as const,
      calls: 5,
      failed: 0,
      latencyMs: 1,
    },
    {
      source: 'worker',
      target: 'mail',
      dependency: true,
      depType: 'external' as const,
      calls: 1,
      failed: 0,
      latencyMs: 1,
    },
  ];

  it('classifies services and dependencies and aggregates what a node received', () => {
    const g = buildServiceGraph(stats);
    expect(g.nodes.find((n) => n.id === 'api')).toMatchObject({ kind: 'service', calls: 10, failed: 1, latencyMs: 20 });
    expect(g.nodes.find((n) => n.id === '>pg')).toMatchObject({ kind: 'db', name: 'pg' });
    expect(g.edges.find((e) => e.id === 'api~>pg')?.calls).toBe(30);
  });

  it('focuses by hops in either direction', () => {
    const g = buildServiceGraph(stats);
    expect(focusGraph(g, 'api', 0).nodes.map((n) => n.id)).toEqual(['api']);
    expect(
      focusGraph(g, 'api', 1)
        .nodes.map((n) => n.id)
        .sort()
    ).toEqual(['>cache', '>pg', 'api', 'web', 'worker']);
    expect(focusGraph(g, 'api', 2).nodes).toHaveLength(6);
    expect(focusGraph(g, 'nope', 1).nodes).toEqual([]);
    expect(buildServiceGraph(stats, { focus: 'worker', hops: 1 }).edges).toHaveLength(2);
  });
});

describe('map v2 data: subtype, language, two-way, groups, consumers', () => {
  const stat = (source: string, target: string, over: Record<string, unknown> = {}) => ({
    source,
    target,
    dependency: false,
    depType: 'external' as const,
    calls: 10,
    failed: 0,
    latencyMs: 10,
    ...over,
  });
  const dep = (source: string, target: string, over: Record<string, unknown> = {}) =>
    stat(source, target, { dependency: true, ...over });

  it('carries the subtype to the node and the language to services', () => {
    const g = buildServiceGraph([stat('web', 'api'), dep('api', 'redis', { depType: 'db', subtype: 'redis' })], {
      languages: { web: 'nodejs', redis: 'x' },
    });
    expect(g.nodes.find((n) => n.id === '>redis')).toMatchObject({ kind: 'db', subtype: 'redis' });
    expect(g.nodes.find((n) => n.id === 'web')?.language).toBe('nodejs');
    expect(g.nodes.find((n) => n.id === '>redis')?.language).toBeUndefined();
  });

  it('reads raw subtype and builds the language and consumer queries', () => {
    expect(serviceLanguagesQuery(input).sql).toContain("ResourceAttributes['telemetry.sdk.language']");
    expect(
      languageMap([
        { service: 'a', language: 'go' },
        { service: 'b', language: '' },
      ])
    ).toEqual({ a: 'go' });
    const q = messagingConsumersQuery({ ...input, conditions: ["ServiceName = 'a'"] });
    expect(q.sql).toContain("SpanKind = 'Consumer'");
    expect(q.sql).toContain("ServiceName = 'a'");
    expect(
      consumerStats([
        { service: 'a', system: 'kafka', topic: 't', calls: 4, failed: 1, sumMs: 8 },
        { service: 'b', system: '', calls: 1 },
      ])
    ).toEqual([{ service: 'a', system: 'kafka', topic: 't', calls: 4, failed: 1, latencyMs: 2 }]);
  });

  it('merges A->B and B->A into one two-way edge keeping each direction', () => {
    const g = buildServiceGraph([
      stat('a', 'b', { calls: 10, latencyMs: 10 }),
      stat('b', 'a', { calls: 30, failed: 3, latencyMs: 20 }),
    ]);
    expect(g.edges).toHaveLength(1);
    expect(g.edges[0]).toMatchObject({
      id: 'a~b',
      bidirectional: true,
      calls: 40,
      failed: 3,
      forward: { calls: 10, failed: 0, latencyMs: 10 },
      reverse: { calls: 30, failed: 3, latencyMs: 20 },
    });
    expect(g.edges[0].latencyMs).toBeCloseTo(17.5);
  });

  it('groups 4+ external dependencies with the same callers, not fewer or different callers', () => {
    const hosts = ['h1', 'h2', 'h3', 'h4'];
    const stats = [
      ...hosts.flatMap((h) => [dep('a', h), dep('b', h, { calls: 5 })]),
      dep('a', 'solo'),
      dep('a', 'dbx', { depType: 'db' }),
    ];
    const g = buildServiceGraph(stats);
    const group = g.nodes.find((n) => n.kind === 'group')!;
    expect(group).toMatchObject({ name: '4 resources', members: hosts, calls: 60 });
    expect(g.nodes.find((n) => n.id === '>solo')).toBeDefined();
    expect(g.nodes.find((n) => n.id === '>h1')).toBeUndefined();
    expect(
      g.edges
        .filter((e) => e.target === group.id)
        .map((e) => [e.source, e.calls])
        .sort()
    ).toEqual([
      ['a', 40],
      ['b', 20],
    ]);
    expect(buildServiceGraph(stats, { group: false }).nodes.some((n) => n.kind === 'group')).toBe(false);
    expect(buildServiceGraph(stats.slice(0, 6)).nodes.some((n) => n.kind === 'group')).toBe(false);
  });

  it('adds producer -> topic -> consumer edges for sg (system) and raw (system/topic) names', () => {
    const consumers = [
      { system: 'kafka', topic: 'orders', service: 'acct', calls: 100, failed: 0, latencyMs: 2 },
      { system: 'kafka', topic: 'orders', service: 'fraud', calls: 10, failed: 1, latencyMs: 4 },
      { system: 'kafka', topic: 'other', service: 'acct', calls: 5, failed: 0, latencyMs: 2 },
    ];
    const sg = buildServiceGraph([dep('checkout', 'kafka', { depType: 'messaging', subtype: 'kafka' })], { consumers });
    expect(sg.edges.map((e) => e.id).sort()).toEqual(['>kafka~acct', '>kafka~fraud', 'checkout~>kafka']);
    expect(sg.edges.find((e) => e.target === 'acct')?.calls).toBe(105);
    expect(sg.nodes.find((n) => n.id === 'acct')).toMatchObject({ kind: 'service', calls: 105 });
    const raw = buildServiceGraph([dep('checkout', 'kafka/orders', { depType: 'messaging', subtype: 'kafka' })], {
      consumers,
    });
    expect(raw.edges.find((e) => e.target === 'acct')?.calls).toBe(100);
  });
});

describe('map split into edges + nodes and dependencies, node stats (DC-MAP-01 / DC-MAP-05)', () => {
  const HOUR = 3600;

  it('node rows count every server span: no filter on the caller drops a service-own parent', () => {
    // Regression: `WHERE c.ServiceName = '' OR c.ServiceName != s.ServiceName` also removed server spans
    // whose parent is the same service's client span from the node stats (GROUPING SETS node rows).
    const sql = serviceMapEdgesQuery(input).sql;
    expect(sql).toContain('WHERE s.inRange\nGROUP BY GROUPING SETS');
    expect(sql).not.toContain('c.ServiceName !=');
    // The self edge is still hidden: from the edges, not from the node row.
    const data = mapStats([
      { kind: 'edge', source: 'proxy', target: 'proxy', calls: 9000, failed: 0, avgMs: 1 },
      { kind: 'node', source: '', target: 'proxy', calls: 40490, failed: 490, avgMs: 7 },
    ]);
    expect(data.edges).toEqual([]);
    expect(data.nodes.map((n) => [n.service, n.calls])).toEqual([['proxy', 40490]]);
  });

  it('joins with ANY so a repeated client span id (browser spans) cannot count a server span twice', () => {
    expect(serviceMapEdgesQuery(input).sql).toContain('LEFT ANY JOIN exits');
    expect(serviceMapEdgesQuery({ ...input, rangeSeconds: 24 * HOUR }).sql).toContain('LEFT ANY JOIN probeServers');
  });

  it('keeps destinations out of the edges query and puts them in the dependencies query', () => {
    for (const rangeSeconds of [HOUR, 24 * HOUR]) {
      const edges = serviceMapEdgesQuery({ ...input, rangeSeconds });
      const deps = serviceMapDependenciesQuery({ ...input, rangeSeconds });
      expect(edges.id).toBe('DC-MAP-01');
      expect(deps.id).toBe('DC-MAP-05');
      expect(edges.sql).not.toContain('db.system');
      expect(deps.sql).toContain('db.system');
      expect(deps.sql).not.toContain('GROUPING SETS');
    }
    expect(serviceMapDependenciesQuery(input).sql).toContain('LEFT ANTI JOIN servers');
  });

  it('maps dependency rows to edges only', () => {
    const edges = serviceMapDependenciesQuery(input).map([
      { kind: 'dep', source: 'cart', target: 'redis', depType: 'db', subtype: 'redis', calls: 50, failed: 1, avgMs: 2 },
    ]);
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({ source: 'cart', target: 'redis', dependency: true, depType: 'db' });
  });

  it('leaves browser (webjs) callers out client-side', () => {
    const edges = [{ source: 'frontend-web' }, { source: 'frontend' }];
    expect(withoutRum(edges, { 'frontend-web': 'webjs', frontend: 'nodejs' })).toEqual([{ source: 'frontend' }]);
    expect(withoutRum(edges, undefined)).toEqual(edges);
  });

  it('samples the messaging consumers like the map and scales the counts back', () => {
    const sql = messagingConsumersQuery({ ...input, sampleEvery: 10 }).sql;
    expect(sql).toContain('cityHash64(TraceId) % 10 = 0');
    expect(sql).toContain('count() * 10');
    expect(messagingConsumersQuery({ ...input, sampleEvery: 1 }).sql).not.toContain('cityHash64');
  });
});

describe('service-scoped map slice (DC-MAP-06)', () => {
  const HOUR = 3600;
  const scoped = { ...input, service: 'checkout' };

  it('filters on the service name and bounds the other side of the joins by its traces', () => {
    const sql = serviceMapNeighboursQuery({ ...scoped, rangeSeconds: HOUR }).sql;
    expect(sql).toContain("ServiceName = 'checkout'");
    expect(sql).toContain('TraceId IN (SELECT TraceId FROM mine)');
    expect(sql).toContain('TraceId IN (SELECT TraceId FROM exits)');
    expect(sql).toContain('GROUPING SETS ((c.ServiceName), ())');
  });

  it('uses the probe windows above the exact threshold, reading only the service volume in full', () => {
    const sql = serviceMapNeighboursQuery({ ...scoped, rangeSeconds: 24 * HOUR }).sql;
    expect(sql).toContain('downVolume AS (');
    expect(sql).toContain('upVolume AS (');
    expect(sql).not.toContain('TraceId IN (SELECT');
    const volumes = sql.slice(sql.indexOf('downVolume AS ('), sql.indexOf('SELECT multiIf(r.kind'));
    expect(volumes.match(/ServiceName = 'checkout'/g)).toHaveLength(2);
  });
});
