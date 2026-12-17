import { mapSparklinesQuery, toPoints } from './mapSparklines';

const base = { database: 'otel', tracesTable: 'otel_traces', conditions: ["ServiceName != 'x'"], bucketSeconds: 60 };

describe('mapSparklinesQuery', () => {
  it('a service reads only its server spans, bounded by service and range', () => {
    const { sql } = mapSparklinesQuery({ ...base, scope: { kind: 'service', service: 'cart' } });
    expect(sql).toContain("ServiceName = 'cart'");
    expect(sql).toContain("SpanKind IN ('Server', 'Consumer')");
    expect(sql).toContain('$__fromTime');
    expect(sql).toContain("ServiceName != 'x'");
    expect(sql).toContain('INTERVAL 60 SECOND');
  });
  it('an edge to a dependency filters the destination of the source client spans', () => {
    const { sql } = mapSparklinesQuery({
      ...base,
      scope: { kind: 'edgeToDependency', source: 'a', destinations: ['pg'] },
    });
    expect(sql).toContain("ServiceName = 'a'");
    expect(sql).toContain("SpanKind IN ('Client', 'Producer')");
    expect(sql).toContain("dep IN ('pg')");
  });
  it('an edge to a service joins client spans to the target server spans', () => {
    const { sql } = mapSparklinesQuery({ ...base, scope: { kind: 'edgeToService', source: 'a', target: 'b' } });
    expect(sql).toContain("ServiceName = 'b'");
    expect(sql).toContain('c.TraceId = s.TraceId AND c.SpanId = s.ParentSpanId');
  });
});

describe('toPoints', () => {
  it('rates per bucket, merging rows of one bucket weighted by calls', () => {
    const rows = [
      { bucket: 120000, calls: 30, failed: 3, avgMs: 10 },
      { bucket: 0, calls: 60, failed: 0, avgMs: 5 },
      { bucket: 120000, calls: 10, failed: 1, avgMs: 30 },
    ];
    const pts = toPoints(rows, 60);
    expect(pts.map((p) => p.time)).toEqual([0, 120000]);
    expect(pts[0]).toEqual({ time: 0, latencyMs: 5, throughput: 60, failureRate: 0 });
    expect(pts[1].latencyMs).toBeCloseTo(15);
    expect(pts[1].throughput).toBe(40);
    expect(pts[1].failureRate).toBeCloseTo(0.1);
  });
});
