/**
 * The SQL a rule evaluates (DC-ALERT-03..05, docs/spec/apm/rebase/signals-alerts.md). One row per
 * group (service, transaction): `time`, string label columns, `value`. Grafana turns the label
 * columns into alert instance labels and a Reduce + Threshold expression decides firing.
 *
 * Windows are relative to now(), not to the panel range: an alert looks at the last `window`.
 * Spanmetrics (SM) cumulative points are turned into a window delta (value at the latest flush
 * minus value at the flush `window` earlier, +5 s tolerance: the flush instants drift by ns and
 * without it the baseline falls one flush early and the delta covers window + 60 s).
 */
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import {
  METRICS_HISTOGRAM_TABLE,
  METRICS_SUM_TABLE,
  RAW_KIND,
  RAW_STATUS_ERROR,
  RES_ATTR,
  SM_ATTR,
  SM_CALLS_METRIC,
  SM_DURATION_METRIC,
  SM_KIND,
  SM_STATUS_ERROR,
  TRACES_TABLE,
} from '../constants';
import { environmentCondition } from '../contracts/environments';
import { firstResourceAttr, RAW_ENVIRONMENT, RAW_TRANSACTION_TYPE } from '../sql/raw';
import { ALERT_MIN_SM_WINDOW_SECONDS, GROUP_BY_FIELDS } from './constants';
import { baselineScoreSql } from './baselineExecutor';
import { effectiveGroupBy } from './groupBy';
import { GroupByField, RuleParams } from './types';
import { windowSeconds } from './window';

/** Label columns of every executor row. */
export const ALERT_LABEL_COLUMNS = { service: 'service', environment: 'environment', type: 'type', transaction: 'transaction' } as const;

/** How far back the latest flush is looked up (a flush is written every 60 s). */
const LATEST_FLUSH_LOOKBACK_SECONDS = 600;
/** The baseline flush is looked up this much after `t1 - window` (flush instants drift by ns). */
const BASELINE_SLACK_SECONDS = 5;
/** Points are read from this much before the baseline so it exists. */
const BASELINE_READ_SECONDS = 90;
const EXCEPTION_EVENT = 'exception';
const LATEST = 't1';
/** Spanmetrics carry the span's resource: the environment reads the same attributes as on raw spans. */
const SM_ENV = firstResourceAttr(RES_ATTR.environment);
/** Transaction type from the spanmetrics span kind (SERVER = request, CONSUMER = messaging). */
const SM_TYPE = `multiIf(kind = ${quoteString(SM_KIND.consumer)}, 'messaging', kind = ${quoteString(SM_KIND.server)}, 'request', 'unknown')`;
/** Label columns of the final SELECT over the `g` CTE. */
const LABELS_FROM_G = `gsvc AS ${ALERT_LABEL_COLUMNS.service}, genv AS ${ALERT_LABEL_COLUMNS.environment}, gtype AS ${ALERT_LABEL_COLUMNS.type}, gname AS ${ALERT_LABEL_COLUMNS.transaction}`;

export type ExecutorSource = 'sm' | 'raw';

/**
 * SM answers latency and failed rate when the window covers a few flushes; error events are raw
 * only, and so is a KQL filter (it may read any span column).
 */
export function executorSource(params: RuleParams): ExecutorSource {
  if (params.kind === 'errorCount' || params.kind === 'baseline' || params.kqlCondition) {
    return 'raw';
  }
  return windowSeconds(params) >= ALERT_MIN_SM_WINDOW_SECONDS ? 'sm' : 'raw';
}

/** The query text for a rule: `value` is ms (latency), percent (failed rate) or a count (errors). */
export function executorSql(database: string, params: RuleParams): string {
  const source = executorSource(params);
  switch (params.kind) {
    case 'latency':
      return source === 'sm' ? smLatencySql(database, params) : rawLatencySql(database, params);
    case 'failedRate':
      return source === 'sm' ? smFailedRateSql(database, params) : rawFailedRateSql(database, params);
    case 'errorCount':
      return rawErrorCountSql(database, params);
    case 'baseline':
      return baselineScoreSql(database, params, ALERT_LABEL_COLUMNS);
  }
}

function smLatencySql(database: string, p: RuleParams): string {
  const win = windowSeconds(p);
  const base = baseTime(win);
  const hist = table(database, METRICS_HISTOGRAM_TABLE);
  const q = p.aggregation === 'p99' ? 0.99 : 0.95;
  const value =
    p.aggregation === 'avg'
      ? 'round(tot / cnt, 2)'
      : `round(if(i = 0, 0, if(i > length(bounds), bounds[length(bounds)],
      if(i = 1, 0, bounds[i - 1]) + (bounds[i] - if(i = 1, 0, bounds[i - 1])) * (cnt * ${q} - if(i = 1, 0, arrayCumSum(buckets)[i - 1])) / buckets[i])), 1)`;
  return `WITH ${latestFlush(hist, SM_DURATION_METRIC)}
, s AS (
  SELECT ServiceName AS svc, ${SM_ENV} AS env, Attributes[${quoteString(SM_ATTR.spanKind)}] AS kind,
    Attributes[${quoteString(SM_ATTR.spanName)}] AS name,
    cityHash64(Attributes, StartTimeUnix) AS sid,
    argMaxIf(Count, TimeUnix, TimeUnix <= ${LATEST}) AS c1,
    argMaxIf(Sum, TimeUnix, TimeUnix <= ${LATEST}) AS s1,
    argMaxIf(BucketCounts, TimeUnix, TimeUnix <= ${LATEST}) AS b1,
    countIf(TimeUnix <= ${base}) AS has_base,
    argMaxIf(Count, TimeUnix, TimeUnix <= ${base}) AS c0,
    argMaxIf(Sum, TimeUnix, TimeUnix <= ${base}) AS s0,
    argMaxIf(BucketCounts, TimeUnix, TimeUnix <= ${base}) AS b0,
    argMax(ExplicitBounds, TimeUnix) AS bounds
  FROM ${hist}
  WHERE ${smWhere(SM_DURATION_METRIC, p, win)}
  GROUP BY svc, env, kind, name, sid),
d AS (
  SELECT svc, env, kind, name, c1 - c0 AS dc, s1 - s0 AS ds,
    arrayMap((x, i) -> x - if(has_base > 0, b0[i], 0), b1, arrayEnumerate(b1)) AS db, bounds
  FROM s),
g AS (
  SELECT ${smGroup(p).select}, sum(dc) AS cnt, sum(ds) AS tot, sumForEach(db) AS buckets, any(bounds) AS bounds,
    arrayFirstIndex(x -> x >= cnt * ${q}, arrayCumSum(buckets)) AS i
  FROM d ${smGroup(p).groupBy} HAVING cnt > 0)
SELECT now() AS time, ${LABELS_FROM_G}, ${value} AS value
FROM g
ORDER BY value DESC
LIMIT 1000`;
}

function smFailedRateSql(database: string, p: RuleParams): string {
  const win = windowSeconds(p);
  const sums = table(database, METRICS_SUM_TABLE);
  return `WITH ${latestFlush(sums, SM_CALLS_METRIC)}
, s AS (
  SELECT ServiceName AS svc, ${SM_ENV} AS env, Attributes[${quoteString(SM_ATTR.spanKind)}] AS kind,
    Attributes[${quoteString(SM_ATTR.spanName)}] AS name,
    Attributes[${quoteString(SM_ATTR.statusCode)}] AS sc, cityHash64(Attributes, StartTimeUnix) AS sid,
    argMaxIf(Value, TimeUnix, TimeUnix <= ${LATEST}) AS v1,
    argMaxIf(Value, TimeUnix, TimeUnix <= ${baseTime(win)}) AS v0
  FROM ${sums}
  WHERE ${smWhere(SM_CALLS_METRIC, p, win)}
  GROUP BY svc, env, kind, name, sc, sid)
SELECT now() AS time, ${LABELS_FROM_G}, value
FROM (
  SELECT ${smGroup(p).select},
    sumIf(v1 - v0, sc = ${quoteString(SM_STATUS_ERROR)}) AS failed,
    sumIf(v1 - v0, sc != ${quoteString(SM_STATUS_ERROR)}) AS ok,
    round(100 * failed / (failed + ok), 2) AS value
  FROM s
  ${smGroup(p).groupBy}
  HAVING failed + ok > 0)
ORDER BY value DESC
LIMIT 1000`;
}

function rawLatencySql(database: string, p: RuleParams): string {
  const agg = p.aggregation === 'avg' ? 'avg(Duration)' : `quantile(${p.aggregation === 'p99' ? 0.99 : 0.95})(Duration)`;
  return `SELECT now() AS time, ${rawGroup(p).select},
  round(${agg} / 1e6, 2) AS value
FROM ${table(database, TRACES_TABLE)}
WHERE ${rawWhere(p)}
${rawGroup(p).groupBy}
HAVING count() > 0
ORDER BY value DESC
LIMIT 1000`;
}

function rawFailedRateSql(database: string, p: RuleParams): string {
  return `SELECT now() AS time, ${rawGroup(p).select},
  round(100 * countIf(StatusCode = ${quoteString(RAW_STATUS_ERROR)}) / count(), 2) AS value
FROM ${table(database, TRACES_TABLE)}
WHERE ${rawWhere(p)}
${rawGroup(p).groupBy}
HAVING count() > 0
ORDER BY value DESC
LIMIT 1000`;
}

/** Exception events in the window, per service (Kibana's error count; grouping by exception type is the Errors tab's job). */
function rawErrorCountSql(database: string, p: RuleParams): string {
  const env = environmentCondition(p.environment);
  const where = [
    `Timestamp >= now64(9) - toIntervalSecond(${windowSeconds(p)})`,
    `has(Events.Name, ${quoteString(EXCEPTION_EVENT)})`,
    `ServiceName = ${quoteString(p.service)}`,
    ...(env ? [env] : []),
    ...(p.kqlCondition ? [`(${p.kqlCondition})`] : []),
  ];
  return `SELECT now() AS time, ${rawGroup(p).select},
  sum(countEqual(Events.Name, ${quoteString(EXCEPTION_EVENT)})) AS value
FROM ${table(database, TRACES_TABLE)}
WHERE ${where.join('\n  AND ')}
${rawGroup(p).groupBy}
HAVING value > 0`;
}

/** `t1`: the latest flush instant of the metric, the end of every SM window. */
function latestFlush(tableName: string, metric: string): string {
  return `(SELECT max(TimeUnix) FROM ${tableName}
  WHERE MetricName = ${quoteString(metric)} AND TimeUnix > now64(9) - toIntervalSecond(${LATEST_FLUSH_LOOKBACK_SECONDS})) AS ${LATEST}`;
}

/** Row filters of the SM executors: metric, kind, service, name, environment and the read window. */
function smWhere(metric: string, p: RuleParams, win: number): string {
  const env = environmentCondition(p.environment);
  const kinds = smKinds(p.transactionType);
  return [
    `MetricName = ${quoteString(metric)}`,
    `Attributes[${quoteString(SM_ATTR.spanKind)}] IN (${kinds.map(quoteString).join(', ')})`,
    `TimeUnix BETWEEN ${LATEST} - toIntervalSecond(${win + BASELINE_READ_SECONDS}) AND ${LATEST}`,
    `ServiceName = ${quoteString(p.service)}`,
    ...(p.transactionName ? [`Attributes[${quoteString(SM_ATTR.spanName)}] = ${quoteString(p.transactionName)}`] : []),
    ...(env ? [env] : []),
  ].join('\n    AND ');
}

function rawWhere(p: RuleParams): string {
  const env = environmentCondition(p.environment);
  const kinds = rawKinds(p.transactionType);
  return [
    `Timestamp >= now64(9) - toIntervalSecond(${windowSeconds(p)})`,
    `SpanKind IN (${kinds.map(quoteString).join(', ')})`,
    `ServiceName = ${quoteString(p.service)}`,
    ...(p.transactionName ? [`SpanName = ${quoteString(p.transactionName)}`] : []),
    ...(env ? [env] : []),
    ...(p.kqlCondition ? [`(${p.kqlCondition})`] : []),
  ].join('\n  AND ');
}

/** Raw span expression and label column of each group-by field. */
const RAW_GROUP_EXPR: Record<GroupByField, { column: string; expr: string }> = {
  [GROUP_BY_FIELDS.service]: { column: ALERT_LABEL_COLUMNS.service, expr: 'ServiceName' },
  [GROUP_BY_FIELDS.environment]: { column: ALERT_LABEL_COLUMNS.environment, expr: RAW_ENVIRONMENT },
  [GROUP_BY_FIELDS.type]: { column: ALERT_LABEL_COLUMNS.type, expr: RAW_TRANSACTION_TYPE },
  [GROUP_BY_FIELDS.name]: { column: ALERT_LABEL_COLUMNS.transaction, expr: 'SpanName' },
};
const GROUP_ORDER = Object.keys(RAW_GROUP_EXPR) as GroupByField[];

/** SELECT list of the label columns (a column not grouped by is an empty label) and the GROUP BY clause. */
export function rawGroup(p: RuleParams): { select: string; groupBy: string } {
  const by = effectiveGroupBy(p);
  const select = GROUP_ORDER.map((f) =>
    by.includes(f) ? `${RAW_GROUP_EXPR[f].expr} AS ${RAW_GROUP_EXPR[f].column}` : `'' AS ${RAW_GROUP_EXPR[f].column}`
  );
  const groupBy = by.length > 0 ? `GROUP BY ${by.map((f) => RAW_GROUP_EXPR[f].column).join(', ')}` : '';
  return { select: select.join(', '), groupBy };
}

/** Same for the spanmetrics CTEs: `g` carries the label columns as gsvc / genv / gtype / gname. */
function smGroup(p: RuleParams): { select: string; groupBy: string } {
  const by = effectiveGroupBy(p);
  const parts: Array<[GroupByField, string, string]> = [
    [GROUP_BY_FIELDS.service, 'svc', 'gsvc'],
    [GROUP_BY_FIELDS.environment, 'env', 'genv'],
    [GROUP_BY_FIELDS.type, SM_TYPE, 'gtype'],
    [GROUP_BY_FIELDS.name, 'name', 'gname'],
  ];
  const select = parts.map(([f, expr, alias]) => (by.includes(f) ? `${expr} AS ${alias}` : `'' AS ${alias}`));
  const keys = parts.filter(([f]) => by.includes(f)).map(([, expr]) => expr);
  return { select: select.join(', '), groupBy: keys.length > 0 ? `GROUP BY ${keys.join(', ')}` : '' };
}

/** 'request' = SERVER spans, 'messaging' = CONSUMER spans (the rebase's derivation from SpanKind); else both. */
export function smKinds(type: string): string[] {
  if (type === 'request') {
    return [SM_KIND.server];
  }
  return type === 'messaging' ? [SM_KIND.consumer] : [SM_KIND.server, SM_KIND.consumer];
}

export function rawKinds(type: string): string[] {
  if (type === 'request') {
    return [RAW_KIND.server];
  }
  return type === 'messaging' ? [RAW_KIND.consumer] : [RAW_KIND.server, RAW_KIND.consumer];
}

/** The baseline flush instant: `window` before the latest flush, plus the slack. */
function baseTime(win: number): string {
  return `${LATEST} - toIntervalSecond(${win}) + toIntervalSecond(${BASELINE_SLACK_SECONDS})`;
}

function table(database: string, name: string): string {
  return `${quoteIdentifier(database)}.${quoteIdentifier(name)}`;
}
