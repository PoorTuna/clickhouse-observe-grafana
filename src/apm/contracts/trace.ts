/**
 * Waterfall data (feature 4): DC-WF-01 trace items, DC-WF-03 span detail and trace errors, re-based
 * in docs/spec/apm/rebase/waterfall-errors.md. All raw spans; the tree, skew and critical path are
 * client side (components/waterfall/tree.ts).
 *
 * The trace is looked up in `<traces table>_trace_id_ts` first: it gives the window the spans are in,
 * so the span query prunes partitions however old the trace link is. `LIMIT 1 BY SpanId` drops the
 * exact duplicates the browser SDK sends.
 */
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import { RAW_KIND, RAW_STATUS_ERROR } from '../constants';
import { toMillis } from './rows';
import { ContractQuery, Row } from './useContract';
import { DB_SYSTEM_EXPR, normalisedStatement, queryHash } from '../sql/dbStatement';

/** Hard cap of spans drawn (DC-WF-01 `traceItemsMax`). */
export const TRACE_MAX_ITEMS = 5000;
/** The exporter's trace-id lookup table suffix. */
export const TRACE_LOOKUP_SUFFIX = '_trace_id_ts';
/** Trace ids are 32 hex digits; anything else never reaches SQL as an identifier. */
const TRACE_ID_PATTERN = /^[0-9a-fA-F]{1,64}$/;
const EXCEPTION_EVENT = 'exception';
/** Kibana reads incoming links in a +-4 day window around the trace (DC-WF-03). */
const LINK_WINDOW_DAYS = 4;
const MAX_ERRORS = 1000;
/** Waterfall rows preview this many characters of a database statement. */
const DB_PREVIEW_CHARS = 200;
const DB_STATEMENT_EXPR = `coalesce(nullIf(SpanAttributes['db.query.text'], ''), SpanAttributes['db.statement'])`;
/**
 * The Databases query id of this span, the same expression the Databases pages group by
 * (sql/dbStatement.ts `queryHash(normalisedStatement(stmt, sys))`): command systems keep the command
 * word, SQL goes through normalizeQuery, a span without statement falls back to its name.
 */
/** Same id as the Databases tab (sql/dbStatement.ts), so the flyout's link opens that query. */
const DB_QUERY_HASH_EXPR = queryHash(normalisedStatement('stmt', DB_SYSTEM_EXPR));

export type Outcome = 'success' | 'failure';

export interface TraceInput {
  database: string;
  tracesTable: string;
  traceId: string;
}

export interface TraceItem {
  id: string;
  parentId: string;
  name: string;
  service: string;
  timestampUs: number;
  durationUs: number;
  kind: string;
  isTransaction: boolean;
  outcome: Outcome;
  /** db | messaging | external | '' (DC-WF-01). */
  spanType: string;
  /** postgresql, grpc, http ... */
  spanSubtype: string;
  httpStatus: number;
  /** Exception events on this span. */
  errorCount: number;
  outgoingLinks: number;
  /** DB spans: the start of the statement (WaterfallRow preview); '' otherwise. */
  dbStatement: string;
}

export interface TraceError {
  spanId: string;
  timestampUs: number;
  type: string;
  message: string;
  stack: string;
  /** A span with StatusCode=Error and no exception event: the status message stands in for the error. */
  fromStatus: boolean;
}

export interface KeyValue {
  key: string;
  value: string;
}

export interface SpanDetail {
  id: string;
  statusMessage: string;
  statusCode: string;
  scope: string;
  timestampMs: number;
  spanAttributes: KeyValue[];
  resourceAttributes: KeyValue[];
  /** Outgoing links as `traceId:spanId`. */
  links: Array<{ traceId: string; spanId: string }>;
  /** Spans in other traces that link to this one. */
  incomingLinks: number;
  /** Span events (exceptions included) in time order. */
  events: SpanEvent[];
  /** DB spans: the Databases query id (hash of the normalised statement), '' for other spans. */
  dbQueryHash: string;
}

export interface SpanEvent {
  name: string;
  timestampUs: number;
  attributes: KeyValue[];
}

/** Is `value` usable as a trace id? URL input is untrusted. */
export function isTraceId(value: string): boolean {
  return TRACE_ID_PATTERN.test(value);
}

/** DC-WF-01: the spans of one trace, parentless first. */
export function traceItemsQuery(input: TraceInput): ContractQuery<TraceItem[]> | null {
  if (!isTraceId(input.traceId)) {
    return null;
  }
  const status = `toUInt32OrZero(coalesce(nullIf(SpanAttributes['http.response.status_code'], ''), SpanAttributes['http.status_code']))`;
  const db = `coalesce(nullIf(SpanAttributes['db.system.name'], ''), SpanAttributes['db.system'])`;
  const rpc = `(SpanAttributes['rpc.system'] != '' OR SpanAttributes['rpc.system.name'] != '')`;
  const http = `(SpanAttributes['http.request.method'] != '' OR SpanAttributes['http.method'] != '')`;
  return {
    id: 'DC-WF-01',
    source: 'raw',
    sql: `${traceWindow(input)}
SELECT SpanId AS id, SpanName AS name, ServiceName AS service,
  toUnixTimestamp64Micro(Timestamp) AS timestampUs, intDiv(Duration, 1000) AS durationUs, ParentSpanId AS parentId,
  SpanKind AS kind,
  (ParentSpanId = '' OR SpanKind IN (${quoteString(RAW_KIND.server)}, ${quoteString(RAW_KIND.consumer)})) AS isTransaction,
  multiIf(StatusCode = ${quoteString(RAW_STATUS_ERROR)}, 'failure',
    StatusCode = 'Unset' AND SpanKind = ${quoteString(RAW_KIND.server)} AND ${status} >= 500, 'failure',
    StatusCode = 'Unset' AND SpanKind = ${quoteString(RAW_KIND.client)} AND ${status} >= 400, 'failure', 'success') AS outcome,
  multiIf(${db} != '', 'db', SpanAttributes['messaging.system'] != '', 'messaging', ${http} OR ${rpc}, 'external', '') AS spanType,
  coalesce(nullIf(${db}, ''), nullIf(SpanAttributes['messaging.system'], ''), nullIf(SpanAttributes['rpc.system'], ''),
    nullIf(SpanAttributes['rpc.system.name'], ''), if(${http}, 'http', '')) AS spanSubtype,
  ${status} AS httpStatus,
  arrayCount(n -> n = ${quoteString(EXCEPTION_EVENT)}, Events.Name) AS errorCount,
  length(Links.TraceId) AS outgoingLinks,
  if(${db} != '', substring(${DB_STATEMENT_EXPR}, 1, ${DB_PREVIEW_CHARS}), '') AS dbStatement
${tracesFrom(input)}
ORDER BY (ParentSpanId != '') ASC, Duration DESC, Timestamp ASC
LIMIT 1 BY SpanId
LIMIT ${TRACE_MAX_ITEMS}
SETTINGS max_execution_time = 30, max_memory_usage = 500000000`,
    map: (rows) =>
      rows.map((r) => ({
        id: String(r.id),
        parentId: String(r.parentId ?? ''),
        name: String(r.name ?? ''),
        service: String(r.service ?? ''),
        timestampUs: Number(r.timestampUs),
        durationUs: Number(r.durationUs),
        kind: String(r.kind ?? ''),
        isTransaction: Boolean(Number(r.isTransaction)),
        outcome: String(r.outcome) === 'failure' ? 'failure' : 'success',
        spanType: String(r.spanType ?? ''),
        spanSubtype: String(r.spanSubtype ?? ''),
        httpStatus: Number(r.httpStatus ?? 0),
        errorCount: Number(r.errorCount ?? 0),
        outgoingLinks: Number(r.outgoingLinks ?? 0),
        dbStatement: String(r.dbStatement ?? ''),
      })),
  };
}

/**
 * DC-WF-03 trace errors, newest first: the exception events of the trace, plus one entry per span
 * with StatusCode=Error and no exception event (so a span is never counted twice).
 */
export function traceErrorsQuery(input: TraceInput): ContractQuery<TraceError[]> | null {
  if (!isTraceId(input.traceId)) {
    return null;
  }
  // Each branch carries its own WITH: a CTE is not visible across UNION ALL.
  return {
    id: 'DC-WF-03-errors',
    source: 'raw',
    sql: `SELECT * FROM (
${traceWindow(input)}
SELECT SpanId AS spanId, toUnixTimestamp64Micro(evTs) AS timestampUs, evAttr['exception.type'] AS type,
  evAttr['exception.message'] AS message, evAttr['exception.stacktrace'] AS stack, 0 AS fromStatus
${tracesFrom(input, 'ARRAY JOIN Events.Timestamp AS evTs, Events.Name AS evName, Events.Attributes AS evAttr')}
  AND evName = ${quoteString(EXCEPTION_EVENT)}
UNION ALL
${traceWindow(input)}
SELECT SpanId AS spanId, toUnixTimestamp64Micro(Timestamp) AS timestampUs, '' AS type,
  StatusMessage AS message, '' AS stack, 1 AS fromStatus
${tracesFrom(input)}
  AND StatusCode = ${quoteString(RAW_STATUS_ERROR)} AND NOT has(Events.Name, ${quoteString(EXCEPTION_EVENT)})
)
ORDER BY timestampUs DESC
LIMIT ${MAX_ERRORS}`,
    map: (rows) =>
      rows.map((r) => ({
        spanId: String(r.spanId),
        timestampUs: Number(r.timestampUs),
        type: String(r.type ?? ''),
        message: String(r.message ?? ''),
        stack: String(r.stack ?? ''),
        fromStatus: Boolean(Number(r.fromStatus ?? 0)),
      })),
  };
}

/** DC-WF-03 flyout: the attributes of one span (Metadata tab) and its links. */
export function spanDetailQuery(input: TraceInput & { spanId: string }): ContractQuery<SpanDetail | null> | null {
  if (!isTraceId(input.traceId) || !isTraceId(input.spanId)) {
    return null;
  }
  return {
    id: 'DC-WF-03',
    source: 'raw',
    sql: `${traceWindow(input)}
SELECT SpanId AS id, StatusMessage AS statusMessage, StatusCode AS statusCode, ScopeName AS scope,
  toUnixTimestamp64Milli(Timestamp) AS timestampMs,
  mapKeys(SpanAttributes) AS spanKeys, mapValues(SpanAttributes) AS spanVals,
  mapKeys(ResourceAttributes) AS resKeys, mapValues(ResourceAttributes) AS resVals,
  Links.TraceId AS linkTraces, Links.SpanId AS linkSpans,
  arrayMap(t -> toUnixTimestamp64Micro(t), Events.Timestamp) AS evTimes, Events.Name AS evNames, Events.Attributes AS evAttrs,
  coalesce(nullIf(${DB_STATEMENT_EXPR}, ''), SpanName) AS stmt,
  if(${DB_STATEMENT_EXPR} != '', ${DB_QUERY_HASH_EXPR}, '') AS dbQueryHash,
  (SELECT count() FROM ${quoteIdentifier(input.database)}.${quoteIdentifier(input.tracesTable)}
   ARRAY JOIN Links.TraceId AS lTrace, Links.SpanId AS lSpan
   WHERE Timestamp BETWEEN (SELECT s FROM win) - INTERVAL ${LINK_WINDOW_DAYS} DAY AND (SELECT e FROM win) + INTERVAL ${LINK_WINDOW_DAYS} DAY
     AND lTrace = ${quoteString(input.traceId)} AND lSpan = ${quoteString(input.spanId)}) AS incoming
${tracesFrom(input)}
AND SpanId = ${quoteString(input.spanId)}
LIMIT 1`,
    map: (rows) => (rows.length > 0 ? mapDetail(rows[0]) : null),
  };
}

function mapDetail(r: Row): SpanDetail {
  const traces = Array.isArray(r.linkTraces) ? (r.linkTraces as string[]) : [];
  const spans = Array.isArray(r.linkSpans) ? (r.linkSpans as string[]) : [];
  return {
    id: String(r.id),
    statusMessage: String(r.statusMessage ?? ''),
    statusCode: String(r.statusCode ?? ''),
    scope: String(r.scope ?? ''),
    timestampMs: toMillis(r.timestampMs),
    spanAttributes: zipPairs(r.spanKeys, r.spanVals),
    resourceAttributes: zipPairs(r.resKeys, r.resVals),
    links: traces.map((t, i) => ({ traceId: t, spanId: spans[i] ?? '' })),
    incomingLinks: Number(r.incoming ?? 0),
    events: mapEvents(r),
    dbQueryHash: String(r.dbQueryHash ?? ''),
  };
}

function mapEvents(r: Row): SpanEvent[] {
  const names = Array.isArray(r.evNames) ? (r.evNames as string[]) : [];
  const times = Array.isArray(r.evTimes) ? (r.evTimes as unknown[]) : [];
  const attrs = Array.isArray(r.evAttrs) ? (r.evAttrs as Array<Record<string, string>>) : [];
  return names
    .map((name, i) => ({
      name,
      timestampUs: Number(times[i] ?? 0),
      attributes: Object.entries(attrs[i] ?? {})
        .map(([key, value]) => ({ key, value: String(value) }))
        .sort((a, b) => a.key.localeCompare(b.key)),
    }))
    .sort((a, b) => a.timestampUs - b.timestampUs);
}

function zipPairs(keys: unknown, values: unknown): KeyValue[] {
  const ks = Array.isArray(keys) ? keys : [];
  const vs = Array.isArray(values) ? values : [];
  return ks.map((k, i) => ({ key: String(k), value: String(vs[i] ?? '') })).sort((a, b) => a.key.localeCompare(b.key));
}

/** The trace's time window from the lookup table; `Start`/`End` are whole seconds, hence the +1 s. */
export function traceWindow(input: TraceInput): string {
  const lookup = `${quoteIdentifier(input.database)}.${quoteIdentifier(`${input.tracesTable}${TRACE_LOOKUP_SUFFIX}`)}`;
  return `WITH win AS (SELECT min(Start) AS s, max(End) + 1 AS e FROM ${lookup} WHERE TraceId = ${quoteString(input.traceId)})`;
}

export function tracesFrom(input: TraceInput, join = ''): string {
  return `FROM ${quoteIdentifier(input.database)}.${quoteIdentifier(input.tracesTable)}${join ? `\n${join}` : ''}
WHERE TraceId = ${quoteString(input.traceId)} AND Timestamp BETWEEN (SELECT s FROM win) AND (SELECT e FROM win)`;
}
