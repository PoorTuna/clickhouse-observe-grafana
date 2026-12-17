/**
 * Databases tab: the queries the services run (DC-DB-01) and one query's detail (DC-DB-02..06).
 * Source: raw database client spans (sql/dbStatement.ts). HyperDX's Database tab is the model
 * (ServicesDashboardPage/DatabaseTab.tsx: group by statement, sum / count / p50 / p95 of Duration,
 * top 20 by total time); statements are normalised so one query is one row.
 *
 * Cost: the list groups by the raw statement first (cheap, one pass over the spans) and
 * normalises the distinct statements only. A detail page resolves its distinct raw statements once
 * (DC-DB-02) and every other panel filters spans by `stmt IN (...)`, never by normalising spans.
 */
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import { RAW_KIND, RAW_STATUS_ERROR } from '../constants';
import {
  commandNorm,
  COMMAND_SYSTEMS,
  DB_FAILED,
  DB_NAMESPACE,
  DB_STATEMENT,
  DB_SYSTEM,
  DbSpanInput,
  dbSpansSql,
  DEPENDENT_TRACE_SAMPLE,
  isCommandSystem,
  isQueryHash,
  LIST_STATEMENT_CHARS,
  MAX_DB_QUERIES,
  MAX_QUERY_STATEMENTS,
  normalisedStatement,
  queryHash,
  ROOT_LOOKBEHIND_MINUTES,
} from '../sql/dbStatement';
import { SeriesPoint } from './dependencies';
import { isProbeRange, probeWindowsSql } from './probe';
import { toMillis } from './rows';
import { ContractQuery, Row } from './useContract';

export type DbBase = Pick<DbSpanInput, 'database' | 'tracesTable' | 'conditions'>;
/** Plus the range length: above EXACT_MAX_SECONDS (contracts/probe.ts) the detail panels are approximate (probe). */
export type DbRange = DbBase & { rangeSeconds?: number };

export interface DbQueryRow {
  system: string;
  namespace: string;
  /** Hash of the normalised statement (text; the URL `dbq`). */
  hash: string;
  /** A real statement of the group (a command-protocol query shows its normalised form). */
  statement: string;
  normalised: string;
  calls: number;
  failures: number;
  totalMs: number;
  avgMs: number | null;
  p95Ms: number | null;
  /** Calls per minute. */
  throughput: number;
  failureRate: number | null;
  services: string[];
  /** Share of the largest total time, 0..100 (the impact bar). */
  impact: number;
}

/** DC-DB-01: every query in the range, largest total time first. */
export function dbQueriesQuery(input: DbBase & { rangeSeconds: number }): ContractQuery<DbQueryRow[]> {
  const spans = dbSpansSql(input);
  const norm = normalisedStatement(DB_STATEMENT, DB_SYSTEM);
  const commands = COMMAND_SYSTEMS.map(quoteString).join(', ');
  return {
    id: 'DC-DB-01',
    source: 'raw',
    sql: isProbeRange(input.rangeSeconds)
      ? dbQueriesProbeSql(input)
      : `SELECT ${DB_SYSTEM}, ${DB_NAMESPACE}, ${queryHash('norm')} AS hash, any(norm) AS normText,
    if(${DB_SYSTEM} IN (${commands}), any(norm), substring(argMax(${DB_STATEMENT}, n), 1, ${LIST_STATEMENT_CHARS})) AS statement,
    sum(n) AS calls, sum(bad) AS failed, sum(t) AS sumUs, quantileMerge(0.95)(q) AS p95Ns,
    groupUniqArray(5)(svc) AS services
FROM (
  SELECT ${DB_SYSTEM}, ${DB_NAMESPACE}, ${DB_STATEMENT}, svc, n, bad, t, q, ${norm} AS norm
  FROM (
    SELECT ${DB_SYSTEM}, ${DB_NAMESPACE}, ${DB_STATEMENT}, svc, count() AS n, countIf(${DB_FAILED}) AS bad,
      sum(Duration) / 1000 AS t, quantileState(0.95)(Duration) AS q
    FROM (${spans})
    GROUP BY ${DB_SYSTEM}, ${DB_NAMESPACE}, ${DB_STATEMENT}, svc
  )
)
GROUP BY ${DB_SYSTEM}, ${DB_NAMESPACE}, cityHash64(norm)
ORDER BY sumUs DESC
LIMIT ${MAX_DB_QUERIES}`,
    map: (rows) => withShare(rows.map((r) => toQueryRow(r, input.rangeSeconds))),
  };
}

/**
 * DC-DB-01 on long ranges (contracts/probe.ts): the exact list normalises every statement of the range
 * (24 h: 22 s, 13.7 M rows). Here the (database, namespace, normalised statement) of each client
 * `(service, span name)` and their shares come from the probe windows; calls, failures, time and p95
 * are counted over the whole range on ordering-key columns and split by share. The p95 is the
 * call-weighted mean of the span names' p95.
 */
function dbQueriesProbeSql(input: DbBase & { rangeSeconds: number }): string {
  const table = `${quoteIdentifier(input.database)}.${quoteIdentifier(input.tracesTable)}`;
  const probeSpans = dbSpansSql({
    ...input,
    columns: ['SpanName'],
    windowSql: probeWindowsSql(input.rangeSeconds),
    anyDatabase: true,
  });
  const norm = normalisedStatement(DB_STATEMENT, DB_SYSTEM);
  const commands = COMMAND_SYSTEMS.map(quoteString).join(', ');
  const where = [
    'Timestamp >= $__fromTime AND Timestamp <= $__toTime',
    `SpanKind = ${quoteString(RAW_KIND.client)}`,
    ...input.conditions,
  ];
  return `WITH routes AS (
  SELECT svc, spanName, ${DB_SYSTEM}, ${DB_NAMESPACE}, hash, normText, statement, cnt / sum(cnt) OVER (PARTITION BY svc, spanName) AS w
  FROM (
    SELECT svc, spanName, ${DB_SYSTEM}, ${DB_NAMESPACE}, ${queryHash('norm')} AS hash, any(norm) AS normText,
      if(${DB_SYSTEM} IN (${commands}), any(norm), substring(argMax(${DB_STATEMENT}, n), 1, ${LIST_STATEMENT_CHARS})) AS statement, sum(n) AS cnt
    FROM (
      SELECT svc, spanName, ${DB_SYSTEM}, ${DB_NAMESPACE}, ${DB_STATEMENT}, n, ${norm} AS norm
      FROM (
        SELECT svc, SpanName AS spanName, ${DB_SYSTEM}, ${DB_NAMESPACE}, ${DB_STATEMENT}, count() AS n
        FROM (${probeSpans})
        GROUP BY svc, spanName, ${DB_SYSTEM}, ${DB_NAMESPACE}, ${DB_STATEMENT}
      )
    )
    GROUP BY svc, spanName, ${DB_SYSTEM}, ${DB_NAMESPACE}, cityHash64(norm)
  )
), volume AS (
  SELECT ServiceName AS svc, SpanName AS spanName, count() AS vCalls, countIf(${DB_FAILED}) AS vBad,
    sum(Duration) / 1000 AS vUs, quantile(0.95)(Duration) AS vP95
  FROM ${table}
  WHERE ${where.join('\n    AND ')}
  GROUP BY svc, spanName
)
SELECT r.${DB_SYSTEM} AS ${DB_SYSTEM}, r.${DB_NAMESPACE} AS ${DB_NAMESPACE}, r.hash AS hash, any(r.normText) AS normText,
    argMax(r.statement, v.vCalls * r.w) AS statement,
    sum(v.vCalls * r.w) AS calls, sum(v.vBad * r.w) AS failed, sum(v.vUs * r.w) AS sumUs,
    sum(v.vP95 * v.vCalls * r.w) / calls AS p95Ns, groupUniqArray(5)(v.svc) AS services
FROM volume AS v INNER JOIN routes AS r ON v.svc = r.svc AND v.spanName = r.spanName
WHERE r.${DB_SYSTEM} != ''
GROUP BY r.${DB_SYSTEM}, r.${DB_NAMESPACE}, r.hash
ORDER BY sumUs DESC
LIMIT ${MAX_DB_QUERIES}`;
}

export interface DbQueryStatements {
  /** Distinct raw statements of the query, most frequent first. */
  statements: string[];
  namespaces: string[];
  /** Services and span names that ran it: primary-key conditions that make the other panels cheap. */
  services: string[];
  spanNames: string[];
  normalised: string;
}

/** DC-DB-02: the raw statements behind one query id (what every other panel filters by). */
export function dbQueryStatementsQuery(
  input: DbRange & { system: string; hash: string }
): ContractQuery<DbQueryStatements> {
  assertHash(input.hash);
  const spans = dbSpansSql({
    ...input,
    columns: ['SpanName'],
    extra: [`${DB_SYSTEM} = ${quoteString(input.system)}`],
    ...probeWindow(input.rangeSeconds),
  });
  return {
    id: 'DC-DB-02',
    source: 'raw',
    sql: `SELECT ${DB_STATEMENT}, groupUniqArray(${DB_NAMESPACE}) AS namespaces, groupUniqArray(svc) AS services,
    groupUniqArray(SpanName) AS spanNames, any(norm) AS normText, sum(c) AS calls
FROM (
  SELECT ${DB_STATEMENT}, ${DB_NAMESPACE}, svc, SpanName, c, ${normalisedStatement(DB_STATEMENT, quoteString(input.system))} AS norm
  FROM (
    SELECT ${DB_STATEMENT}, ${DB_NAMESPACE}, svc, SpanName, count() AS c FROM (${spans})
    GROUP BY ${DB_STATEMENT}, ${DB_NAMESPACE}, svc, SpanName
  )
  -- Filtered where norm is defined: in the aggregating SELECT the analyzer read it as any(norm) (ILLEGAL_AGGREGATION).
  WHERE ${queryHash('norm')} = ${quoteString(input.hash)}
)
GROUP BY ${DB_STATEMENT}
ORDER BY calls DESC
LIMIT ${MAX_QUERY_STATEMENTS}`,
    map: (rows) => ({
      statements: rows.map((r) => String(r[DB_STATEMENT] ?? '')),
      namespaces: uniqueOf(rows, 'namespaces'),
      services: uniqueOf(rows, 'services'),
      spanNames: uniqueOf(rows, 'spanNames'),
      normalised: String(rows[0]?.normText ?? ''),
    }),
  };
}

export interface DbMatch {
  system: string;
  hash: string;
  /** From DC-DB-02; command-protocol systems match by the command instead. */
  statements: string[];
  /** From DC-DB-02: narrow the scan with the table's ordering key (ServiceName, SpanName). */
  services?: string[];
  spanNames?: string[];
}

export interface DbSeriesInput extends DbRange {
  match: DbMatch;
  bucketSeconds: number;
}

/** DC-DB-03: calls, failures and time per bucket. */
export function dbQuerySeriesQuery(input: DbSeriesInput): ContractQuery<SeriesPoint[]> {
  const probe = isProbeRange(input.rangeSeconds);
  const exact = `SELECT toStartOfInterval(Timestamp, INTERVAL ${Math.round(input.bucketSeconds)} SECOND) AS bucket,
    toInt64(count()) AS calls, toInt64(countIf(${DB_FAILED})) AS failures, sum(Duration) / 1000 AS sumUs
FROM (${matchedSpans(input, ['Timestamp'])})
GROUP BY bucket
ORDER BY bucket`;
  return {
    id: 'DC-DB-03',
    source: 'raw',
    sql: probe
      ? `${matchedProbe(input, input.rangeSeconds as number, 'bucket', input.bucketSeconds)}
GROUP BY bucket
ORDER BY bucket`
      : exact,
    map: (rows) =>
      rows.map((r) => ({
        time: toMillis(r.bucket),
        calls: Number(r.calls ?? 0),
        failures: Number(r.failures ?? 0),
        totalMs: Number(r.sumUs ?? 0) / 1000,
      })),
  };
}

export interface DbServiceRow {
  service: string;
  calls: number;
  failures: number;
  totalMs: number;
  avgMs: number | null;
}

/** DC-DB-04: the services that run the query. */
export function dbQueryServicesQuery(input: DbRange & { match: DbMatch }): ContractQuery<DbServiceRow[]> {
  const probe = isProbeRange(input.rangeSeconds);
  const exact = `SELECT svc, toInt64(count()) AS calls, toInt64(countIf(${DB_FAILED})) AS failures, sum(Duration) / 1000 AS sumUs
FROM (${matchedSpans(input)})
GROUP BY svc
ORDER BY sumUs DESC
LIMIT 100`;
  return {
    id: 'DC-DB-04',
    source: 'raw',
    sql: probe
      ? `${matchedProbe(input, input.rangeSeconds as number, 'svc')}
GROUP BY svc
ORDER BY sumUs DESC
LIMIT 100`
      : exact,
    map: (rows) =>
      rows.map((r) => {
        const calls = Number(r.calls ?? 0);
        const sumUs = Number(r.sumUs ?? 0);
        return {
          service: String(r.svc ?? ''),
          calls,
          failures: Number(r.failures ?? 0),
          totalMs: sumUs / 1000,
          avgMs: calls > 0 ? sumUs / calls / 1000 : null,
        };
      }),
  };
}

export interface DbTransactionRow {
  service: string;
  /** Root span name of the traces that contain the query. */
  name: string;
  traces: number;
  avgMs: number | null;
}

/**
 * DC-DB-05: the transactions that depend on the query: the root spans of its newest traces
 * (a sample of {@link DEPENDENT_TRACE_SAMPLE}; counts are of the sample).
 */
export function dbQueryTransactionsQuery(input: DbRange & { match: DbMatch }): ContractQuery<DbTransactionRow[]> {
  const traces = `SELECT TraceId FROM (${matchedSpans(input, ['Timestamp', 'TraceId'])})
    GROUP BY TraceId ORDER BY max(Timestamp) DESC LIMIT ${DEPENDENT_TRACE_SAMPLE}`;
  return {
    id: 'DC-DB-05',
    source: 'raw',
    sql: `SELECT ServiceName AS svc, SpanName AS name, toInt64(count()) AS traces, avg(Duration) / 1e6 AS avgMs
FROM ${quoteIdentifier(input.database)}.${quoteIdentifier(input.tracesTable)}
WHERE ParentSpanId = '' AND Timestamp >= $__fromTime - INTERVAL ${ROOT_LOOKBEHIND_MINUTES} MINUTE AND Timestamp <= $__toTime
  AND TraceId IN (${traces})
GROUP BY svc, name
ORDER BY traces DESC
LIMIT 100`,
    map: (rows) =>
      rows.map((r) => ({
        service: String(r.svc ?? ''),
        name: String(r.name ?? ''),
        traces: Number(r.traces ?? 0),
        avgMs: r.avgMs === null || r.avgMs === undefined ? null : Number(r.avgMs),
      })),
  };
}

export interface DbSampleRow {
  traceId: string;
  spanId: string;
  time: number;
  service: string;
  durationMs: number;
  failed: boolean;
  /** The span's StatusMessage (empty when none). */
  statusMessage: string;
}

/** DC-DB-06: the slowest executions (HyperDX: "Slowest 5% of Queries"), each links to its trace. */
export function dbQuerySamplesQuery(input: DbRange & { match: DbMatch; limit?: number }): ContractQuery<DbSampleRow[]> {
  return {
    id: 'DC-DB-06',
    source: 'raw',
    sql: `SELECT TraceId, SpanId, Timestamp, svc, Duration / 1e6 AS ms, StatusCode, StatusMessage
FROM (${matchedSpans(input, ['Timestamp', 'TraceId', 'SpanId', 'StatusMessage'])})
ORDER BY Duration DESC
LIMIT ${input.limit ?? 25}`,
    map: (rows) =>
      rows.map((r) => ({
        traceId: String(r.TraceId ?? ''),
        spanId: String(r.SpanId ?? ''),
        time: toMillis(r.Timestamp),
        service: String(r.svc ?? ''),
        durationMs: Number(r.ms ?? 0),
        failed: r.StatusCode === RAW_STATUS_ERROR,
        statusMessage: String(r.StatusMessage ?? ''),
      })),
  };
}

/** Calls, latency, throughput and failed rate of the whole query from its series. */
export function summarise(points: SeriesPoint[], rangeSeconds: number) {
  const calls = points.reduce((s, p) => s + p.calls, 0);
  const failures = points.reduce((s, p) => s + p.failures, 0);
  const totalMs = points.reduce((s, p) => s + p.totalMs, 0);
  return {
    calls,
    failures,
    totalMs,
    avgMs: calls > 0 ? totalMs / calls : null,
    throughput: calls / Math.max(rangeSeconds / 60, 1 / 60),
    failureRate: calls > 0 ? failures / calls : null,
  };
}

/** Spans of one query: the system plus its statements (SQL) or its command (redis...). */
function matchedSpans(input: DbRange & { match: DbMatch }, columns?: string[]): string {
  const { services, spanNames } = input.match;
  return dbSpansSql({
    ...input,
    conditions: [...input.conditions, ...keyConditions(services, spanNames)],
    columns,
    extra: matchPredicate(input.match),
    ...probeWindow(input.rangeSeconds),
  });
}

/** Primary-key conditions that narrow a scan to the services and span names that run the query. */
function keyConditions(services?: string[], spanNames?: string[]): string[] {
  return [
    ...(services?.length ? [`ServiceName IN (${services.map(quoteString).join(', ')})`] : []),
    ...(spanNames?.length ? [`SpanName IN (${spanNames.map(quoteString).join(', ')})`] : []),
  ];
}

/** The span is of this query: the system plus its statements (SQL) or its command (redis...). */
function matchPredicate(match: DbMatch): string[] {
  const { system, hash, statements } = match;
  assertHash(hash);
  const byStatement = isCommandSystem(system)
    ? `${queryHash(commandNorm(DB_STATEMENT))} = ${quoteString(hash)}`
    : `${DB_STATEMENT} IN (${statements.map(quoteString).join(', ') || "''"})`;
  return [`${DB_SYSTEM} = ${quoteString(system)}`, byStatement];
}

/** Samples and statements of a long range come from the probe windows only (approximate). */
function probeWindow(rangeSeconds?: number): { windowSql?: string } {
  return rangeSeconds !== undefined && isProbeRange(rangeSeconds) ? { windowSql: probeWindowsSql(rangeSeconds) } : {};
}

function toQueryRow(r: Row, rangeSeconds: number): DbQueryRow {
  const calls = Number(r.calls ?? 0);
  const failures = Number(r.failed ?? 0);
  const sumUs = Number(r.sumUs ?? 0);
  const p95 = r.p95Ns === null || r.p95Ns === undefined ? NaN : Number(r.p95Ns);
  return {
    system: String(r[DB_SYSTEM] ?? ''),
    namespace: String(r[DB_NAMESPACE] ?? ''),
    hash: String(r.hash ?? ''),
    statement: String(r.statement ?? ''),
    normalised: String(r.normText ?? ''),
    calls,
    failures,
    totalMs: sumUs / 1000,
    avgMs: calls > 0 ? sumUs / calls / 1000 : null,
    p95Ms: Number.isFinite(p95) ? p95 / 1e6 : null,
    throughput: calls / Math.max(rangeSeconds / 60, 1 / 60),
    failureRate: calls > 0 ? failures / calls : null,
    services: Array.isArray(r.services) ? r.services.map(String) : [],
    impact: 0,
  };
}

function withShare(rows: DbQueryRow[]): DbQueryRow[] {
  const max = Math.max(0, ...rows.map((r) => r.totalMs));
  return rows.map((r) => ({ ...r, impact: max > 0 ? (r.totalMs / max) * 100 : 0 }));
}

function assertHash(hash: string): void {
  if (!isQueryHash(hash)) {
    throw new Error(`Invalid query id: ${hash}`);
  }
}

function uniqueOf(rows: Row[], key: string): string[] {
  return [
    ...new Set(rows.flatMap((r) => (Array.isArray(r[key]) ? (r[key] as unknown[]).map(String) : [])).filter(Boolean)),
  ];
}

/**
 * DC-DB-03 / 04 on long ranges: the whole range is counted per `(service, span name)` on ordering-key
 * columns, and each count is scaled by the share of that span name's client spans that run this query,
 * measured in the probe windows (the exact path matches the statement on every span of the range).
 */
function matchedProbe(
  input: DbRange & { match: DbMatch },
  rangeSeconds: number,
  by: 'bucket' | 'svc',
  bucketSeconds?: number
): string {
  const { services, spanNames } = input.match;
  const table = `${quoteIdentifier(input.database)}.${quoteIdentifier(input.tracesTable)}`;
  const keyed = keyConditions(services, spanNames);
  const spans = dbSpansSql({
    ...input,
    conditions: [...input.conditions, ...keyed],
    columns: ['SpanName'],
    windowSql: probeWindowsSql(rangeSeconds),
    anyDatabase: true,
  });
  const where = [
    'Timestamp >= $__fromTime AND Timestamp <= $__toTime',
    `SpanKind = ${quoteString(RAW_KIND.client)}`,
    ...input.conditions,
    ...keyed,
  ];
  const bucket = bucketSeconds ? `toStartOfInterval(Timestamp, INTERVAL ${Math.round(bucketSeconds)} SECOND)` : '0';
  return `WITH share AS (
  SELECT svc, SpanName AS spanName, countIf(${matchPredicate(input.match).join(' AND ')}) / count() AS w
  FROM (${spans})
  GROUP BY svc, spanName
  HAVING w > 0
), volume AS (
  SELECT ServiceName AS svc, SpanName AS spanName, ${bucket} AS bucket, count() AS vCalls, countIf(${DB_FAILED}) AS vBad,
    sum(Duration) / 1000 AS vUs
  FROM ${table}
  WHERE ${where.join('\n    AND ')}
  GROUP BY svc, spanName, bucket
)
SELECT v.${by} AS ${by}, toInt64(round(sum(v.vCalls * s.w))) AS calls, toInt64(round(sum(v.vBad * s.w))) AS failures,
    sum(v.vUs * s.w) AS sumUs
FROM volume AS v INNER JOIN share AS s ON v.svc = s.svc AND v.spanName = s.spanName`;
}
