import { chooseSource, referencedRawOnlyColumns } from '../sql/source';
import { histogramQuantile, smDeltaSql } from '../sql/spanmetrics';
import { environmentCondition, environmentOptions } from '../contracts/environments';
import { ENVIRONMENT_ALL, ENVIRONMENT_NOT_DEFINED } from '../constants';
import { resolveApmSettings } from '../settings';
import { DataView } from '../../types';

describe('chooseSource (DC-SHARED-02)', () => {
  it('uses spanmetrics when there are no conditions', () => {
    expect(chooseSource({ accepts: ['sm', 'raw'], conditions: [], bucketSeconds: 60 })).toBe('sm');
  });

  it('keeps spanmetrics for service and resource attribute filters', () => {
    const conditions = ["ServiceName = 'cart'", "ResourceAttributes['service.version'] = '3.2.0'"];
    expect(chooseSource({ accepts: ['sm', 'raw'], conditions, bucketSeconds: 300 })).toBe('sm');
  });

  it('falls back to raw spans for a span attribute filter', () => {
    const conditions = ["SpanAttributes['http.route'] = '/api/cart'"];
    expect(chooseSource({ accepts: ['sm', 'raw'], conditions })).toBe('raw');
  });

  it('falls back to raw spans for buckets finer than one flush', () => {
    expect(chooseSource({ accepts: ['sm', 'raw'], conditions: [], bucketSeconds: 30 })).toBe('raw');
  });

  it('uses the service graph only without filters', () => {
    expect(chooseSource({ accepts: ['sg', 'raw'], conditions: [] })).toBe('sg');
    expect(chooseSource({ accepts: ['sg', 'raw'], conditions: ["ServiceName = 'cart'"] })).toBe('raw');
  });

  it('ignores column names inside string literals', () => {
    expect(referencedRawOnlyColumns("ServiceName = 'SpanName Duration'")).toEqual([]);
    expect(referencedRawOnlyColumns("ResourceAttributes['x'] = 'it''s SpanKind'")).toEqual([]);
  });

  it('finds raw-only columns in compiled conditions', () => {
    expect(referencedRawOnlyColumns("(SpanName ILIKE '%cart%' OR Duration > 5)")).toEqual(['SpanName', 'Duration']);
    expect(referencedRawOnlyColumns('`StatusCode` = 1')).toEqual(['StatusCode']);
  });
});

describe('histogramQuantile', () => {
  const bounds = [10, 50, 100];
  it('interpolates inside the bucket that holds the rank', () => {
    // 100 values: 50 in (0,10], 50 in (10,50]; p75 = halfway through the second bucket.
    expect(histogramQuantile([50, 50, 0, 0], bounds, 0.75)).toBeCloseTo(30);
  });
  it('answers the lower bound for the overflow bucket', () => {
    expect(histogramQuantile([0, 0, 0, 10], bounds, 0.99)).toBe(100);
  });
  it('is null with no data', () => {
    expect(histogramQuantile([0, 0, 0, 0], bounds, 0.5)).toBeNull();
  });
});

describe('smDeltaSql', () => {
  const sql = smDeltaSql({ database: 'otel', conditions: ["ServiceName = 'cart'"], transactionsOnly: true });
  it('partitions series by attributes, resource and start time', () => {
    expect(sql).toContain('PARTITION BY Attributes, ResourceAttributes, StartTimeUnix');
  });
  it('reads one flush interval of baseline before the range', () => {
    expect(sql).toContain('TimeUnix > $__fromTime - INTERVAL 120 SECOND');
  });
  it('filters transaction kinds with the spanmetrics spelling', () => {
    expect(sql).toContain("'SPAN_KIND_SERVER', 'SPAN_KIND_CONSUMER'");
  });
});

describe('environments (DC-INV-04, DC-SHARED-03)', () => {
  it('orders All, named, then Not defined', () => {
    expect(environmentOptions(['prod', '', 'dev'])).toEqual([ENVIRONMENT_ALL, 'dev', 'prod', ENVIRONMENT_NOT_DEFINED]);
  });
  it('adds no condition for All', () => {
    expect(environmentCondition(ENVIRONMENT_ALL)).toBeNull();
  });
  it('matches empty attributes for Not defined', () => {
    expect(environmentCondition(ENVIRONMENT_NOT_DEFINED)).toMatch(/= ''$/);
  });
  it('reads the new semconv name first', () => {
    expect(environmentCondition('prod')).toContain("'deployment.environment.name'");
  });
});

describe('resolveApmSettings', () => {
  const view = (id: string, table: string, origin: 'shared' | 'personal'): DataView =>
    ({ id, name: id, logsTable: table, origin, database: 'otel' }) as DataView;
  it('prefers the configured view', () => {
    const views = [view('a', 'otel_traces', 'shared'), view('b', 'otel_traces', 'shared')];
    expect(resolveApmSettings({ tracesViewId: 'b' }, views).tracesView?.id).toBe('b');
  });
  it('falls back to a shared view on the exporter table', () => {
    const views = [view('p', 'otel_traces', 'personal'), view('s', 'otel_traces', 'shared'), view('l', 'otel_logs', 'shared')];
    const resolved = resolveApmSettings({}, views);
    expect(resolved.tracesView?.id).toBe('s');
    expect(resolved.logsView?.id).toBe('l');
  });
  it('picks the logs view next to the traces view (same source and database)', () => {
    const at = (v: DataView, ds: string, db: string) => ({ ...v, datasourceUid: ds, database: db });
    const views = [
      at(view('other-logs', 'otel_logs', 'shared'), 'dev', 'default'),
      at(view('traces', 'otel_traces', 'shared'), 'lab', 'otel'),
      at(view('lab-logs', 'otel_logs', 'shared'), 'lab', 'otel'),
    ];
    expect(resolveApmSettings({}, views).logsView?.id).toBe('lab-logs');
  });
});
