import { dateTime } from '@grafana/data';
import { compareSeries, deltaPercent, formatDelta, isWorse, shiftPoints } from '../comparisonDelta';
import { dependencyInventoryQuery } from '../contracts/dependencies';
import { serviceInventoryQuery, serviceSparklinesQuery } from '../contracts/inventory';
import { isProbeRange } from '../contracts/probe';
import { rangeSecondsOf } from '../sql/buckets';
import { shiftRange } from '../pages/ServicePage';

describe('deltaPercent / formatDelta', () => {
  it('is relative to the previous value and null when it cannot be computed', () => {
    expect(deltaPercent(112, 100)).toBeCloseTo(12);
    expect(deltaPercent(50, 100)).toBeCloseTo(-50);
    expect(deltaPercent(5, 0)).toBeNull();
    expect(deltaPercent(null, 5)).toBeNull();
    expect(deltaPercent(5, undefined)).toBeNull();
  });

  it('formats a signed whole percent', () => {
    expect(formatDelta(12.4)).toBe('+12 %');
    expect(formatDelta(-3.2)).toBe('-3 %');
    expect(formatDelta(0.2)).toBe('0 %');
  });

  it('colours only a rise of a bigger-is-worse metric', () => {
    expect(isWorse(12, true)).toBe(true);
    expect(isWorse(-12, true)).toBe(false);
    expect(isWorse(0.2, true)).toBe(false);
    expect(isWorse(40, undefined)).toBe(false);
  });
});

describe('previous period series', () => {
  it('moves the points forward onto this range', () => {
    expect(shiftPoints([{ time: 1000, v: 1 }], 60)).toEqual([{ time: 61000, v: 1 }]);
    expect(shiftPoints(undefined, 60)).toEqual([]);
  });

  it('gives Spark no compare series when comparison is off or empty', () => {
    const pts = [{ time: 0, v: 2 }];
    expect(compareSeries(pts, 0, (p) => p.v)).toBeUndefined();
    expect(compareSeries([] as typeof pts, 60, (p) => p.v)).toBeUndefined();
    expect(compareSeries(pts, 60, (p) => p.v)).toEqual({ times: [60000], values: [2] });
  });
});

describe('the shifted-range input of the inventories', () => {
  const to = dateTime('2026-12-17T12:00:00Z');
  const range = (hours: number) => {
    const from = dateTime(to.valueOf() - hours * 3_600_000);
    return { from, to, raw: { from, to } };
  };
  const input = (rangeSeconds: number) => ({ database: 'otel', tracesTable: 'otel_traces', conditions: [], rangeSeconds });

  it.each([1, 6, 24])('keeps the duration of a %i h range, so the shifted query has the same probe mode', (hours) => {
    const current = range(hours);
    const previous = shiftRange(current, 86_400);
    expect(rangeSecondsOf(previous)).toBe(rangeSecondsOf(current));
    expect(isProbeRange(rangeSecondsOf(previous))).toBe(isProbeRange(rangeSecondsOf(current)));
  });

  it('uses the probe SQL above 3 h and the exact SQL below, both timed by the range macros', () => {
    const probe = dependencyInventoryQuery(input(6 * 3600)).sql;
    const exact = dependencyInventoryQuery(input(3600)).sql;
    expect(probe).toContain('$__fromTime + INTERVAL');
    expect(exact).not.toBe(probe);
    expect(serviceInventoryQuery(input(3600)).sql).toContain('$__fromTime');
    expect(serviceSparklinesQuery({ ...input(3600), bucketSeconds: 60, services: ['a'] }).sql).toContain("'a'");
  });
});
