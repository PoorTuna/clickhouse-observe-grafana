/**
 * Service overview (feature 2 charts, feature 3 transaction groups): DC-OVR-01/02/03 (latency,
 * throughput, failed rate), DC-OVR-04/05 (transaction groups + sparklines), re-based in
 * docs/spec/apm/rebase/service-overview.md.
 *
 * Source per page: spanmetrics when the conditions fit the aggregates, the bucket is >= 60 s and the
 * transaction type is one spanmetrics can express (SERVER = request, CONSUMER = messaging) with no
 * root spans of other kinds in the service (`rootProbeQuery`); raw spans otherwise. Percentiles from
 * spanmetrics are interpolated from the histogram buckets in TypeScript; raw ones use quantileTDigest
 * (within 0.3% of exact on the lab).
 */
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import { SM_ATTR, SM_KIND } from '../constants';
import { RAW_DURATION_MS, RAW_FAILED, RAW_NON_SM_ROOT, RAW_TRANSACTION, RAW_TRANSACTION_TYPE } from '../sql/raw';
import { chooseSource, SpanSource } from '../sql/source';
import { histogramQuantile, SM_AGGREGATES, smBucket, smDeltaSql, smInRange } from '../sql/spanmetrics';
import { pickTypesByVolume } from './inventory';
import { numbers, toMillis } from './rows';
import { ContractQuery, Row } from './useContract';

export interface OverviewInput {
  database: string;
  tracesTable: string;
  service: string;
  transactionType: string;
  conditions: string[];
  /** Restrict to one transaction group (span name); the transaction detail page's charts. */
  transactionName?: string;
  bucketSeconds: number;
  /** True when `rootProbeQuery` found root spans spanmetrics cannot see. */
  hasNonSmRoots: boolean;
}

export interface TimePoint {
  time: number;
  avgMs: number | null;
  p95Ms: number | null;
  p99Ms: number | null;
  /** Transactions per minute in the bucket. */
  tpm: number;
  failureRate: number | null;
}

export interface TransactionGroup {
  name: string;
  avgMs: number | null;
  p95Ms: number | null;
  p99Ms: number | null;
  tpm: number;
  failureRate: number | null;
  /** Share of the service's total transaction time, 0..100 (DC-SHARED-06, share formula). */
  impact: number;
  calls: number;
}

/** Transaction types spanmetrics can tell apart, and the span kind each one is. */
const SM_TYPE_KIND: Record<string, string> = { request: SM_KIND.server, messaging: SM_KIND.consumer };

/**
 * DC-OVR-13: the service's transaction types with their transaction counts, most first, so the first
 * is the default type (the same one the services inventory shows). Raw spans scoped to one service:
 * spanmetrics cannot tell a SERVER span with no http / rpc attribute (`unknown`) from a request.
 */
export function transactionTypesQuery(
  input: Pick<OverviewInput, 'database' | 'tracesTable' | 'service'>
): ContractQuery<string[]> {
  return {
    id: 'DC-OVR-13',
    source: 'raw',
    sql: `SELECT ${RAW_TRANSACTION_TYPE} AS ttype, count() AS n
FROM ${table(input)}
WHERE ServiceName = ${quoteString(input.service)} AND Timestamp >= $__fromTime AND Timestamp <= $__toTime AND ${RAW_TRANSACTION}
GROUP BY ttype
ORDER BY n DESC, ttype`,
    map: (rows) =>
      pickTypesByVolume(rows.map((r) => ({ type: String(r.ttype ?? ''), calls: Number(r.n ?? 0) })).filter((t) => t.type !== '')),
  };
}

/** Whether the service has root spans of other kinds than SERVER / CONSUMER in the range. */
export function rootProbeQuery(input: Pick<OverviewInput, 'database' | 'tracesTable' | 'service'>): ContractQuery<boolean> {
  return {
    id: 'DC-OVR-SOURCE',
    source: 'raw',
    sql: `SELECT count() AS n FROM ${table(input)}
WHERE ServiceName = ${quoteString(input.service)} AND Timestamp >= $__fromTime AND Timestamp <= $__toTime AND ${RAW_NON_SM_ROOT}
LIMIT 1`,
    map: (rows) => Number(rows[0]?.n ?? 0) > 0,
  };
}

export function overviewSource(input: Omit<OverviewInput, 'bucketSeconds'> & { bucketSeconds?: number }): SpanSource {
  if (input.hasNonSmRoots || !(input.transactionType in SM_TYPE_KIND)) {
    return 'raw';
  }
  return chooseSource({ accepts: ['sm', 'raw'], conditions: input.conditions, bucketSeconds: input.bucketSeconds });
}

/** DC-OVR-01/02/03: one query for the latency, throughput and failed-rate charts. */
export function serviceTimeseriesQuery(input: OverviewInput): ContractQuery<TimePoint[]> {
  const source = overviewSource(input);
  const minutes = input.bucketSeconds / 60;
  if (source === 'sm') {
    return {
      id: 'DC-OVR-01',
      source,
      sql: `SELECT ${smBucket(input.bucketSeconds)} AS bucket, ${SM_AGGREGATES}
FROM (${smDeltaSql({ database: input.database, conditions: smScope(input), transactionsOnly: true })})
WHERE ${smInRange()}
GROUP BY bucket ORDER BY bucket`,
      map: (rows) =>
        rows.map((r) => {
          const calls = Number(r.calls ?? 0);
          const buckets = numbers(r.buckets);
          const bounds = numbers(r.bounds);
          return {
            time: toMillis(r.bucket),
            avgMs: calls > 0 ? Number(r.sumMs) / calls : null,
            p95Ms: histogramQuantile(buckets, bounds, 0.95),
            p99Ms: histogramQuantile(buckets, bounds, 0.99),
            tpm: calls / minutes,
            failureRate: calls > 0 ? Number(r.failures) / calls : null,
          };
        }),
    };
  }
  return {
    id: 'DC-OVR-01',
    source,
    sql: `SELECT toStartOfInterval(Timestamp, INTERVAL ${Math.round(input.bucketSeconds)} SECOND) AS bucket,
    count() AS calls, countIf(${RAW_FAILED}) AS failures, avg(${RAW_DURATION_MS}) AS avgMs,
    quantileTDigest(0.95)(${RAW_DURATION_MS}) AS p95Ms, quantileTDigest(0.99)(${RAW_DURATION_MS}) AS p99Ms
FROM ${table(input)}
WHERE ${rawScope(input).join('\n  AND ')}
GROUP BY bucket ORDER BY bucket`,
    map: (rows) =>
      rows.map((r) => {
        const calls = Number(r.calls ?? 0);
        return {
          time: toMillis(r.bucket),
          avgMs: calls > 0 ? Number(r.avgMs) : null,
          p95Ms: calls > 0 ? Number(r.p95Ms) : null,
          p99Ms: calls > 0 ? Number(r.p99Ms) : null,
          tpm: calls / minutes,
          failureRate: calls > 0 ? Number(r.failures) / calls : null,
        };
      }),
  };
}

/** DC-OVR-04: transaction groups (span names) of the type, over the whole range. */
export function transactionGroupsQuery(input: OverviewInput & { rangeSeconds: number }): ContractQuery<TransactionGroup[]> {
  const source = overviewSource({ ...input, bucketSeconds: undefined });
  const minutes = input.rangeSeconds / 60;
  const sql =
    source === 'sm'
      ? `SELECT Attributes[${quoteString(SM_ATTR.spanName)}] AS name, ${SM_AGGREGATES}
FROM (${smDeltaSql({ database: input.database, conditions: smScope(input), transactionsOnly: true })})
WHERE ${smInRange()}
GROUP BY name
HAVING calls > 0`
      : `SELECT SpanName AS name, count() AS calls, countIf(${RAW_FAILED}) AS failures, sum(${RAW_DURATION_MS}) AS sumMs,
    quantileTDigest(0.95)(${RAW_DURATION_MS}) AS p95Ms, quantileTDigest(0.99)(${RAW_DURATION_MS}) AS p99Ms
FROM ${table(input)}
WHERE ${rawScope(input).join('\n  AND ')}
GROUP BY name`;
  return {
    id: 'DC-OVR-04',
    source,
    sql: `${sql}\nORDER BY sumMs DESC\nLIMIT 1000`,
    map: (rows) => toGroups(rows, source, minutes),
  };
}

/** DC-OVR-05: per transaction group series (tpm, latency, failed rate) for the table's sparklines. */
export function transactionGroupSparklinesQuery(
  input: OverviewInput & { names: string[] }
): ContractQuery<Map<string, TimePoint[]>> {
  const source = overviewSource(input);
  const minutes = input.bucketSeconds / 60;
  const names = input.names.map(quoteString).join(', ') || "''";
  const sql =
    source === 'sm'
      ? `SELECT Attributes[${quoteString(SM_ATTR.spanName)}] AS name, ${smBucket(input.bucketSeconds)} AS bucket, ${SM_AGGREGATES}
FROM (${smDeltaSql({
          database: input.database,
          conditions: [...smScope(input), `Attributes[${quoteString(SM_ATTR.spanName)}] IN (${names})`],
          transactionsOnly: true,
        })})
WHERE ${smInRange()}
GROUP BY name, bucket ORDER BY bucket`
      : `SELECT SpanName AS name, toStartOfInterval(Timestamp, INTERVAL ${Math.round(input.bucketSeconds)} SECOND) AS bucket,
    count() AS calls, countIf(${RAW_FAILED}) AS failures, sum(${RAW_DURATION_MS}) AS sumMs
FROM ${table(input)}
WHERE ${[...rawScope(input), `SpanName IN (${names})`].join('\n  AND ')}
GROUP BY name, bucket ORDER BY bucket`;
  return {
    id: 'DC-OVR-05',
    source,
    sql,
    map: (rows) => {
      const out = new Map<string, TimePoint[]>();
      for (const r of rows) {
        const calls = Number(r.calls ?? 0);
        const point: TimePoint = {
          time: toMillis(r.bucket),
          avgMs: calls > 0 ? Number(r.sumMs) / calls : null,
          p95Ms: null,
          p99Ms: null,
          tpm: calls / minutes,
          failureRate: calls > 0 ? Number(r.failures) / calls : null,
        };
        const name = String(r.name ?? '');
        out.set(name, [...(out.get(name) ?? []), point]);
      }
      return out;
    },
  };
}

function toGroups(rows: Row[], source: SpanSource, minutes: number): TransactionGroup[] {
  const total = rows.reduce((a, r) => a + Number(r.sumMs ?? 0), 0);
  return rows.map((r) => {
    const calls = Number(r.calls ?? 0);
    const sumMs = Number(r.sumMs ?? 0);
    const quantile = (q: number, rawKey: string) =>
      source === 'sm' ? histogramQuantile(numbers(r.buckets), numbers(r.bounds), q) : calls > 0 ? Number(r[rawKey]) : null;
    return {
      name: String(r.name ?? ''),
      calls,
      avgMs: calls > 0 ? sumMs / calls : null,
      p95Ms: quantile(0.95, 'p95Ms'),
      p99Ms: quantile(0.99, 'p99Ms'),
      tpm: minutes > 0 ? calls / minutes : 0,
      failureRate: calls > 0 ? Number(r.failures ?? 0) / calls : null,
      impact: total > 0 ? (100 * sumMs) / total : 0,
    };
  });
}

export function smScope(input: Pick<OverviewInput, 'service' | 'transactionType' | 'conditions' | 'transactionName'>): string[] {
  return [
    `ServiceName = ${quoteString(input.service)}`,
    `Attributes[${quoteString(SM_ATTR.spanKind)}] = ${quoteString(SM_TYPE_KIND[input.transactionType])}`,
    ...(input.transactionName === undefined ? [] : [`Attributes[${quoteString(SM_ATTR.spanName)}] = ${quoteString(input.transactionName)}`]),
    ...input.conditions,
  ];
}

export function rawScope(input: Pick<OverviewInput, 'service' | 'transactionType' | 'conditions' | 'transactionName'>): string[] {
  return [
    `ServiceName = ${quoteString(input.service)}`,
    'Timestamp >= $__fromTime AND Timestamp <= $__toTime',
    RAW_TRANSACTION,
    `${RAW_TRANSACTION_TYPE} = ${quoteString(input.transactionType)}`,
    ...(input.transactionName === undefined ? [] : [`SpanName = ${quoteString(input.transactionName)}`]),
    ...input.conditions,
  ];
}

export function table(input: Pick<OverviewInput, 'database' | 'tracesTable'>): string {
  return `${quoteIdentifier(input.database)}.${quoteIdentifier(input.tracesTable)}`;
}

