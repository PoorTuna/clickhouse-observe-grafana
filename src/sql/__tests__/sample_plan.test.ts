import { buildFieldTopValuesQuery, buildNumericStatsQuery, buildSampleSource, sampleFractionLiteral } from '../queryBuilder';
import { buildFieldStatsBatchQuery, buildNumericBarsQuery, buildTimeRangeStatsQuery } from '../fieldStats';
import {
  buildSamplingKeyQuery,
  clearSamplingKeyCache,
  decideSamplePlan,
  hasSamplingKey,
  isHighCardinality,
  resolveSamplePlan,
  samplePlanSuffix,
} from '../samplePlan';
import { runQueryRows } from '../../data/runQuery';
import { SourceConfig } from '../../types';
import { TimeRange, dateTime } from '@grafana/data';

jest.mock('../../data/runQuery');
const mockRun = runQueryRows as jest.MockedFunction<typeof runQueryRows>;

const config = {
  datasourceUid: 'ds',
  database: 'default',
  logsTable: 'spec_logs',
  columns: { timestamp: 'Timestamp', partitionTimestamp: 'TimestampTime' },
  pruneWidenSeconds: 1,
} as unknown as SourceConfig;
const noTime = { ...config, columns: {} } as unknown as SourceConfig;
const conds = ['Timestamp >= $__fromTime AND Timestamp <= $__toTime', "ServiceName = 'auth'"];
const timeRange = { from: dateTime('2026-01-01T00:00:00Z'), to: dateTime('2026-01-08T00:00:00Z'), raw: { from: 'a', to: 'b' } } as TimeRange;

describe('buildSampleSource', () => {
  const base = { table: 'spec_logs', select: 'toString(x) AS value', conditions: conds, sampleSize: 5000 };

  it('default is the newest rows', () => {
    const sql = buildSampleSource(config, base).join('\n');
    expect(sql).toContain('ORDER BY Timestamp DESC');
    expect(sql).toContain('LIMIT 5000');
    expect(sql).not.toContain('UNION ALL');
  });

  it('sliced: 10 UNION ALL slices of 500 rows covering the range, with the same filters', () => {
    const sql = buildSampleSource(config, { ...base, plan: { kind: 'sliced', slices: 10 } }).join('\n');
    expect(sql.match(/UNION ALL/g)).toHaveLength(9);
    expect(sql.match(/LIMIT 500\)/g)).toHaveLength(10);
    expect(sql.match(/ServiceName = 'auth'/g)).toHaveLength(10);
    // first slice has no lower slice bound, last has no upper one; inner slices have both
    const slices = sql.split('UNION ALL');
    expect(slices[0]).toContain('Timestamp < toDateTime(');
    expect(slices[0]).not.toMatch(/Timestamp >= toDateTime\(toUnix/);
    expect(slices[9]).toMatch(/Timestamp >= toDateTime\(toUnix/);
    expect(slices[9]).not.toContain('Timestamp < toDateTime(');
    expect(slices[4]).toMatch(/Timestamp >= toDateTime\(toUnix/);
    expect(slices[4]).toContain('Timestamp < toDateTime(');
    // slice bounds also prune on the coarse partition column
    expect(slices[4]).toContain('TimestampTime >= toDateTime(');
    expect(slices[4]).toContain('TimestampTime <= toDateTime(');
    expect(slices[4]).toContain('intDiv(');
  });

  it('sliced without a time field falls back to LIMIT n', () => {
    const sql = buildSampleSource(noTime, { ...base, conditions: [], plan: { kind: 'sliced', slices: 10 } }).join('\n');
    expect(sql).not.toContain('UNION ALL');
    expect(sql).toContain('LIMIT 5000');
    expect(sql).not.toContain('ORDER BY');
  });

  it('native: SAMPLE fraction, filters, row cap, no ORDER BY', () => {
    const sql = buildSampleSource(config, { ...base, plan: { kind: 'native', fraction: 0.00133 } }).join('\n');
    expect(sql).toContain('FROM "default"."spec_logs" SAMPLE 0.00133');
    expect(sql).toContain("WHERE Timestamp >= $__fromTime AND Timestamp <= $__toTime AND ServiceName = 'auth'");
    expect(sql).toContain('LIMIT 5000');
    expect(sql).not.toContain('ORDER BY');
  });

  it('formats fractions as plain decimals', () => {
    expect(sampleFractionLiteral(0.0000800123)).toBe('0.00008');
    expect(sampleFractionLiteral(4e-9)).toBe('0.000000004');
    expect(sampleFractionLiteral(5)).toBe('1');
  });
});

describe('builders use the plan', () => {
  const plan = { kind: 'sliced', slices: 10 } as const;
  it('top values: sliced sample + distinct count window', () => {
    const sql = buildFieldTopValuesQuery(config, 'SeverityText', { table: 'spec_logs', conditions: conds, sampleSize: 5000, plan });
    expect(sql.match(/UNION ALL/g)).toHaveLength(9);
    expect(sql).toContain('count() OVER () AS ndistinct');
  });
  it('top values without a plan keeps the newest-rows shape', () => {
    const sql = buildFieldTopValuesQuery(config, 'SeverityText', { table: 'spec_logs', conditions: conds, sampleSize: 500 });
    expect(sql).toContain('LIMIT 500');
    expect(sql).not.toContain('UNION ALL');
  });
  it('batch, numeric stats and bars share the plan', () => {
    const t = [{ sqlExpr: 'SeverityNumber', numeric: true }];
    expect(buildFieldStatsBatchQuery(config, t, { table: 'spec_logs', conditions: conds, sampleSize: 5000, plan })).toContain('UNION ALL');
    expect(buildNumericStatsQuery(config, 'SeverityNumber', { table: 'spec_logs', conditions: conds, sampleSize: 5000, plan })).toContain('UNION ALL');
    const bars = buildNumericBarsQuery(config, [{ sqlExpr: 'SeverityNumber', plan: { start: 0, step: 1, n: 3 } as never }], {
      table: 'spec_logs',
      conditions: conds,
      sampleSize: 5000,
      plan,
    });
    expect(bars).toContain('UNION ALL');
    // a full-scan bars query (no sampleSize) is untouched
    expect(
      buildNumericBarsQuery(config, [{ sqlExpr: 'SeverityNumber', plan: { start: 0, step: 1, n: 3 } as never }], { table: 'spec_logs', conditions: conds })
    ).not.toContain('LIMIT');
  });
  it('time fields: one exact, unsampled aggregate', () => {
    const sql = buildTimeRangeStatsQuery(config, [{ sqlExpr: 'Timestamp', numeric: false, time: true }], { table: 'spec_logs', conditions: conds });
    expect(sql).toContain('minIf(v0');
    expect(sql).toContain('maxIf(v0');
    expect(sql).not.toContain('LIMIT');
    expect(sql).not.toContain('ORDER BY');
    expect(sql).toContain('max_execution_time');
  });
});

describe('decideSamplePlan', () => {
  const a = { sampleSize: 5000, hasTime: true, samplingKey: false };
  it('small matches: newest rows (exact up to the cap)', () => {
    expect(decideSamplePlan({ ...a, estimatedRows: 4000 })).toEqual({ kind: 'newest' });
    expect(decideSamplePlan({ ...a, samplingKey: true, estimatedRows: 100 })).toEqual({ kind: 'newest' });
  });
  it('large match without a sampling key: time slices', () => {
    expect(decideSamplePlan({ ...a, estimatedRows: 1e9 })).toEqual({ kind: 'sliced', slices: 10 });
    expect(decideSamplePlan({ ...a, estimatedRows: undefined })).toEqual({ kind: 'sliced', slices: 10 });
  });
  it('sampling key: native fraction aiming at 80% of the sample size', () => {
    const p = decideSamplePlan({ ...a, samplingKey: true, estimatedRows: 1e9 });
    expect(p.kind).toBe('native');
    expect((p as { fraction: number }).fraction).toBeCloseTo(4e-6, 9);
  });
  it('no time field and no key: newest', () => {
    expect(decideSamplePlan({ ...a, hasTime: false, estimatedRows: 1e9 })).toEqual({ kind: 'newest' });
  });
});

describe('isHighCardinality', () => {
  it('mostly unique values with a tiny top share', () => {
    expect(isHighCardinality({ distinct: 4900, total: 5000, topCount: 12 })).toBe(true);
  });
  it('not for categorical fields, small samples or a dominant value', () => {
    expect(isHighCardinality({ distinct: 4, total: 5000, topCount: 5000 })).toBe(false);
    expect(isHighCardinality({ distinct: 50, total: 60, topCount: 2 })).toBe(false);
    expect(isHighCardinality({ distinct: 3000, total: 5000, topCount: 3000 })).toBe(false);
  });
  it('caption suffix only for spread samples', () => {
    expect(samplePlanSuffix('sliced')).toBe(' across the time range');
    expect(samplePlanSuffix('native')).toBe(' across the time range');
    expect(samplePlanSuffix('newest')).toBe('');
    expect(samplePlanSuffix(undefined)).toBe('');
  });
});

describe('sampling key lookup + resolveSamplePlan', () => {
  beforeEach(() => {
    mockRun.mockReset();
    clearSamplingKeyCache();
  });
  it('queries system.tables for the table', () => {
    expect(buildSamplingKeyQuery(config, 'spec_logs')).toContain("name = 'spec_logs'");
  });
  it('caches the lookup per table', async () => {
    mockRun.mockResolvedValue([{ sampling_key: 'intHash32(rid)' }]);
    expect(await hasSamplingKey(config, 'spec_logs', timeRange)).toBe(true);
    expect(await hasSamplingKey(config, 'spec_logs', timeRange)).toBe(true);
    expect(mockRun).toHaveBeenCalledTimes(1);
  });
  it('an empty sampling key / a failed lookup means none (failure not cached)', async () => {
    mockRun.mockResolvedValueOnce([{ sampling_key: '' }]);
    expect(await hasSamplingKey(config, 'a', timeRange)).toBe(false);
    mockRun.mockRejectedValueOnce(new Error('boom'));
    expect(await hasSamplingKey(config, 'b', timeRange)).toBe(false);
    mockRun.mockResolvedValueOnce([{ sampling_key: 'k' }]);
    expect(await hasSamplingKey(config, 'b', timeRange)).toBe(true);
  });
  it('resolves native for a keyed large table, sliced otherwise', async () => {
    mockRun.mockImplementation(async ({ sql }) =>
      sql.includes('EXPLAIN ESTIMATE') ? [{ rows: 2e9 }] : [{ sampling_key: 'intHash32(rid)' }]
    );
    const keyed = await resolveSamplePlan(config, { table: 't1', conditions: conds, timeRange, sampleSize: 5000 });
    expect(keyed.kind).toBe('native');
    mockRun.mockImplementation(async ({ sql }) => (sql.includes('EXPLAIN ESTIMATE') ? [{ rows: 2e9 }] : [{ sampling_key: '' }]));
    const plain = await resolveSamplePlan(config, { table: 't2', conditions: conds, timeRange, sampleSize: 5000 });
    expect(plain).toEqual({ kind: 'sliced', slices: 10 });
  });
});
