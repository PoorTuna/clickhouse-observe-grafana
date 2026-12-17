/**
 * Database client spans and their statement, normalised (HyperDX's Database tab groups by the raw
 * statement, packages/app/src/serviceDashboard.ts `dbStatement`; here literals are folded so
 * `WHERE id = 5` and `WHERE id = 7` are one query). Both attribute spellings occur in one
 * deployment, so both are read (`db.query.text` first, like HyperDX).
 *
 * Normalisation: ClickHouse `normalizeQuery` for SQL; for command protocols (redis...) the command
 * and a `?` for its arguments, because their keys are literals that never repeat.
 */
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import { RAW_KIND, RAW_STATUS_ERROR } from '../constants';

/** Systems whose statement is `COMMAND arg arg...` (not SQL): `normalizeQuery` does not apply. */
export const COMMAND_SYSTEMS = ['redis', 'valkey', 'memcached'] as const;
/** Distinct raw statements of one query a detail page filters by (memory / request size bound). */
export const MAX_QUERY_STATEMENTS = 100;
/** The statement is cut to this many characters in list rows (the detail page reads it whole). */
export const LIST_STATEMENT_CHARS = 2000;
/** Queries (groups) the list returns. */
export const MAX_DB_QUERIES = 1000;
/** Newest traces of a query used to find the transactions that depend on it. */
export const DEPENDENT_TRACE_SAMPLE = 1000;
/** A root span can start this long before its database span (clock skew, long traces). */
export const ROOT_LOOKBEHIND_MINUTES = 5;

const ATTR = {
  system: 'db.system',
  systemName: 'db.system.name',
  namespace: 'db.namespace',
  namespaceOld: 'db.name',
  queryText: 'db.query.text',
  statement: 'db.statement',
} as const;

const attr = (key: string) => `SpanAttributes[${quoteString(key)}]`;

/** Column aliases of {@link dbSpansSql}. */
export const DB_SYSTEM = 'dbsys';
export const DB_NAMESPACE = 'ns';
export const DB_STATEMENT = 'stmt';

/** The database system: new semconv `db.system.name`, else the old `db.system` key first. */
export const DB_SYSTEM_EXPR = `if(${attr(ATTR.system)} != '', ${attr(ATTR.system)}, ${attr(ATTR.systemName)})`;
const NAMESPACE_EXPR = `if(${attr(ATTR.namespace)} != '', ${attr(ATTR.namespace)}, ${attr(ATTR.namespaceOld)})`;
/** The statement, else the span name (`CONNECT astronomy_db` has no statement). */
const STATEMENT_EXPR = `coalesce(nullIf(${attr(ATTR.queryText)}, ''), nullIf(${attr(ATTR.statement)}, ''), SpanName)`;

const COMMAND_LIST = COMMAND_SYSTEMS.map(quoteString).join(', ');

/**
 * `GET ?` for `GET cart:1234`; a statement without arguments stays as it is. An empty argument
 * (`HGET ` with a trailing space) is still an argument: it is the same group as `HGET ?`.
 */
export function commandNorm(stmt: string): string {
  const t = `trimBoth(${stmt})`;
  return `concat(upper(splitByChar(' ', ${t})[1]), if(position(trimLeft(${stmt}), ' ') > 0, ' ?', ''))`;
}

/** The normalised statement of `stmt` (a column) for system `sys` (a column). */
export function normalisedStatement(stmt: string, sys: string): string {
  return `if(${sys} IN (${COMMAND_LIST}), ${commandNorm(stmt)}, normalizeQuery(${stmt}))`;
}

/** The query id: a hash of the normalised statement, as text (a UInt64 does not fit a JS number). */
export function queryHash(norm: string): string {
  return `toString(cityHash64(${norm}))`;
}

export function isCommandSystem(system: string): boolean {
  return (COMMAND_SYSTEMS as readonly string[]).includes(system);
}

export function isQueryHash(value: string): boolean {
  return /^\d{1,20}$/.test(value);
}

export interface DbSpanInput {
  database: string;
  tracesTable: string;
  /** Search bar, pills and environment, compiled (ApmContext.conditions). */
  conditions: string[];
  /** More conditions on the columns below (`dbsys`, `stmt`, `svc`...). */
  extra?: string[];
  /** Raw columns to select besides the standard ones (`Timestamp`, `TraceId`...). */
  columns?: string[];
  /** Probe mode: a time predicate replacing the whole range (a few short windows); see contracts/probe.ts. */
  windowSql?: string;
  /** Probe mode: keep client spans that name no database too (`dbsys` = ''), so their share of a span name is known. */
  anyDatabase?: boolean;
}

/**
 * One row per database client span: svc, Duration, StatusCode, dbsys, ns, stmt (+ columns).
 * Never reads ResourceAttributes; the filter is on the attribute map of Client spans only.
 */
export function dbSpansSql(input: DbSpanInput): string {
  const where = [
    input.windowSql ?? 'Timestamp >= $__fromTime AND Timestamp <= $__toTime',
    `SpanKind = ${quoteString(RAW_KIND.client)}`,
    ...(input.anyDatabase ? [] : [`(${attr(ATTR.system)} != '' OR ${attr(ATTR.systemName)} != '')`]),
    ...input.conditions,
  ];
  const extra = (input.columns ?? []).map((c) => `, ${c}`).join('');
  const inner = `SELECT ServiceName AS svc, Duration, StatusCode, ${DB_SYSTEM_EXPR} AS ${DB_SYSTEM}, ${NAMESPACE_EXPR} AS ${DB_NAMESPACE},
    ${STATEMENT_EXPR} AS ${DB_STATEMENT}${extra}
  FROM ${quoteIdentifier(input.database)}.${quoteIdentifier(input.tracesTable)}
  WHERE ${where.join('\n    AND ')}`;
  return input.extra?.length ? `SELECT * FROM (${inner}) WHERE ${input.extra.join(' AND ')}` : inner;
}

/** A span failed. */
export const DB_FAILED = `StatusCode = ${quoteString(RAW_STATUS_ERROR)}`;
