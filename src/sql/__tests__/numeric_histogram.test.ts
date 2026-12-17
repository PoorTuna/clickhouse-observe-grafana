/** R11 item 9a: nice-edge planning and labelling of numeric distributions, plus the exact bars query. */
import { histogramFromCounts, niceStep, planHistogram } from '../numericHistogram';
import { buildNumericBarsQuery, parseNumericBarsRow } from '../fieldStats';
import { DEFAULT_SOURCE_CONFIG, SourceConfig } from '../../types';

const config: SourceConfig = { ...DEFAULT_SOURCE_CONFIG, datasourceUid: 'ds', database: 'default', logsTable: 'spec_logs' };

describe('niceStep', () => {
  it('rounds up to 1 / 2 / 2.5 / 5 x 10^k', () => {
    expect(niceStep(0.7, false)).toBe(1);
    expect(niceStep(1.3, false)).toBe(2);
    expect(niceStep(2.3, false)).toBe(2.5);
    expect(niceStep(4, false)).toBe(5);
    expect(niceStep(6, false)).toBe(10);
    expect(niceStep(130, false)).toBe(200);
  });
  it('integer steps are whole numbers, at least 1', () => {
    expect(niceStep(0.1, true)).toBe(1);
    expect(niceStep(2.3, true)).toBe(5);
    expect(niceStep(25, true)).toBe(25);
  });
});

describe('planHistogram', () => {
  it('integer field with few values: one bar per integer', () => {
    const plan = planHistogram({ min: 5, max: 17, integer: true, count: 100 })!;
    expect(plan).toMatchObject({ integer: true, step: 1, start: 5, n: 13 });
  });

  it('float field: nice edges that contain min and max, 6-15 bars', () => {
    const plan = planHistogram({ min: 0.13, max: 97.4, count: 100 })!;
    expect(plan.step).toBe(10);
    expect(plan.start).toBe(0);
    expect(plan.n).toBe(10);
    expect(plan.start + plan.n * plan.step).toBeGreaterThanOrEqual(97.4);
  });

  it('negative ranges get nice edges too', () => {
    const plan = planHistogram({ min: -23, max: 41, count: 10 })!;
    expect(plan.start).toBe(-25);
    expect(plan.step).toBe(5);
  });

  it('wide integer range: integer step, last bar holds the max', () => {
    const plan = planHistogram({ min: 3, max: 9876, integer: true, count: 10 })!;
    expect(Number.isInteger(plan.step)).toBe(true);
    expect(plan.start + plan.n * plan.step).toBeGreaterThan(9876);
  });

  it('a far outlier is clipped at the 99th percentile, with an open-ended bar', () => {
    const plan = planHistogram({ min: 1, max: 60000, p01: 3, p99: 900, integer: true, count: 1000 })!;
    expect(plan.clipHigh).toBe(true);
    expect(plan.clipLow).toBe(false);
    expect(plan.start + plan.n * plan.step).toBeLessThan(2000);
  });

  it('a moderate tail is not clipped', () => {
    const plan = planHistogram({ min: 0, max: 130, p01: 2, p99: 100, count: 1000 })!;
    expect(plan.clipHigh).toBe(false);
  });

  it('single value and no values give no plan', () => {
    expect(planHistogram({ min: 4, max: 4, count: 10 })).toBeNull();
    expect(planHistogram({ min: 0, max: 0, count: 0 })).toBeNull();
    expect(planHistogram({ min: NaN, max: 1, count: 3 })).toBeNull();
  });
});

describe('histogramFromCounts', () => {
  it('labels integer bars by value and ticks them in the bar centre', () => {
    const plan = planHistogram({ min: 5, max: 9, integer: true, count: 10 })!;
    const h = histogramFromCounts(plan, [0, 3, 0, 0, 5, 2, 0]);
    expect(h.bars.map((b) => [b.label, b.count])).toEqual([
      ['5', 3],
      ['6', 0],
      ['7', 0],
      ['8', 5],
      ['9', 2],
    ]);
    expect(h.ticks[0]).toEqual({ pos: 0.1, text: '5' });
  });

  it('integer ranges of width > 1 are labelled inclusively', () => {
    const plan = { integer: true, step: 10, start: 0, n: 3, clipLow: false, clipHigh: false };
    const h = histogramFromCounts(plan, [0, 1, 2, 3, 0]);
    expect(h.bars.map((b) => b.label)).toEqual(['0 - 9', '10 - 19', '20 - 29']);
  });

  it('open-ended bars carry the clipped tail; unclipped stray counts fold into the end bars', () => {
    const clipped = histogramFromCounts({ integer: false, step: 5, start: 0, n: 2, clipLow: false, clipHigh: true }, [0, 4, 6, 9]);
    expect(clipped.bars.map((b) => [b.label, b.count, b.open])).toEqual([
      ['0 - 5', 4, undefined],
      ['5 - 10', 6, undefined],
      ['≥ 10', 9, 'high'],
    ]);
    const folded = histogramFromCounts({ integer: false, step: 5, start: 0, n: 2, clipLow: false, clipHigh: false }, [1, 4, 6, 2]);
    expect(folded.bars.map((b) => b.count)).toEqual([5, 8]);
  });

  it('decimal steps keep their decimals in labels', () => {
    const plan = planHistogram({ min: 0.01, max: 0.42, count: 50 })!;
    const h = histogramFromCounts(plan, new Array(plan.n + 2).fill(1));
    expect(h.bars[0].label).toMatch(/^0 - 0\.0\d$/);
  });
});

describe('buildNumericBarsQuery / parseNumericBarsRow', () => {
  const plan = { integer: true, step: 1, start: -2, n: 5, clipLow: false, clipHigh: false };
  it('counts exact slots over the same sample', () => {
    const sql = buildNumericBarsQuery(config, [{ sqlExpr: 'SeverityNumber', plan }], {
      table: 'spec_logs',
      conditions: ['x > 1'],
      sampleSize: 5000,
    });
    expect(sql).toContain('LIMIT 5000');
    expect(sql).toContain('WHERE x > 1');
    expect(sql).toContain('x0 < (-2)');
    expect(sql).toContain('sumMap(');
    expect(sql).not.toContain('max_rows_to_read');
  });
  it('a scan has no sample and runs under the scan budget', () => {
    const sql = buildNumericBarsQuery(config, [{ sqlExpr: 'a', plan }], { table: 'spec_logs', conditions: [] });
    expect(sql).not.toMatch(/\bLIMIT\b/);
    expect(sql).toContain('max_rows_to_read = 20000000');
  });
  it('parses slot counts (array or JSON text) into a histogram', () => {
    const [h] = parseNumericBarsRow({ bk0: '[1,2,3]', bc0: [4, 5, 6] }, [plan]);
    expect(h?.bars.map((b) => b.count)).toEqual([4 + 0, 5, 6, 0, 0]);
    expect(parseNumericBarsRow(undefined, [plan])).toEqual([undefined]);
  });
});
