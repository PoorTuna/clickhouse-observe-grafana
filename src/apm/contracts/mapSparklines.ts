/**
 * DC-MAP-08: the latency, throughput and failure sparklines of the map popovers. Loaded when a popover
 * opens, scoped by the leading sort key (ServiceName) and the range, so it stays a small query:
 *  - a service: its SERVER / CONSUMER spans;
 *  - an edge to a dependency: the source's CLIENT / PRODUCER spans naming that destination;
 *  - an edge to a service: the source's CLIENT spans joined to the target's SERVER spans (their children).
 * A dependency node has no spans of its own: no sparkline.
 */
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import { RAW_KIND, RAW_STATUS_ERROR } from '../constants';
import { destinationIn, DESTINATION } from '../sql/dependency';
import { toMillis } from './rows';
import { ContractQuery, Row } from './useContract';

/** A child span flushed just after the range still pairs with its exit span. */
const CHILD_MARGIN_SECONDS = 300;
const NS_PER_MS = 1e6;
const IN_RANGE = 'Timestamp >= $__fromTime AND Timestamp <= $__toTime';

export interface MapSparkPoint {
  time: number;
  /** Average duration, ms. */
  latencyMs: number | null;
  /** Calls per minute. */
  throughput: number;
  /** Failed / calls, 0..1. */
  failureRate: number | null;
}

export type SparkScope =
  | { kind: 'service'; service: string }
  | { kind: 'edgeToService'; source: string; target: string }
  | { kind: 'edgeToDependency'; source: string; destinations: string[] };

export interface MapSparkInput {
  database: string;
  tracesTable: string;
  /** Search bar, pills and environment, compiled. */
  conditions: string[];
  bucketSeconds: number;
  scope: SparkScope;
}

export function mapSparklinesQuery(input: MapSparkInput): ContractQuery<MapSparkPoint[]> {
  return { id: 'DC-MAP-08', source: 'raw', sql: sparkSql(input), map: (rows) => toPoints(rows, input.bucketSeconds) };
}

function sparkSql(input: MapSparkInput): string {
  const { scope } = input;
  const table = `${quoteIdentifier(input.database)}.${quoteIdentifier(input.tracesTable)}`;
  const kinds = (...k: string[]) => `SpanKind IN (${k.map(quoteString).join(', ')})`;
  const servers = kinds(RAW_KIND.server, RAW_KIND.consumer);
  const clients = kinds(RAW_KIND.client, RAW_KIND.producer);
  const bucket = `toStartOfInterval(Timestamp, INTERVAL ${Math.round(input.bucketSeconds)} SECOND)`;
  const stats = `count() AS calls, countIf(StatusCode = ${quoteString(RAW_STATUS_ERROR)}) AS failed, avg(Duration) / ${NS_PER_MS} AS avgMs`;
  const tail = 'GROUP BY bucket ORDER BY bucket';
  const where = (...parts: string[]) => [...parts, ...input.conditions].join('\n    AND ');
  if (scope.kind === 'service') {
    return `SELECT ${bucket} AS bucket, ${stats}
FROM ${table}
WHERE ${where(`ServiceName = ${quoteString(scope.service)}`, servers, IN_RANGE)}
${tail}`;
  }
  if (scope.kind === 'edgeToDependency') {
    return `SELECT ${bucket} AS bucket, ${stats}, ${DESTINATION} AS dep
FROM ${table}
WHERE ${where(`ServiceName = ${quoteString(scope.source)}`, clients, IN_RANGE, destinationIn(scope.destinations))}
GROUP BY bucket, dep ORDER BY bucket`;
  }
  return `WITH servers AS (
  SELECT TraceId, ParentSpanId FROM ${table}
  WHERE ServiceName = ${quoteString(scope.target)} AND ${servers}
    AND Timestamp >= $__fromTime AND Timestamp <= $__toTime + INTERVAL ${CHILD_MARGIN_SECONDS} SECOND
)
SELECT toStartOfInterval(c.Timestamp, INTERVAL ${Math.round(input.bucketSeconds)} SECOND) AS bucket,
  count() AS calls, countIf(c.StatusCode = ${quoteString(RAW_STATUS_ERROR)}) AS failed, avg(c.Duration) / ${NS_PER_MS} AS avgMs
FROM ${table} AS c INNER JOIN servers AS s ON c.TraceId = s.TraceId AND c.SpanId = s.ParentSpanId
WHERE ${where(`c.ServiceName = ${quoteString(scope.source)}`, `c.${clients}`, 'c.Timestamp >= $__fromTime AND c.Timestamp <= $__toTime')}
${tail}`;
}

/** Rows (bucket, calls, failed, avgMs; an edge to a dependency may split a bucket by `dep`) -> one point per bucket. */
export function toPoints(rows: Row[], bucketSeconds: number): MapSparkPoint[] {
  const merged = new Map<number, { calls: number; failed: number; ms: number }>();
  for (const r of rows) {
    const time = toMillis(r.bucket);
    const calls = Number(r.calls) || 0;
    const prev = merged.get(time) ?? { calls: 0, failed: 0, ms: 0 };
    merged.set(time, {
      calls: prev.calls + calls,
      failed: prev.failed + (Number(r.failed) || 0),
      ms: prev.ms + (Number(r.avgMs) || 0) * calls,
    });
  }
  return [...merged.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([time, m]) => ({
      time,
      latencyMs: m.calls > 0 ? m.ms / m.calls : null,
      throughput: m.calls / (bucketSeconds / 60),
      failureRate: m.calls > 0 ? m.failed / m.calls : null,
    }));
}
