/**
 * Metrics tab SQL (docs/spec/apm/metrics.md APM-MET-03): level, rate and histogram series over the
 * exporter's gauge / sum / histogram tables, for one service, with instance and search filters.
 *
 * Series = MetricName + Attributes + StartTimeUnix + instance. Cumulative counters become a rate
 * between the last points of consecutive buckets (a restart is a new series, never a negative
 * delta); histograms use the same deltas on Count / Sum / BucketCounts.
 */
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import { METRICS_GAUGE_TABLE, METRICS_HISTOGRAM_TABLE, METRICS_SUM_TABLE } from '../constants';

/** Rows the spanmetrics connector wrote: derived, never part of the Metrics tab. */
export const DERIVED_SCOPE = 'spanmetricsconnector';

/** The instance identity (APM-MET-03): instance id, else host name, else container id. */
export const INSTANCE_EXPR = `coalesce(nullIf(ResourceAttributes['service.instance.id'], ''), nullIf(ResourceAttributes['host.name'], ''), nullIf(ResourceAttributes['container.id'], ''), '(unnamed)')`;

/** Instances drawn at most in "split by instance" mode (APM-MET-05). */
export const MAX_SPLIT_INSTANCES = 10;
export const MAX_SELECTED_INSTANCES = 20;

export type MetricTable = 'gauge' | 'sum' | 'histogram';
export const TABLE_NAME: Record<MetricTable, string> = {
  gauge: METRICS_GAUGE_TABLE,
  sum: METRICS_SUM_TABLE,
  histogram: METRICS_HISTOGRAM_TABLE,
};

export interface MetricsScope {
  database: string;
  service: string;
  /** Search bar / pills / environment conditions that fit the metrics tables. */
  conditions: string[];
  /** Selected instances; empty = all. */
  instances: string[];
  bucketSeconds: number;
  /** One series per instance instead of the aggregate. */
  split: boolean;
}

/** What one series line of a panel reads and how it is aggregated. */
export interface SeriesSpec {
  /** Series name when `keyExpr` is not set. */
  label: string;
  /** SQL expression naming the series (e.g. `Attributes['jvm.thread.state']`); default: the label. */
  keyExpr?: string;
  table: MetricTable;
  metrics: string[];
  /** Extra SQL condition on the rows (attribute values). */
  where?: string;
  kind: 'level' | 'rate' | 'hist';
  /** Level: aggregation of the points of one series inside a bucket (default avg). */
  inner?: 'avg' | 'max';
  /** Level: across series of one instance (pools, states). Default sum. */
  within?: 'sum' | 'avg' | 'max';
  /** Across instances. Level default avg; rate / histogram default sum, avg = sum / instances in the bucket (per-instance fractions). */
  across?: 'sum' | 'avg' | 'max';
  /** Histogram column drawn. */
  stat?: 'per_s' | 'sum_per_s' | 'avg_v' | 'p50' | 'p95' | 'p99';
  /** Multiplier (per minute = 60, ms -> s = 0.001). */
  scale?: number;
}

/** SQL of one panel: every series spec as (t, k, value), unioned. */
export function panelSql(scope: MetricsScope, specs: SeriesSpec[]): string {
  const parts = specs.map((s) => seriesSql(scope, s));
  return parts.length === 1 ? parts[0] : parts.join('\nUNION ALL\n');
}

export function seriesSql(scope: MetricsScope, s: SeriesSpec): string {
  const key = seriesKey(scope, s);
  const scale = s.scale && s.scale !== 1 ? ` * ${s.scale}` : '';
  if (s.kind === 'level') {
    return `SELECT t, k, toFloat64(value${scale}) AS value FROM (${levelSql(scope, s, key)})`;
  }
  if (s.kind === 'rate') {
    return `SELECT t, k, toFloat64(per_s${scale}) AS value FROM (${rateSql(scope, s, key)})`;
  }
  return `SELECT t, k, toFloat64(${s.stat ?? 'per_s'}${scale}) AS value FROM (${histSql(scope, s, key)})`;
}

function seriesKey(scope: MetricsScope, s: SeriesSpec): string {
  const base = s.keyExpr ?? quoteString(s.label);
  return scope.split ? `concat(${base}, ' / ', substring(${INSTANCE_EXPR}, 1, 8))` : base;
}

function from(scope: MetricsScope, table: MetricTable): string {
  return `${quoteIdentifier(scope.database)}.${quoteIdentifier(TABLE_NAME[table])}`;
}

/** Service, derived rows, instance filter and the search conditions. */
export function scopeConditions(scope: MetricsScope): string[] {
  const out = [`ServiceName = ${quoteString(scope.service)}`, `ScopeName != ${quoteString(DERIVED_SCOPE)}`];
  if (scope.instances.length > 0) {
    out.push(`${INSTANCE_EXPR} IN (${scope.instances.map(quoteString).join(', ')})`);
  }
  return [...out, ...scope.conditions];
}

function metricCondition(s: SeriesSpec): string {
  const names = s.metrics.map(quoteString);
  const m = names.length === 1 ? `MetricName = ${names[0]}` : `MetricName IN (${names.join(', ')})`;
  return s.where ? `${m} AND ${s.where}` : m;
}

function bucketExpr(scope: MetricsScope): string {
  return `toStartOfInterval(TimeUnix, INTERVAL ${Math.round(scope.bucketSeconds)} SECOND)`;
}

/** Gauge / up-down level: inner over points, within over series of an instance, across instances. */
function levelSql(scope: MetricsScope, s: SeriesSpec, key: string): string {
  const where = [...scopeConditions(scope), 'TimeUnix >= $__fromTime AND TimeUnix <= $__toTime', metricCondition(s)];
  return `SELECT t, k, ${s.across ?? 'avg'}(v2) AS value FROM (
  SELECT t, k, inst, ${s.within ?? 'sum'}(v) AS v2 FROM (
    SELECT ${bucketExpr(scope)} AS t, ${key} AS k, ${INSTANCE_EXPR} AS inst, cityHash64(MetricName, Attributes) AS sid, ${s.inner ?? 'avg'}(Value) AS v
    FROM ${from(scope, s.table)}
    WHERE ${where.join('\n      AND ')}
    GROUP BY t, k, inst, sid)
  GROUP BY t, k, inst)
GROUP BY t, k ORDER BY k, t`;
}

/** Window look-back: one bucket before the range, so the first bucket has a previous point. */
function lookback(scope: MetricsScope): string {
  return `TimeUnix >= $__fromTime - INTERVAL ${Math.round(scope.bucketSeconds)} SECOND AND TimeUnix <= $__toTime`;
}

function firstBucket(scope: MetricsScope): string {
  return `t >= toStartOfInterval($__fromTime, INTERVAL ${Math.round(scope.bucketSeconds)} SECOND)`;
}

/**
 * Seconds a delta is spread over: the time since the previous point, at least one bucket. A series
 * born inside the bucket (restart, crash loop) reports its start-up burst a second after it starts;
 * dividing by that second would draw a spike as if the burst lasted the whole bucket.
 */
function elapsed(scope: MetricsScope): string {
  return `greatest(dateDiff('millisecond', pt, tm) / 1000, ${Math.max(1, Math.round(scope.bucketSeconds))})`;
}

/** `across: 'avg'`: the bucket's sum over instances divided by the instances that reported in it. */
function perInstance(s: SeriesSpec): string {
  return s.across === 'avg' ? ' / uniqExact(inst)' : '';
}

/** Cumulative counter -> per second, per elapsed time between the points (APM-MET-03 @RATE). */
function rateSql(scope: MetricsScope, s: SeriesSpec, key: string): string {
  const where = [...scopeConditions(scope), lookback(scope), 'AggregationTemporality != 1', metricCondition(s)];
  return `SELECT t, k, sum(inc / dt)${perInstance(s)} AS per_s FROM (
  SELECT t, k, sid, inst, c - p AS inc, ${elapsed(scope)} AS dt FROM (
    SELECT t, k, sid, inst, c, tm,
           lagInFrame(c, 1, 0) OVER w AS p,
           lagInFrame(tm, 1, st) OVER w AS pt,
           (lagInFrame(toNullable(c), 1) OVER w IS NULL AND st < $__fromTime - INTERVAL ${Math.round(scope.bucketSeconds)} SECOND) AS no_baseline,
           c < lagInFrame(c, 1, 0) OVER w AS reset
    FROM (
      SELECT ${bucketExpr(scope)} AS t, ${key} AS k, cityHash64(MetricName, Attributes, StartTimeUnix, ${INSTANCE_EXPR}) AS sid,
             any(${INSTANCE_EXPR}) AS inst, any(StartTimeUnix) AS st, argMax(Value, TimeUnix) AS c, max(TimeUnix) AS tm
      FROM ${from(scope, s.table)}
      WHERE ${where.join('\n        AND ')}
      GROUP BY t, k, sid)
    WINDOW w AS (PARTITION BY sid ORDER BY t))
  WHERE NOT no_baseline AND NOT reset AND ${firstBucket(scope)})
GROUP BY t, k ORDER BY k, t`;
}

/** Histogram bucket interpolation (the quantile of summed bucket counts). */
const QUANTILE_FN = `WITH (b, bd, q) -> if(arraySum(b) = 0 OR empty(bd), NULL, arrayMap(i -> if(i > length(bd), bd[length(bd)], (if(i = 1, least(0, bd[1]), bd[i - 1]) + (bd[i] - if(i = 1, least(0, bd[1]), bd[i - 1])) * (q * arraySum(b) - if(i = 1, 0, arrayCumSum(b)[i - 1])) / b[i])), [arrayFirstIndex(x -> x >= q * arraySum(b), arrayCumSum(b))])[1]) AS pq`;

/** Histogram deltas per bucket: throughput, sum rate, average and p50 / p95 / p99. */
function histSql(scope: MetricsScope, s: SeriesSpec, key: string): string {
  const div = perInstance(s);
  return histInner(scope, s, key, `t, k, sum(dc / dt)${div} AS per_s, sum(ds / dt)${div} AS sum_per_s, sum(ds) / nullIf(sum(dc), 0) AS avg_v,
       pq(sumForEach(db), any(bd), 0.5) AS p50, pq(sumForEach(db), any(bd), 0.95) AS p95, pq(sumForEach(db), any(bd), 0.99) AS p99`, 't, k, bd', 'k, t');
}

/** Histogram over the whole range, one row per key (operations table). */
export function histTableSql(scope: MetricsScope, s: SeriesSpec, key: string, errExpr: string, rangeSeconds: number): string {
  const inner = histInner(
    scope,
    s,
    key,
    `k, sum(dc) AS requests, sum(dc) / ${Math.max(1, Math.round(rangeSeconds))} AS per_s, sumIf(dc, is_err) / nullIf(sum(dc), 0) AS error_ratio,
       sum(ds) / nullIf(sum(dc), 0) AS avg_v, pq(sumForEach(db), any(bd), 0.5) AS p50, pq(sumForEach(db), any(bd), 0.95) AS p95, pq(sumForEach(db), any(bd), 0.99) AS p99`,
    'k, bd',
    'requests DESC LIMIT 50',
    errExpr
  );
  return inner;
}

function histInner(scope: MetricsScope, s: SeriesSpec, key: string, select: string, groupBy: string, orderBy: string, errExpr = '0'): string {
  const where = [...scopeConditions(scope), lookback(scope), 'AggregationTemporality != 1', metricCondition(s)];
  return `${QUANTILE_FN}
SELECT ${select}
FROM (
  SELECT t, k, sid, inst, bd, is_err,
         c - pc AS dc, s - ps AS ds, arrayMap((x, y) -> x - y, b, pb) AS db, ${elapsed(scope)} AS dt
  FROM (
    SELECT t, k, sid, inst, bd, is_err, st, c, s, b, tm,
           lagInFrame(c, 1, toUInt64(0)) OVER w AS pc, lagInFrame(s, 1, toFloat64(0)) OVER w AS ps,
           lagInFrame(b, 1, arrayResize(CAST([], 'Array(UInt64)'), length(b))) OVER w AS pb, lagInFrame(tm, 1, st) OVER w AS pt,
           (lagInFrame(toNullable(c), 1) OVER w IS NULL AND st < $__fromTime - INTERVAL ${Math.round(scope.bucketSeconds)} SECOND) AS no_baseline,
           c < lagInFrame(c, 1, toUInt64(0)) OVER w AS reset
    FROM (
      SELECT ${bucketExpr(scope)} AS t, ${key} AS k, cityHash64(MetricName, Attributes, StartTimeUnix, ${INSTANCE_EXPR}) AS sid,
             any(${INSTANCE_EXPR}) AS inst, any(StartTimeUnix) AS st, any(${errExpr}) AS is_err, any(ExplicitBounds) AS bd, argMax(Count, TimeUnix) AS c, argMax(Sum, TimeUnix) AS s,
             argMax(BucketCounts, TimeUnix) AS b, max(TimeUnix) AS tm
      FROM ${from(scope, 'histogram')}
      WHERE ${where.join('\n        AND ')}
      GROUP BY t, k, sid)
    WINDOW w AS (PARTITION BY sid ORDER BY t))
  WHERE NOT no_baseline AND NOT reset AND ${firstBucket(scope)})
GROUP BY ${groupBy} ORDER BY ${orderBy}`;
}
