/**
 * Errors (feature 9): DC-ERR-01..06 re-based in docs/spec/apm/rebase/waterfall-errors.md, plus the
 * errors from logs of docs/spec/apm/logs.md APM-LOGS-11.
 *
 * Source: raw spans only (an error is an `exception` span event; spanmetrics and the service graph
 * carry no events). Every query shares the `errs` CTE: one row per exception event with its span,
 * its grouping key (md5 of the exception type and the normalised stack frames) and a deterministic
 * error id. The search bar, filter pills and environment apply to the span the event sits on.
 */
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import { RAW_KIND } from '../constants';
import { RAW_FAILED, RAW_TRANSACTION } from '../sql/raw';
import { spanErrorKey } from './logs';
import { toMillis } from './rows';
import { ContractQuery, Row } from './useContract';

/** The span event OTel SDKs record exceptions as, and its attributes. */
const EXCEPTION_EVENT = 'exception';
const EXC = {
  type: 'exception.type',
  message: 'exception.message',
  stack: 'exception.stacktrace',
  escaped: 'exception.escaped',
} as const;

/** Shown when an exception has a type but no message (Kibana's `[EMPTY]`). */
export const EMPTY_MESSAGE = '[EMPTY]';

/** A span started up to this long before the range can still throw inside it (DC-ERR-01 caveat). */
const SPAN_LOOKBACK_MINUTES = 5;
/** Group list cap, like Kibana's 500 + 1 detection of "more". */
export const ERROR_GROUP_LIMIT = 500;
/** Samples of one group (Kibana's occurrences cap). */
export const ERROR_SAMPLE_LIMIT = 10_000;
/** Group id characters Kibana shows. */
export const GROUP_ID_SHORT = 5;

export interface ErrorsInput {
  database: string;
  tracesTable: string;
  service: string;
  /** Search bar / pills / environment conditions (raw span columns). */
  conditions: string[];
}

export interface ErrorGroup {
  groupId: string;
  occurrences: number;
  lastSeen: number;
  message: string;
  type: string;
  handled: boolean;
  traceId: string;
}

export interface ErrorPoint {
  time: number;
  count: number;
}

export interface ErrorSample {
  errorId: string;
  traceId: string;
  spanId: string;
  time: number;
}

export interface ErrorDetail {
  errorId: string;
  groupId: string;
  time: number;
  type: string;
  message: string;
  handled: boolean;
  stack: string;
  traceId: string;
  spanId: string;
  spanName: string;
  spanKind: string;
  isTransaction: boolean;
  /** The transaction the error belongs to (own name, or the parent span's for a child span). */
  transactionName: string;
  serviceName: string;
  spanAttributes: Record<string, string>;
  resourceAttributes: Record<string, string>;
}

export interface FailedRatePoint {
  time: number;
  rate: number | null;
}

/**
 * DC-ERR-02: error groups of the service, most occurrences first. A group merges exceptions with
 * different messages (same type and frames), so its row shows the most frequent message, the latest
 * of equally frequent ones: deterministic between loads (it used to be arbitrary).
 */
export function errorGroupsQuery(input: ErrorsInput): ContractQuery<ErrorGroup[]> {
  return {
    id: 'DC-ERR-02',
    source: 'raw',
    sql: `${errsCte(input)}
SELECT grouping_key AS groupId, sum(n) AS occurrences, toUnixTimestamp64Milli(max(last)) AS lastSeen,
    argMax(message, (n, last)) AS message, argMax(type, (n, last)) AS type, argMax(handled, (n, last)) AS handled, argMax(traceId, (n, last)) AS traceId
FROM (
  SELECT grouping_key, message, type, handled, count() AS n, max(ts) AS last, argMax(TraceId, ts) AS traceId
  FROM errs
  GROUP BY grouping_key, message, type, handled
)
GROUP BY grouping_key
ORDER BY occurrences DESC, grouping_key ASC
LIMIT ${ERROR_GROUP_LIMIT + 1}
SETTINGS max_execution_time = 30`,
    map: (rows) =>
      rows.map((r) => ({
        groupId: String(r.groupId ?? ''),
        occurrences: Number(r.occurrences ?? 0),
        lastSeen: Number(r.lastSeen ?? 0),
        message: String(r.message ?? ''),
        type: String(r.type ?? ''),
        handled: Number(r.handled ?? 1) !== 0,
        traceId: String(r.traceId ?? ''),
      })),
  };
}

/** DC-ERR-03: occurrences per bucket for the listed groups (table sparklines). */
export function errorGroupSparklinesQuery(
  input: ErrorsInput & { groupIds: string[]; bucketSeconds: number }
): ContractQuery<Map<string, ErrorPoint[]>> {
  const ids = input.groupIds.map(quoteString).join(', ') || "''";
  return {
    id: 'DC-ERR-03',
    source: 'raw',
    sql: `${errsCte(input, [`grouping_key IN (${ids})`])}
SELECT grouping_key AS groupId, ${bucketMs(input.bucketSeconds)} AS bucket, count() AS n
FROM errs
GROUP BY groupId, bucket ORDER BY bucket`,
    map: (rows) => {
      const out = new Map<string, ErrorPoint[]>();
      for (const r of rows) {
        const id = String(r.groupId ?? '');
        out.set(id, [...(out.get(id) ?? []), { time: toMillis(r.bucket), count: Number(r.n ?? 0) }]);
      }
      return out;
    },
  };
}

/** DC-ERR-04: error occurrences over time, of the whole service or one group. */
export function errorDistributionQuery(
  input: ErrorsInput & { groupId?: string; bucketSeconds: number }
): ContractQuery<ErrorPoint[]> {
  return {
    id: 'DC-ERR-04',
    source: 'raw',
    sql: `${errsCte(input, input.groupId ? [`grouping_key = ${quoteString(input.groupId)}`] : [])}
SELECT ${bucketMs(input.bucketSeconds)} AS bucket, count() AS n
FROM errs GROUP BY bucket ORDER BY bucket`,
    map: (rows) => rows.map((r) => ({ time: toMillis(r.bucket), count: Number(r.n ?? 0) })),
  };
}

/** The failed transaction rate of the service (the Errors tab chart; same rule as the overview). */
export function failedRateQuery(input: ErrorsInput & { bucketSeconds: number }): ContractQuery<FailedRatePoint[]> {
  return {
    id: 'DC-OVR-03',
    source: 'raw',
    sql: `SELECT toStartOfInterval(Timestamp, INTERVAL ${Math.round(input.bucketSeconds)} SECOND) AS bucket,
    count() AS calls, countIf(${RAW_FAILED}) AS failures
FROM ${table(input)}
WHERE ${[
      `ServiceName = ${quoteString(input.service)}`,
      'Timestamp >= $__fromTime AND Timestamp <= $__toTime',
      RAW_TRANSACTION,
      ...input.conditions,
    ].join('\n  AND ')}
GROUP BY bucket ORDER BY bucket`,
    map: (rows) =>
      rows.map((r) => {
        const calls = Number(r.calls ?? 0);
        return { time: toMillis(r.bucket), rate: calls > 0 ? Number(r.failures ?? 0) / calls : null };
      }),
  };
}

/** DC-ERR-05: the samples of a group, newest first. */
export function errorSamplesQuery(input: ErrorsInput & { groupId: string }): ContractQuery<ErrorSample[]> {
  return {
    id: 'DC-ERR-05',
    source: 'raw',
    sql: `${errsCte(input, [`grouping_key = ${quoteString(input.groupId)}`])}
SELECT error_id AS errorId, TraceId AS traceId, SpanId AS spanId, toUnixTimestamp64Milli(ts) AS time
FROM errs ORDER BY ts DESC, error_id ASC LIMIT ${ERROR_SAMPLE_LIMIT}`,
    map: (rows) =>
      rows.map((r) => ({
        errorId: String(r.errorId ?? ''),
        traceId: String(r.traceId ?? ''),
        spanId: String(r.spanId ?? ''),
        time: Number(r.time ?? 0),
      })),
  };
}

/**
 * DC-ERR-06: one sample with its span and its transaction name. The scan is pinned to the sample's
 * trace and span, so it costs one bloom lookup however busy the range is.
 */
export function errorDetailQuery(input: ErrorsInput & { sample: ErrorSample }): ContractQuery<ErrorDetail | null> {
  const { sample } = input;
  const pinned = [`TraceId = ${quoteString(sample.traceId)}`, `SpanId = ${quoteString(sample.spanId)}`];
  return {
    id: 'DC-ERR-06',
    source: 'raw',
    sql: `${errsCte(input, [`error_id = ${quoteString(sample.errorId)}`], pinned)}
SELECT e.error_id AS errorId, e.grouping_key AS groupId, toUnixTimestamp64Milli(e.ts) AS time, e.type AS type,
    e.message AS message, e.handled AS handled, e.stack AS stack, e.TraceId AS traceId, e.SpanId AS spanId,
    e.SpanName AS spanName, e.SpanKind AS spanKind, e.isTxn AS isTxn, e.ServiceName AS serviceName,
    if(e.isTxn, e.SpanName, p.SpanName) AS transactionName, e.SpanAttributes AS spanAttributes, e.ResourceAttributes AS resourceAttributes
FROM errs e
LEFT JOIN (
  SELECT SpanId, SpanName FROM ${table(input)}
  WHERE TraceId = ${quoteString(sample.traceId)} AND Timestamp >= $__fromTime - INTERVAL ${SPAN_LOOKBACK_MINUTES} MINUTE AND Timestamp <= $__toTime
  LIMIT 1 BY SpanId
) p ON p.SpanId = e.ParentSpanId
LIMIT 1`,
    map: (rows) => (rows[0] ? toDetail(rows[0]) : null),
  };
}

/** Most traces looked up for the dedupe (the error log groups are capped at 100). */
const TRACE_REF_LIMIT = 200;

/**
 * APM-LOGS-11 dedupe, span side: the `traceId/type` keys (`spanErrorKey`) of the exception events
 * anywhere in the given traces. An error log group whose sample trace has an exception event of the
 * same type is also a span error (`dedupeLogErrors` in contracts/logs.ts). The span id is not part
 * of the key: the log is often written on the parent of the span that recorded the exception.
 * Null when there is nothing to look up.
 */
export function spanErrorKeysQuery(input: { database: string; tracesTable: string; traceIds: string[] }): ContractQuery<Set<string>> | null {
  const ids = [...new Set(input.traceIds.filter((t) => t !== ''))].slice(0, TRACE_REF_LIMIT);
  if (ids.length === 0) {
    return null;
  }
  const list = ids.map(quoteString).join(', ');
  return {
    id: 'DC-ERR-07',
    source: 'raw',
    sql: `SELECT TraceId AS traceId, EvAttr['${EXC.type}'] AS type
FROM ${quoteIdentifier(input.database)}.${quoteIdentifier(input.tracesTable)}
ARRAY JOIN Events.Name AS EvName, Events.Attributes AS EvAttr
WHERE TraceId IN (${list}) AND EvName = ${quoteString(EXCEPTION_EVENT)}
  AND Timestamp >= $__fromTime - INTERVAL ${SPAN_LOOKBACK_MINUTES} MINUTE AND Timestamp <= $__toTime
GROUP BY traceId, type`,
    map: (rows) => new Set(rows.map((r) => spanErrorKey(String(r.traceId ?? ''), String(r.type ?? '')))),
  };
}

/** Groups-table sort columns (URL `sortField`); the default is occurrences, most first. */
export type ErrorSortField = 'groupId' | 'type' | 'message' | 'lastSeen' | 'occurrences';
export interface ErrorSort {
  field: ErrorSortField;
  direction: 'asc' | 'desc';
}
export const DEFAULT_ERROR_SORT: ErrorSort = { field: 'occurrences', direction: 'desc' };

const SORT_VALUE: Record<ErrorSortField, (g: ErrorGroup) => string | number> = {
  groupId: (g) => g.groupId,
  type: (g) => g.type.toLowerCase(),
  message: (g) => g.message.toLowerCase(),
  lastSeen: (g) => g.lastSeen,
  occurrences: (g) => g.occurrences,
};

/** URL values are untrusted: anything unknown is the default sort. */
export function parseErrorSort(field: string | undefined, direction: string | undefined): ErrorSort {
  if (!field || !Object.prototype.hasOwnProperty.call(SORT_VALUE, field)) {
    return DEFAULT_ERROR_SORT;
  }
  return { field: field as ErrorSortField, direction: direction === 'asc' ? 'asc' : 'desc' };
}

/** Stable sort: ties keep the contract's order (occurrences, then group id). */
export function sortErrorGroups(groups: ErrorGroup[], sort: ErrorSort): ErrorGroup[] {
  const pick = SORT_VALUE[sort.field];
  const sign = sort.direction === 'asc' ? 1 : -1;
  return [...groups].sort((a, b) => {
    const x = pick(a);
    const y = pick(b);
    return x === y ? 0 : x > y ? sign : -sign;
  });
}

/** Trace / span ids are hex; anything else in the URL is not a trace scope. */
const HEX_ID = /^[0-9a-f]{1,64}$/i;

/**
 * Span conditions for the Errors tab opened from the waterfall's "View error" (`trace` and `span`
 * URL keys; Kibana: kuery trace.id and span.id): only the exceptions on that trace (and span).
 */
export function traceScopeConditions(traceId: string | undefined, spanId: string | undefined): string[] {
  if (!traceId || !HEX_ID.test(traceId)) {
    return [];
  }
  const out = [`TraceId = ${quoteString(traceId)}`];
  if (spanId && HEX_ID.test(spanId)) {
    out.push(`SpanId = ${quoteString(spanId)}`);
  }
  return out;
}

/** Kibana's display id: the first characters of the group id. */
export function shortGroupId(groupId: string): string {
  return groupId.slice(0, GROUP_ID_SHORT);
}

/** First non-empty line of an exception message (database errors carry long multi-line texts). */
export function messageTitle(message: string): string {
  return (
    message
      .split('\n')
      .find((l) => l.trim() !== '')
      ?.trim() ?? message
  );
}

/** Group ids are md5 hex; anything else in the URL is not a group. */
export function isGroupId(value: string | undefined): value is string {
  return value !== undefined && /^[0-9a-f]{32}$/.test(value);
}

/** Next/previous sample index clamped to the list. */
export function clampSample(index: number, total: number): number {
  return Math.max(0, Math.min(total - 1, Number.isFinite(index) ? Math.trunc(index) : 0));
}

/**
 * The shown sample's index (ERRORS-02): the stable `errorId` wins when it is in the list, so a shared
 * link keeps its error while newer ones arrive; else the `sample` index, clamped.
 */
export function selectedSampleIndex(list: ErrorSample[], errorId: string | undefined, fallbackIndex: number): number {
  const found = errorId ? list.findIndex((s) => s.errorId === errorId) : -1;
  return found >= 0 ? found : clampSample(fallbackIndex, list.length);
}

/**
 * The `errs` CTE. `outer` conditions use the CTE's columns (grouping_key, error_id, ts); `inner`
 * ones the span columns. Span-level scope: service, the search conditions, and the exception filter
 * that prunes spans before the array join.
 */
function errsCte(input: ErrorsInput, outer: string[] = [], inner: string[] = []): string {
  const stackLines = `arrayFilter(l -> match(l, '^\\\\s*at\\\\s'), splitByChar('\\n', stack))`;
  const frame = `replaceRegexpOne(replaceRegexpOne(extract(l, '^\\\\s*at\\\\s+(.*)$'), '\\\\s*\\\\(.*$', ''), ':[0-9]+(:[0-9]+)?$', '')`;
  const spanWhere = [
    `ServiceName = ${quoteString(input.service)}`,
    `Timestamp >= $__fromTime - INTERVAL ${SPAN_LOOKBACK_MINUTES} MINUTE AND Timestamp <= $__toTime`,
    `has(Events.Name, ${quoteString(EXCEPTION_EVENT)})`,
    ...inner,
    ...input.conditions,
  ];
  const outerWhere = ['ts >= $__fromTime AND ts <= $__toTime', ...outer];
  return `WITH errs AS (
  SELECT * FROM (
    SELECT EvTs AS ts, ServiceName, TraceId, SpanId, ParentSpanId, SpanKind, SpanName, StatusCode,
      (ParentSpanId = '' OR SpanKind IN (${quoteString(RAW_KIND.server)}, ${quoteString(RAW_KIND.consumer)})) AS isTxn,
      ResourceAttributes, SpanAttributes,
      EvAttr['${EXC.type}'] AS type,
      if(EvAttr['${EXC.message}'] = '' AND EvAttr['${EXC.type}'] != '', '${EMPTY_MESSAGE}', EvAttr['${EXC.message}']) AS message,
      NOT (EvAttr['${EXC.escaped}'] = 'true') AS handled,
      EvAttr['${EXC.stack}'] AS stack,
      arrayStringConcat(arrayMap(l -> ${frame}, ${stackLines}), '|') AS frameTokens,
      lower(hex(MD5(concat(type, frameTokens, if(type = '' AND frameTokens = '', message, ''))))) AS grouping_key,
      lower(hex(MD5(concat(TraceId, SpanId, toString(idx), toString(EvTs))))) AS error_id
    FROM ${table(input)}
    ARRAY JOIN Events.Timestamp AS EvTs, Events.Name AS EvName, Events.Attributes AS EvAttr, arrayEnumerate(Events.Name) AS idx
    WHERE ${spanWhere.join('\n      AND ')}
      AND EvName = ${quoteString(EXCEPTION_EVENT)} AND (EvAttr['${EXC.type}'] != '' OR EvAttr['${EXC.message}'] != '')
  ) WHERE ${outerWhere.join(' AND ')}
)`;
}

function toDetail(r: Row): ErrorDetail {
  return {
    errorId: String(r.errorId ?? ''),
    groupId: String(r.groupId ?? ''),
    time: Number(r.time ?? 0),
    type: String(r.type ?? ''),
    message: String(r.message ?? ''),
    handled: Number(r.handled ?? 1) !== 0,
    stack: String(r.stack ?? ''),
    traceId: String(r.traceId ?? ''),
    spanId: String(r.spanId ?? ''),
    spanName: String(r.spanName ?? ''),
    spanKind: String(r.spanKind ?? ''),
    isTransaction: Number(r.isTxn ?? 0) !== 0,
    transactionName: String(r.transactionName ?? ''),
    serviceName: String(r.serviceName ?? ''),
    spanAttributes: stringMap(r.spanAttributes),
    resourceAttributes: stringMap(r.resourceAttributes),
  };
}

function stringMap(v: unknown): Record<string, string> {
  if (!v || typeof v !== 'object') {
    return {};
  }
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, String(x)]));
}

/** Epoch-aligned bucket start in ms (DC-ERR-03/04), so the buckets line up with the charts. */
function bucketMs(bucketSeconds: number): string {
  const ms = Math.max(1, Math.round(bucketSeconds)) * 1000;
  return `intDiv(toUnixTimestamp64Milli(ts), ${ms}) * ${ms}`;
}

function table(input: Pick<ErrorsInput, 'database' | 'tracesTable'>): string {
  return `${quoteIdentifier(input.database)}.${quoteIdentifier(input.tracesTable)}`;
}

/** Zero-fills a bucketed series over the range, so bars and sparklines show empty buckets. */
export function fillBuckets(points: ErrorPoint[], fromMs: number, toMs: number, bucketMillis: number): ErrorPoint[] {
  const byTime = new Map(points.map((p) => [p.time, p.count]));
  const out: ErrorPoint[] = [];
  for (let t = Math.floor(fromMs / bucketMillis) * bucketMillis; t <= toMs; t += bucketMillis) {
    out.push({ time: t, count: byTime.get(t) ?? 0 });
  }
  return out;
}
