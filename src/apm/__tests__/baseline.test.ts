import { baselineScoreSql } from '../alerts/baselineExecutor';
import { ALERT_LABEL_COLUMNS, executorSource, executorSql } from '../alerts/executors';
import { buildRule, defaultParams, parseRule } from '../alerts/ruleModel';
import { baselineRing } from '../baseline/ring';
import {
  BASELINE_LEVELS,
  BASELINE_WINDOWS,
  deviation,
  expectedBand,
  levelOf,
  median,
  scoreServices,
  serviceHealth,
  WindowStat,
} from '../baseline/model';
import { baselineSql } from '../contracts/baseline';
import { HealthScores, sortServices } from '../servicesTable';
import { ServiceRow } from '../contracts/inventory';

const win = (window: number, calls: number, ms = calls * 100, failures = 0): WindowStat => ({
  window,
  calls,
  failures,
  sumMs: ms,
});
const steady = (calls = 600) => BASELINE_WINDOWS.slice(0, 3).map((w) => win(w, calls));

describe('baseline model', () => {
  it('median and MAD floor', () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(median([])).toBe(0);
  });

  it('a flat baseline does not flap on small changes (MAD floor)', () => {
    const d = deviation('latency', 105, [100, 100, 100]);
    expect(d.score).toBeLessThan(1);
  });

  it('scores a big latency rise high and ignores a latency drop', () => {
    expect(deviation('latency', 400, [100, 100, 100]).score).toBeGreaterThan(12);
    expect(deviation('latency', 10, [100, 100, 100]).score).toBe(0);
  });

  it('throughput deviates in both directions', () => {
    expect(deviation('throughput', 0, [10, 10, 10]).score).toBeGreaterThan(5);
    expect(deviation('throughput', 30, [10, 10, 10]).score).toBeGreaterThan(5);
  });

  it('maps scores to levels from one table', () => {
    expect(BASELINE_LEVELS.map((l) => l.id)).toEqual(['critical', 'major', 'minor', 'warning', 'low']);
    expect([0, 2.9, 3, 5, 8, 12, 99].map(levelOf)).toEqual([
      'low',
      'low',
      'warning',
      'minor',
      'major',
      'critical',
      'critical',
    ]);
  });

  it('says not enough history with fewer than 3 busy baseline windows', () => {
    expect(serviceHealth('a', [win(0, 600), win(24, 600), win(23, 600)]).insufficient).toBe(true);
    expect(serviceHealth('a', [win(0, 600), ...steady(5)]).insufficient).toBe(true);
    expect(serviceHealth('a', [win(0, 600), win(5, 600), ...steady()]).insufficient).toBe(false);
  });

  it('flags a latency spike on a steady service, with the worst metric for the tooltip', () => {
    const h = serviceHealth('a', [win(0, 600, 600 * 800), ...steady()]);
    expect(h.level).toBe('critical');
    expect(h.worst?.metric).toBe('latency');
    expect(h.worst?.baseline).toBe(100);
  });

  it('a quiet current hour is judged on throughput only', () => {
    const h = serviceHealth('a', [win(0, 2, 2 * 9000), ...steady()]);
    expect(h.metrics.map((m) => m.metric)).toEqual(['throughput']);
  });

  it('groups query rows per service', () => {
    const rows = [...steady().map((w) => ({ service: 'x', ...w })), { service: 'y', ...win(0, 5) }];
    const scored = scoreServices(rows);
    expect(scored.get('x')?.insufficient).toBe(false);
    expect(scored.get('y')?.insufficient).toBe(true);
  });

  it('expected band is median +/- 3 sigma and never negative', () => {
    const b = expectedBand('latency', [100, 100, 100]);
    expect(b.median).toBe(100);
    expect(b.high).toBeGreaterThan(100);
    expect(b.low).toBeGreaterThanOrEqual(0);
  });

  it('the map ring starts at warning', () => {
    const quiet = serviceHealth('a', [win(0, 600), ...steady()]);
    expect(baselineRing(quiet)).toBeUndefined();
    expect(baselineRing(serviceHealth('a', [win(0, 600, 600 * 800), ...steady()]))).toBe(BASELINE_LEVELS[0].color);
    expect(baselineRing(undefined)).toBeUndefined();
  });
});

describe('baseline SQL', () => {
  const input = { database: 'otel', tracesTable: 'otel_traces', conditions: ["ServiceName = 'a'"] };

  it('one grouped query that reads only the current and baseline windows', () => {
    const sql = baselineSql(input);
    expect(sql).toContain('GROUP BY service, win');
    expect(sql).toContain('$__toTime - INTERVAL 3600 SECOND');
    expect(sql).toContain('$__toTime - INTERVAL 90000 SECOND');
    expect(sql).not.toContain('$__toTime - INTERVAL 183600 SECOND');
    expect(sql).toContain("ServiceName = 'a'");
  });

  it('alert executor reads raw spans and returns one score value', () => {
    const p = defaultParams('baseline', {
      service: 'cart',
      environment: 'ENVIRONMENT_ALL',
      transactionType: 'request',
    });
    expect(p.groupBy).toEqual(['service.name']);
    expect(p.transactionType).toBe('');
    expect(executorSource(p)).toBe('raw');
    const sql = executorSql('otel', p);
    expect(sql).toBe(baselineScoreSql('otel', p, ALERT_LABEL_COLUMNS));
    expect(sql).toContain("ServiceName = 'cart'");
    expect(sql).toContain('median(abs(lat - ml))');
    expect(sql).toContain('WHERE n >= 3');
    expect(sql).toContain('AS value');
  });

  it('builds and parses a baseline rule', () => {
    const p = defaultParams('baseline', { service: 'cart', environment: 'ENVIRONMENT_ALL', transactionType: '' });
    expect(p.threshold).toBe(3);
    const rule = buildRule(p, { datasourceUid: 'ds', database: 'otel' }) as {
      labels: Record<string, string>;
      annotations: Record<string, string>;
    };
    expect(rule.labels.apm_kind).toBe('apm.baseline_deviation');
    expect(parseRule({ ...rule, uid: 'u', title: 't', ruleGroup: 'g' })?.params.kind).toBe('baseline');
  });
});

describe('Health sort', () => {
  const row = (service: string): ServiceRow => ({
    service,
    transactionType: 'request',
    latencyMs: 1,
    throughput: 1,
    failureRate: 0,
    language: '',
    environments: [],
  });
  it('sorts by score, services without a score last', () => {
    const health: HealthScores = new Map([
      ['a', serviceHealth('a', [win(0, 600), ...steady()])],
      ['b', serviceHealth('b', [win(0, 600, 600 * 800), ...steady()])],
      ['c', serviceHealth('c', [])],
    ]);
    const sorted = sortServices(
      [row('a'), row('c'), row('b')],
      { field: 'health', direction: 'desc' },
      new Map(),
      health
    );
    expect(sorted.map((r) => r.service)).toEqual(['b', 'a', 'c']);
  });
});
