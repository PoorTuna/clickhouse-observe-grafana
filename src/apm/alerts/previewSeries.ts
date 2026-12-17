/**
 * The rule's metric over the preview range (the flyout's chart): per bucket, the value the rule
 * would have evaluated, aggregated over everything the rule matches (the group-by does not split
 * the line). Spanmetrics answer latency and failed rate unless a KQL filter or errors need raw spans.
 */
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import { RAW_STATUS_ERROR, SM_ATTR, TRACES_TABLE } from '../constants';
import { environmentCondition } from '../contracts/environments';
import { toMillis, numbers } from '../contracts/rows';
import { ContractQuery } from '../contracts/useContract';
import { histogramQuantile, SM_AGGREGATES, smBucket, smDeltaSql, smInRange } from '../sql/spanmetrics';
import { executorSource, rawKinds, smKinds } from './executors';
import { RuleParams } from './types';

export interface PreviewPoint {
  time: number;
  value: number | null;
}

const EXCEPTION_EVENT = 'exception';
const P95 = 0.95;
const P99 = 0.99;

export function previewSeriesQuery(
  database: string,
  p: RuleParams,
  bucketSeconds: number
): ContractQuery<PreviewPoint[]> {
  const source = executorSource(p);
  return {
    id: 'DC-ALERT-PREVIEW-SERIES',
    source,
    sql: source === 'sm' ? smSql(database, p, bucketSeconds) : rawSql(database, p, bucketSeconds),
    map: (rows) =>
      rows.map((r) => ({ time: toMillis(r.bucket), value: source === 'sm' ? smValue(r, p) : rawValue(r) })),
  };
}

function smSql(database: string, p: RuleParams, bucketSeconds: number): string {
  const env = environmentCondition(p.environment);
  const conditions = [
    `ServiceName = ${quoteString(p.service)}`,
    `Attributes[${quoteString(SM_ATTR.spanKind)}] IN (${smKinds(p.transactionType).map(quoteString).join(', ')})`,
    ...(p.transactionName ? [`Attributes[${quoteString(SM_ATTR.spanName)}] = ${quoteString(p.transactionName)}`] : []),
    ...(env ? [env] : []),
  ];
  return `SELECT ${smBucket(bucketSeconds)} AS bucket, ${SM_AGGREGATES}
FROM (${smDeltaSql({ database, conditions, transactionsOnly: false })})
WHERE ${smInRange()}
GROUP BY bucket
ORDER BY bucket`;
}

function rawSql(database: string, p: RuleParams, bucketSeconds: number): string {
  const env = environmentCondition(p.environment);
  const isErrors = p.kind === 'errorCount';
  const where = [
    'Timestamp >= $__fromTime AND Timestamp <= $__toTime',
    `ServiceName = ${quoteString(p.service)}`,
    ...(isErrors
      ? [`has(Events.Name, ${quoteString(EXCEPTION_EVENT)})`]
      : [`SpanKind IN (${rawKinds(p.transactionType).map(quoteString).join(', ')})`]),
    ...(p.transactionName ? [`SpanName = ${quoteString(p.transactionName)}`] : []),
    ...(env ? [env] : []),
    ...(p.kqlCondition ? [`(${p.kqlCondition})`] : []),
  ];
  const value = isErrors
    ? `sum(countEqual(Events.Name, ${quoteString(EXCEPTION_EVENT)}))`
    : p.kind === 'failedRate'
      ? `100 * countIf(StatusCode = ${quoteString(RAW_STATUS_ERROR)}) / count()`
      : p.aggregation === 'avg'
        ? 'avg(Duration) / 1e6'
        : `quantile(${p.aggregation === 'p99' ? P99 : P95})(Duration) / 1e6`;
  return `SELECT toStartOfInterval(Timestamp, INTERVAL ${Math.round(bucketSeconds)} SECOND) AS bucket, ${value} AS value
FROM ${quoteIdentifier(database)}.${quoteIdentifier(TRACES_TABLE)}
WHERE ${where.join('\n  AND ')}
GROUP BY bucket
ORDER BY bucket`;
}

function smValue(r: Record<string, unknown>, p: RuleParams): number | null {
  const calls = Number(r.calls ?? 0);
  if (calls <= 0) {
    return null;
  }
  if (p.kind === 'failedRate') {
    return (100 * Number(r.failures ?? 0)) / calls;
  }
  if (p.aggregation === 'avg') {
    return Number(r.sumMs ?? 0) / calls;
  }
  return histogramQuantile(numbers(r.buckets), numbers(r.bounds), p.aggregation === 'p99' ? P99 : P95);
}

function rawValue(r: Record<string, unknown>): number | null {
  const v = Number(r.value);
  return Number.isFinite(v) ? v : null;
}
