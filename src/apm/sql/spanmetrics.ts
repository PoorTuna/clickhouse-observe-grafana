/**
 * Spanmetrics (SM) SQL: the connector's duration histogram, turned from cumulative points into
 * per-flush deltas (docs/spec/apm/rebase/global-inventory.md, DC-SHARED-02 "window delta").
 *
 * One histogram row carries everything the transaction panels need: Count (calls), Sum (ms),
 * BucketCounts (latency distribution) and the `status.code` attribute (failures). The calls counter
 * holds the same counts, so it is never read.
 *
 * Series = Attributes + ResourceAttributes + StartTimeUnix: a collector restart starts a new series,
 * so a delta never crosses a reset. Points are read from SM_LOOKBACK_SECONDS before the range so
 * the first in-range point has its baseline; a point at T covers (T - 60 s, T] and is assigned to
 * the bucket holding T - 30 s.
 */
import { METRICS_HISTOGRAM_TABLE, SM_ATTR, SM_DURATION_METRIC, SM_FLUSH_SECONDS, SM_KIND, SM_LOOKBACK_SECONDS, SM_STATUS_ERROR } from '../constants';
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';

export interface SmQueryInput {
  database: string;
  /** Extra WHERE conditions on the metric rows (filters that fit the aggregates, service scope...). */
  conditions: string[];
  /** Only transaction spans (SERVER / CONSUMER kinds); false = every span kind. */
  transactionsOnly: boolean;
}

/** Per-flush deltas of the duration histogram, in range, one row per series point. */
export function smDeltaSql(input: SmQueryInput): string {
  const table = `${quoteIdentifier(input.database)}.${quoteIdentifier(METRICS_HISTOGRAM_TABLE)}`;
  const where = [
    `MetricName = ${quoteString(SM_DURATION_METRIC)}`,
    `TimeUnix > $__fromTime - INTERVAL ${SM_LOOKBACK_SECONDS} SECOND`,
    `TimeUnix <= $__toTime + INTERVAL ${SM_FLUSH_SECONDS / 2} SECOND`,
    ...(input.transactionsOnly ? [smTransactionCondition()] : []),
    ...input.conditions,
  ];
  return `SELECT
    TimeUnix,
    ServiceName,
    Attributes,
    ResourceAttributes,
    Count - lagInFrame(Count, 1, 0) OVER w AS dCount,
    Sum - lagInFrame(Sum, 1, 0) OVER w AS dSum,
    ${bucketDelta()} AS dBuckets,
    ExplicitBounds
  FROM ${table}
  WHERE ${where.join('\n    AND ')}
  WINDOW w AS (PARTITION BY Attributes, ResourceAttributes, StartTimeUnix ORDER BY TimeUnix ASC
               ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)`;
}

/** The in-range filter and bucket expression applied on top of `smDeltaSql`. */
export function smInRange(alias = 'TimeUnix'): string {
  return `${alias} - INTERVAL ${SM_FLUSH_SECONDS / 2} SECOND >= $__fromTime AND ${alias} - INTERVAL ${SM_FLUSH_SECONDS / 2} SECOND < $__toTime`;
}

export function smBucket(bucketSeconds: number, alias = 'TimeUnix'): string {
  return `toStartOfInterval(${alias} - INTERVAL ${SM_FLUSH_SECONDS / 2} SECOND, INTERVAL ${Math.round(bucketSeconds)} SECOND)`;
}

/** Aggregates over delta rows: calls, failures, latency sum (ms) and summed bucket counts. */
export const SM_AGGREGATES = `sum(dCount) AS calls,
    sumIf(dCount, Attributes[${quoteString(SM_ATTR.statusCode)}] = ${quoteString(SM_STATUS_ERROR)}) AS failures,
    sum(dSum) AS sumMs,
    sumForEach(dBuckets) AS buckets,
    any(ExplicitBounds) AS bounds`;

/** SERVER and CONSUMER spans: what spanmetrics can call a transaction (no root flag there). */
export function smTransactionCondition(): string {
  return `Attributes[${quoteString(SM_ATTR.spanKind)}] IN (${quoteString(SM_KIND.server)}, ${quoteString(SM_KIND.consumer)})`;
}

/**
 * Quantile from summed histogram buckets by linear interpolation inside the bucket (the +Inf bucket
 * answers its lower bound). Default buckets make this coarse under 50 ms (rebase/service-overview.md).
 */
export function histogramQuantile(buckets: number[], bounds: number[], q: number): number | null {
  const total = buckets.reduce((a, b) => a + b, 0);
  if (total <= 0) {
    return null;
  }
  const rank = q * total;
  let seen = 0;
  for (let i = 0; i < buckets.length; i++) {
    const n = buckets[i];
    if (seen + n >= rank && n > 0) {
      const lower = i === 0 ? 0 : bounds[i - 1];
      const upper = i < bounds.length ? bounds[i] : lower;
      return lower + ((rank - seen) / n) * (upper - lower);
    }
    seen += n;
  }
  return bounds.length > 0 ? bounds[bounds.length - 1] : null;
}

/** Element-wise delta of two cumulative bucket arrays; a new series (no previous point) keeps its counts. */
function bucketDelta(): string {
  // Both branches as Array(Int64): UInt64 - UInt64 is Int64, and if() refuses mixed array types.
  return `if(empty(lagInFrame(BucketCounts, 1, []) OVER w), CAST(BucketCounts, 'Array(Int64)'),
       arrayMap((cur, prev) -> toInt64(cur) - toInt64(prev), BucketCounts, lagInFrame(BucketCounts, 1, []) OVER w))`;
}
