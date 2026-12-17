import { failedCorrelations, latencyCorrelations } from '../correlations/analysis';
import {
  erfc,
  expectationsAndRanges,
  failureImpact,
  ksLess,
  latencyImpact,
  logGamma,
  normalizedScore,
  pValueScore,
  percentileLevels,
} from '../correlations/stats';
import {
  attributeExpression,
  failedPairsQuery,
  fieldTopValuesQuery,
  latencyPairsQuery,
  latencyStatsQuery,
  pairHistogramsQuery,
  pairKey,
  sampleModulus,
} from '../contracts/correlations';

const group = {
  database: 'otel',
  tracesTable: 'otel_traces',
  service: "pay'ment",
  transactionType: 'request',
  transactionName: 'Charge',
  conditions: [],
};

describe('stats', () => {
  it('has 49 percentile levels', () => {
    const l = percentileLevels();
    expect(l).toHaveLength(49);
    expect(l[0]).toBe(0.02);
    expect(l[48]).toBe(0.98);
  });
  it('builds ranges and expectations, merging duplicate percentiles', () => {
    const { edges, x } = expectationsAndRanges([10, 10, 20, 30]);
    expect(edges).toEqual([10, 20, 30]);
    expect(x).toHaveLength(4);
    expect(x[0]).toBe(10);
    expect(x[3]).toBe(30);
  });
  it('erfc and logGamma match known values', () => {
    expect(erfc(0)).toBeCloseTo(1, 6);
    expect(erfc(1)).toBeCloseTo(0.157299, 5);
    expect(logGamma(5)).toBeCloseTo(Math.log(24), 8);
  });
  it('scores over-represented failures and ignores the rest', () => {
    expect(pValueScore(10, 10, 10, 126)).toBeGreaterThan(20);
    expect(pValueScore(10, 10, 126, 126)).toBe(0);
    expect(normalizedScore(0)).toBe(0);
    expect(normalizedScore(200)).toBeCloseTo(1, 5);
  });
  it('labels the impact', () => {
    expect(latencyImpact(0.85, false)).toBe('High');
    expect(latencyImpact(0.5, false)).toBe('Medium');
    expect(latencyImpact(0.31, false)).toBe('Low');
    expect(latencyImpact(0.9, true)).toBe('Very low');
    expect(failureImpact(1e-9, false)).toBe('High');
    expect(failureImpact(1e-4, false)).toBe('Medium');
    expect(failureImpact(0.01, false)).toBe('Low');
    expect(failureImpact(0.5, false)).toBeNull();
  });
  it('does not divide by zero on empty buckets and drops tiny subsets', () => {
    const fractions = [0.25, 0.25, 0.25, 0.25];
    expect(Number.isNaN(ksLess([30, 0, 0, 0], fractions))).toBe(false);
    expect(Number.isNaN(ksLess([10, 5, 0, 0], fractions))).toBe(true);
    expect(ksLess([0, 0, 0, 100], fractions)).toBeLessThan(0.1);
  });
});

describe('analysis', () => {
  const percentiles = percentileLevels().map((p) => Math.round(p * 1000));
  const bins = expectationsAndRanges(percentiles).edges.length + 1;
  const overall = new Array<number>(bins).fill(20);
  it('finds the value that holds the slow tail', () => {
    const slow = new Array<number>(bins).fill(0);
    slow[bins - 1] = 20;
    slow[bins - 2] = 20;
    slow[bins - 3] = 20;
    const flat = overall.map((c) => c * 0.5);
    const out = latencyCorrelations(percentiles, {
      overall,
      pairs: [
        { field: 'region', value: 'eu', scope: 'resource', counts: slow },
        { field: 'host', value: 'a', scope: 'resource', counts: flat },
      ],
    });
    expect(out[0].field).toBe('region');
    expect(out[0].fallback).toBe(false);
    expect(out.find((r) => r.field === 'host')).toBeUndefined();
  });
  it('returns nothing for an empty group', () => {
    expect(latencyCorrelations(percentiles, { overall: new Array<number>(bins).fill(0), pairs: [] })).toEqual([]);
  });
  it('ranks failure terms and applies the 3 failures minimum', () => {
    const out = failedCorrelations(
      [
        { field: 'error.type', value: 'Error', scope: 'span', failed: 10, total: 10 },
        { field: 'host.name', value: 'h', scope: 'resource', failed: 10, total: 126 },
        { field: 'rare', value: 'x', scope: 'span', failed: 2, total: 2 },
      ],
      10,
      126
    );
    expect(out).toHaveLength(1);
    expect(out[0].field).toBe('error.type');
    expect(out[0].failurePercentage).toBe(1);
    expect(out[0].successPercentage).toBe(0);
  });
  it('needs 3 failures', () => {
    expect(failedCorrelations([{ field: 'a', value: 'b', scope: 'span', failed: 2, total: 2 }], 2, 100)).toEqual([]);
  });
});

describe('contracts', () => {
  it('reads raw spans of the group with escaped values', () => {
    const q = latencyStatsQuery(group);
    expect(q.source).toBe('raw');
    expect(q.sql).toContain("pay\\'ment");
    expect(q.sql).toContain('quantilesExact(0.02');
    expect(q.map([{ total: '5', qs: [1, 2] }])).toEqual({ total: 5, percentiles: [1, 2] });
  });
  it('counts the group and its top pairs per range', () => {
    const q = latencyPairsQuery(group, [100, 200], 1);
    expect(q.sql).toContain('[100, 200]');
    expect(q.sql).toContain('LIMIT 20 BY');
    expect(latencyPairsQuery(group, [100], 4).sql).toContain('cityHash64(SpanId) % 4 = 0');
    const out = q.map([
      { field: '', value: '', scope: '', idx: 0, c: 3 },
      { field: '', value: '', scope: '', idx: 2, c: 7 },
      { field: 'a', value: 'b', scope: 'span', idx: 2, c: 5 },
    ]);
    expect(out.overall).toEqual([3, 0, 7]);
    expect(out.pairs).toEqual([{ field: 'a', value: 'b', scope: 'span', counts: [0, 0, 5] }]);
  });
  it('requires 3 failures per pair', () => {
    const q = failedPairsQuery(group);
    expect(q.sql).toContain('HAVING a >= 3');
    expect(q.map([{ field: 'a', value: 'b', scope: 'resource', a: 4, k: 9 }])).toEqual([
      { field: 'a', value: 'b', scope: 'resource', failed: 4, total: 9 },
    ]);
  });
  it('maps pair histograms by key', () => {
    const p = { field: 'a', value: "b'c", scope: 'span' as const };
    const q = pairHistogramsQuery(group, [10, 20], [p]);
    expect(q.sql).toContain("('a', 'b\\'c', 'span')");
    expect(q.map([{ ...p, idx: 1, c: 4 }]).get(pairKey(p))).toEqual([0, 4, 0]);
  });
  it('lists top values of a field', () => {
    const q = fieldTopValuesQuery(group, 'cloud.region', 'resource');
    expect(q.sql).toContain("ResourceAttributes['cloud.region']");
    expect(q.map([{ value: 'eu', c: 3, n: 10 }])).toEqual({ values: [{ value: 'eu', count: 3 }], sampleSize: 10 });
  });
  it('builds filter expressions and sampling', () => {
    expect(attributeExpression({ field: 'x', scope: 'span' })).toBe("SpanAttributes['x']");
    expect(sampleModulus(50_000)).toBe(1);
    expect(sampleModulus(250_000)).toBe(3);
  });
});
