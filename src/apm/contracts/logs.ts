/**
 * Logs in APM (feature 20; docs/spec/apm/logs.md APM-LOGS-02..09): a service's log events, their
 * volume by level, log patterns, and the logs of one trace (counts per span for the waterfall).
 *
 * Reads the APM logs data view (settings.ts) with its column mapping for time, service, trace id,
 * body and severity text; `SeverityNumber` and `SpanId` are the OTel exporter's column names.
 * Level = OTel severity-number ranges, falling back to the text for SDKs that send 0 (APM-LOGS-08).
 */
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import { SourceConfig } from '../../types';
import { ContractQuery, Row } from './useContract';
import { toMillis } from './rows';

export const LOG_SEVERITY_NUMBER = 'SeverityNumber';
export const LOG_SPAN_ID = 'SpanId';
/** OTel exporter columns behind the empty-body fallback (APM-LOGS-14). */
export const LOG_EVENT_NAME = 'EventName';
export const LOG_SCOPE_NAME = 'ScopeName';
const WHERE_JOIN = '\n  AND ';
/** Log attribute that marks an exception record (OTel semantic conventions). */
export const LOG_EXCEPTION_TYPE = "LogAttributes['exception.type']";
export const LOG_EXCEPTION_MESSAGE = "LogAttributes['exception.message']";
/** Error log groups listed (the Errors tab pages through them). */
export const LOG_ERROR_GROUPS_LIMIT = 100;

/** Columns the logs data view maps beyond the shared roles (APM-LOGS-01); defaults = the OTel exporter's. */
export interface LogRoles {
  spanId: string;
  severityNumber: string;
}
export const DEFAULT_LOG_ROLES: LogRoles = { spanId: LOG_SPAN_ID, severityNumber: LOG_SEVERITY_NUMBER };
/** OTel "ERROR" and above (APM-LOGS-01 default threshold). */
export const LOG_ERROR_SEVERITY = 17;
/** Log events shown in the Logs tab (newest first); Discover has the rest. */
export const LOG_EVENTS_LIMIT = 500;
/** Patterns listed; the long tail is in Discover. */
export const LOG_PATTERNS_LIMIT = 100;
/** Timeline buckets per pattern (Discover's rule). */
export const PATTERN_BUCKETS = 14;
/** Above this many logs in the range, patterns are computed on a 30% sample (APM-LOGS-04). */
export const PATTERN_SAMPLE_ROWS = 1_000_000;
export const PATTERN_SAMPLE_SHARE = 0.3;
/** Trace logs are read from trace start - pad to trace end + pad (traceToLogsLink TIME_PAD_MS). */
export const TRACE_LOGS_PAD_MS = 5 * 60_000;

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'unknown'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface LogsScope {
  /** The APM logs data view. */
  view: SourceConfig;
  /** Extra WHERE conditions (search, pills, environment) compiled for the logs view. */
  conditions: string[];
  service?: string;
  roles?: LogRoles;
}

export interface LogEvent {
  time: number;
  level: LogLevel;
  severityText: string;
  body: string;
  /** The OTel event name of the record ('' when none); shown as a label before the body. */
  eventName: string;
  service: string;
  traceId: string;
  spanId: string;
}

export interface LevelPoint {
  time: number;
  level: LogLevel;
  count: number;
}

export type PatternChange = 'spike' | 'step' | 'none';

export interface LogPattern {
  pattern: string;
  count: number;
  /** Counts per timeline bucket, PATTERN_BUCKETS long. */
  timeline: number[];
  /** Spike = one burst bucket, step = the level moves for good, none = flat ("No change"). */
  change: PatternChange;
  /** Start of the spike / step bucket; undefined when the timeline has no change point. */
  changeAt?: number;
}

export interface TraceLogCounts {
  total: number;
  errors: number;
  services: number;
  /** Logs per span id ('' = logs with no span). */
  bySpan: Map<string, number>;
}

/** APM-LOGS-02: the newest log events of the scope. */
export function logEventsQuery(scope: LogsScope): ContractQuery<LogEvent[]> {
  const c = scope.view.columns;
  return {
    id: 'DC-LOGS-EVENTS',
    source: 'raw',
    sql: `SELECT ${col(c.timestamp)} AS t, ${levelSql(scope.view, scope.roles)} AS level, ${text(c.severity)} AS severityText,
    ${bodySql(c.body)} AS body, ${LOG_EVENT_NAME} AS eventName, ${text(c.serviceName)} AS service, ${text(c.traceId)} AS traceId, ${quoteIdentifier(roleOf(scope.roles).spanId)} AS spanId
FROM ${table(scope.view)}
WHERE ${where(scope).join('\n  AND ')}
ORDER BY t DESC
LIMIT ${LOG_EVENTS_LIMIT}`,
    map: (rows) =>
      rows.map((r) => ({
        time: toMillis(r.t),
        level: asLevel(r.level),
        severityText: String(r.severityText ?? ''),
        body: String(r.body ?? ''),
        eventName: String(r.eventName ?? ''),
        service: String(r.service ?? ''),
        traceId: String(r.traceId ?? ''),
        spanId: String(r.spanId ?? ''),
      })),
  };
}

/** APM-LOGS-02 histogram: log count per bucket and normalised level (stacks never split INFO/info). */
export function logVolumeQuery(scope: LogsScope, bucketSeconds: number): ContractQuery<LevelPoint[]> {
  return {
    id: 'DC-LOGS-VOLUME',
    source: 'raw',
    sql: `SELECT toStartOfInterval(${col(scope.view.columns.timestamp)}, INTERVAL ${Math.round(bucketSeconds)} SECOND) AS bucket,
    ${levelSql(scope.view, scope.roles)} AS level, count() AS n
FROM ${table(scope.view)}
WHERE ${where(scope).join('\n  AND ')}
GROUP BY bucket, level
ORDER BY bucket`,
    map: (rows) => rows.map((r) => ({ time: toMillis(r.bucket), level: asLevel(r.level), count: Number(r.n ?? 0) })),
  };
}

/**
 * APM-LOGS-04: patterns = the body with variable tokens replaced by `*`, counted per timeline bucket.
 * The top LOG_PATTERNS_LIMIT patterns by count are kept (in TypeScript, from the bucketed rows).
 */
export function logPatternsQuery(scope: LogsScope, range: { from: number; to: number }, sampled = false): ContractQuery<LogPattern[]> {
  const stepMs = Math.max(1000, Math.ceil((range.to - range.from) / PATTERN_BUCKETS));
  const ts = col(scope.view.columns.timestamp);
  return {
    id: 'DC-LOGS-PATTERNS',
    source: 'raw',
    sql: `SELECT ${patternSql(bodySql(scope.view.columns.body))} AS pattern,
    least(${PATTERN_BUCKETS - 1}, intDiv(toUnixTimestamp64Milli(toDateTime64(${ts}, 3)) - ${Math.round(range.from)}, ${stepMs})) AS b,
    count() AS n
FROM ${table(scope.view)}
WHERE ${[...where(scope), ...(sampled ? [sampleSql(ts)] : [])].join('\n  AND ')}
GROUP BY pattern, b`,
    map: (rows) => toPatterns(rows, range.from, stepMs),
  };
}

/** A stable ~30% sample of the rows (same rows on every refresh of the same range). */
export function sampleSql(timestampExpr: string): string {
  return `cityHash64(${timestampExpr}) % 10 < ${Math.round(PATTERN_SAMPLE_SHARE * 10)}`;
}

/** Condition keeping (or dropping, `exclude`) the logs of one pattern: the same normalisation as the patterns query. */
export function patternCondition(view: SourceConfig, pattern: string, exclude = false): string {
  return `${patternSql(bodySql(view.columns.body))} ${exclude ? '!=' : '='} ${quoteString(pattern)}`;
}

/** The longest literal run of a pattern: what Discover (no pattern filter) is asked to contain. */
export function patternLiteral(pattern: string): string {
  return pattern.split('*').reduce((best, part) => (part.trim().length > best.length ? part.trim() : best), '');
}

/** APM-LOGS-07 / 09: one trace's log count, error count, services and logs per span. */
export function traceLogCountsQuery(view: SourceConfig, traceId: string, roles?: LogRoles): ContractQuery<TraceLogCounts> {
  return {
    id: 'DC-LOGS-TRACE-COUNTS',
    source: 'raw',
    sql: `SELECT ${quoteIdentifier(roleOf(roles).spanId)} AS spanId, count() AS n, countIf(${errorSql(view, roles)}) AS errors,
    groupUniqArray(${text(view.columns.serviceName)}) AS services
FROM ${table(view)}
WHERE ${traceWhere(view, traceId).join('\n  AND ')}
GROUP BY spanId`,
    map: (rows) => {
      const bySpan = new Map<string, number>();
      const services = new Set<string>();
      let total = 0;
      let errors = 0;
      for (const r of rows) {
        const n = Number(r.n ?? 0);
        bySpan.set(String(r.spanId ?? ''), n);
        total += n;
        errors += Number(r.errors ?? 0);
        (Array.isArray(r.services) ? r.services : []).forEach((s) => services.add(String(s)));
      }
      return { total, errors, services: services.size, bySpan };
    },
  };
}

/** APM-LOGS-05: one trace's logs, oldest first (reads top-down like the waterfall). */
export function traceLogsQuery(view: SourceConfig, traceId: string, spanId?: string, roles?: LogRoles): ContractQuery<LogEvent[]> {
  const c = view.columns;
  const conditions = traceWhere(view, traceId);
  if (spanId) {
    conditions.push(`${quoteIdentifier(roleOf(roles).spanId)} = ${quoteString(spanId)}`);
  }
  return {
    id: 'DC-LOGS-TRACE',
    source: 'raw',
    sql: `SELECT ${col(c.timestamp)} AS t, ${levelSql(view, roles)} AS level, ${text(c.severity)} AS severityText,
    ${bodySql(c.body)} AS body, ${LOG_EVENT_NAME} AS eventName, ${text(c.serviceName)} AS service, ${text(c.traceId)} AS traceId, ${quoteIdentifier(roleOf(roles).spanId)} AS spanId
FROM ${table(view)}
WHERE ${conditions.join('\n  AND ')}
ORDER BY t
LIMIT ${LOG_EVENTS_LIMIT}`,
    map: (rows) => logEventsQuery({ view, conditions: [] }).map(rows),
  };
}

/** The normalised level (APM-LOGS-08): severity-number ranges, the text only when the number is 0. */
export function levelSql(view: SourceConfig, roles?: LogRoles): string {
  const num = quoteIdentifier(roleOf(roles).severityNumber);
  const txt = `lower(${text(view.columns.severity)})`;
  return `multiIf(${num} >= 21, 'fatal', ${num} >= 17, 'error', ${num} >= 13, 'warn', ${num} >= 9, 'info', ${num} >= 5, 'debug', ${num} >= 1, 'trace',
    ${txt} IN ('fatal', 'emergency', 'alert'), 'fatal', ${txt} IN ('err', 'error', 'critical', 'crit', 'severe'), 'error',
    ${txt} IN ('warn', 'warning'), 'warn', ${txt} IN ('trace', 'debug', 'info', 'information', 'notice'), 'info', 'unknown')`;
}

/**
 * Variable tokens -> `*`: every token holding a digit (ids like `OLJCESPC7Z`, hex, numbers,
 * durations like `2.8s`, versions) as one `*`, then `{...}` blobs; first 200 characters only.
 * ClickHouse's regex has no `\b`, so tokens are matched by their character class (lab-checked).
 */
export function patternSql(bodyExpr: string): string {
  const head = `substring(${bodyExpr}, 1, 200)`;
  const tokens = `replaceRegexpAll(${head}, '[A-Za-z0-9_-]*[0-9][A-Za-z0-9_.:-]*', '*')`;
  return `replaceRegexpAll(${tokens}, '\\\\{[^}]*\\\\}', '*')`;
}

/** Rows (pattern, bucket, n) -> top patterns with timeline and change type. */
export function toPatterns(rows: Row[], from: number, stepMs: number): LogPattern[] {
  const byPattern = new Map<string, number[]>();
  for (const r of rows) {
    const p = String(r.pattern ?? '');
    const b = Math.min(PATTERN_BUCKETS - 1, Math.max(0, Number(r.b ?? 0)));
    const timeline = byPattern.get(p) ?? new Array<number>(PATTERN_BUCKETS).fill(0);
    timeline[b] += Number(r.n ?? 0);
    byPattern.set(p, timeline);
  }
  return [...byPattern.entries()]
    .map(([pattern, timeline]) => ({ pattern, timeline, count: timeline.reduce((a, n) => a + n, 0), ...changeOf(timeline, from, stepMs) }))
    .sort((a, b) => b.count - a.count)
    .slice(0, LOG_PATTERNS_LIMIT);
}

/** A step needs the mean to move by at least this share of the larger side. */
const STEP_MIN_SHIFT = 0.5;
/** ...and move at least this many events (shift times the smaller side).*/
const STEP_MIN_EVENTS = 5;

/** A burst bucket must hold at least this many events... */
const SPIKE_MIN_EVENTS = 5;
/** ...and exceed the mean of the other buckets by this factor (a z-score over 14 buckets can hardly pass 3). */
const SPIKE_FACTOR = 3;
/** A burst is short: at most this many buckets reach half the peak (a longer plateau is a step). */
const SPIKE_MAX_HIGH_BUCKETS = 2;

/**
 * Spike = a bucket with at least 5 events that is above mean + 3 standard deviations or at least 3x
 * the mean of the other buckets, in a short burst (changeAt = that bucket). Step = the bucket where the level moves
 * for good (new pattern, ramp up, drop-off). Anything else is flat: `none` ("No change"), no change
 * point (Kibana labels flat timelines Stationary / No change).
 */
export function changeOf(timeline: number[], from: number, stepMs: number): Pick<LogPattern, 'change' | 'changeAt'> {
  const total = timeline.reduce((a, n) => a + n, 0);
  const mean = total / timeline.length;
  const sd = Math.sqrt(timeline.reduce((a, n) => a + (n - mean) ** 2, 0) / timeline.length);
  const peak = timeline.indexOf(Math.max(...timeline));
  const others = (total - timeline[peak]) / Math.max(1, timeline.length - 1);
  const high = timeline.filter((n) => n >= timeline[peak] / 2).length;
  if (timeline[peak] >= SPIKE_MIN_EVENTS && high <= SPIKE_MAX_HIGH_BUCKETS && (timeline[peak] > mean + 3 * sd || timeline[peak] >= SPIKE_FACTOR * others)) {
    return { change: 'spike', changeAt: from + peak * stepMs };
  }
  const step = stepIndex(timeline);
  return step === undefined ? { change: 'none', changeAt: undefined } : { change: 'step', changeAt: from + step * stepMs };
}

/** The bucket where the mean shifts the most (two-sided split), when the shift is material. */
function stepIndex(timeline: number[]): number | undefined {
  const n = timeline.length;
  let best: { k: number; score: number; shift: number; big: number } | undefined;
  for (let k = 1; k < n; k++) {
    const left = timeline.slice(0, k);
    const right = timeline.slice(k);
    const m1 = left.reduce((a, v) => a + v, 0) / left.length;
    const m2 = right.reduce((a, v) => a + v, 0) / right.length;
    const score = Math.abs(m2 - m1) * Math.sqrt((k * (n - k)) / n);
    if (!best || score > best.score) {
      best = { k, score, shift: Math.abs(m2 - m1), big: Math.max(m1, m2) };
    }
  }
  if (!best || best.big === 0 || best.shift < STEP_MIN_SHIFT * best.big || best.shift * Math.min(best.k, n - best.k) < STEP_MIN_EVENTS) {
    return undefined;
  }
  return best.k;
}

/**
 * Search pills that also fit the logs table: only resource / service / trace columns are shared
 * with the traces view; span columns (SpanName, Duration...) are dropped, not errored.
 */
export function sharedWithLogs(field: string, view: SourceConfig, roles?: LogRoles): boolean {
  const root = field.replace(/[`"]/g, '').split(/[[.]/)[0];
  const c = view.columns;
  return [c.serviceName, c.traceId, 'ResourceAttributes', roleOf(roles).spanId].includes(root);
}

/** APM-LOGS-11: an error log = error level (the admin threshold) or an `exception.type` attribute. */
export function errorSql(view: SourceConfig, roles?: LogRoles): string {
  return `(${quoteIdentifier(roleOf(roles).severityNumber)} >= ${LOG_ERROR_SEVERITY} OR ${LOG_EXCEPTION_TYPE} != '' OR ${levelSql(view, roles)} IN ('error', 'fatal'))`;
}

/** The body; an empty one falls back to the event name, then the instrumentation scope (APM-LOGS-14). */
export function bodySql(bodyColumn: string): string {
  const body = col(bodyColumn);
  return `if(${body} != '', ${body}, if(${LOG_EVENT_NAME} != '', ${LOG_EVENT_NAME}, ${LOG_SCOPE_NAME}))`;
}

function roleOf(roles?: LogRoles): LogRoles {
  return roles ?? DEFAULT_LOG_ROLES;
}

function where(scope: LogsScope): string[] {
  const c = scope.view.columns;
  const out = [`${col(c.timestamp)} >= $__fromTime AND ${col(c.timestamp)} <= $__toTime`];
  if (scope.service) {
    out.push(`${col(c.serviceName)} = ${quoteString(scope.service)}`);
  }
  return [...out, ...scope.conditions];
}

function traceWhere(view: SourceConfig, traceId: string): string[] {
  const ts = col(view.columns.timestamp);
  return [`${col(view.columns.traceId)} = ${quoteString(traceId)}`, `${ts} >= $__fromTime AND ${ts} <= $__toTime`];
}

function asLevel(v: unknown): LogLevel {
  const s = String(v ?? '');
  return (LOG_LEVELS as readonly string[]).includes(s) ? (s as LogLevel) : 'unknown';
}

function col(name: string): string {
  return quoteIdentifier(name);
}

/** A mapped column as text ('' when the view does not map it). */
function text(name: string): string {
  return name ? `toString(${quoteIdentifier(name)})` : "''";
}

function table(view: SourceConfig): string {
  return `${quoteIdentifier(view.database)}.${quoteIdentifier(view.logsTable)}`;
}

export interface ErrorLogGroup {
  service: string;
  type: string;
  message: string;
  count: number;
  lastSeen: number;
  sampleTraceId: string;
  sampleSpanId: string;
}

/**
 * APM-LOGS-11: error logs grouped by service and exception type (type-only key, the message of one
 * sample); logs of exception-less errors group by the body head. Feeds the Errors tab's log source.
 */
export function errorLogGroupsQuery(scope: LogsScope): ContractQuery<ErrorLogGroup[]> {
  const c = scope.view.columns;
  const roles = roleOf(scope.roles);
  const type = `if(${LOG_EXCEPTION_TYPE} != '', ${LOG_EXCEPTION_TYPE}, substring(${col(c.body)}, 1, 80))`;
  return {
    id: 'DC-LOGS-ERRORS',
    source: 'raw',
    sql: `SELECT ${text(c.serviceName)} AS service, ${type} AS type, any(${LOG_EXCEPTION_MESSAGE}) AS message, count() AS n,
    max(${col(c.timestamp)}) AS lastSeen, anyIf(${text(c.traceId)}, ${text(c.traceId)} != '') AS traceId, anyIf(${quoteIdentifier(roles.spanId)}, ${text(c.traceId)} != '') AS spanId
FROM ${table(scope.view)}
WHERE ${[...where(scope), errorSql(scope.view, scope.roles)].join(WHERE_JOIN)}
GROUP BY service, type
ORDER BY n DESC
LIMIT ${LOG_ERROR_GROUPS_LIMIT}`,
    map: (rows) =>
      rows.map((r) => ({
        service: String(r.service ?? ''),
        type: String(r.type ?? ''),
        message: String(r.message ?? ''),
        count: Number(r.n ?? 0),
        lastSeen: toMillis(r.lastSeen),
        sampleTraceId: String(r.traceId ?? ''),
        sampleSpanId: String(r.spanId ?? ''),
      })),
  };
}

/**
 * APM-LOGS-11 dedupe: an error log whose trace already has an exception span event of the same type
 * is the same failure (by TraceId, not SpanId: the log is often on the parent of the exception span);
 * keep only the logs without such a span error. `spanErrors` are `${traceId}/${type}` keys from the
 * traces side.
 */
export function dedupeLogErrors(groups: ErrorLogGroup[], spanErrors: Set<string>): { kept: ErrorLogGroup[]; both: ErrorLogGroup[] } {
  const kept: ErrorLogGroup[] = [];
  const both: ErrorLogGroup[] = [];
  for (const g of groups) {
    (spanErrors.has(spanErrorKey(g.sampleTraceId, g.type)) ? both : kept).push(g);
  }
  return { kept, both };
}

export function spanErrorKey(traceId: string, type: string): string {
  return `${traceId}/${type}`;
}

export interface CorrelationRow {
  service: string;
  logs: number;
  withTrace: number;
  traceFound: number;
  spanFound: number;
}

/** Spans are looked up this far beyond the range: spans batch later than the logs written in them. */
const CORRELATION_PAD_MINUTES = 5;
/** Services listed in the admin panel. */
export const CORRELATION_SERVICES_LIMIT = 50;
/** Rows under this share of correlated logs are flagged (APM-LOGS-10). */
export const CORRELATION_WARN_SHARE = 0.5;

/**
 * APM-LOGS-10 admin correlation health: per service, how many logs carry a trace id, whose trace
 * exists in the traces view, and whose exact span exists. Run on demand over the page range.
 */
export function logCorrelationQuery(logs: SourceConfig, traces: SourceConfig, roles?: LogRoles): ContractQuery<CorrelationRow[]> {
  const lc = logs.columns;
  const tc = traces.columns;
  const spanId = quoteIdentifier(roleOf(roles).spanId);
  const traceId = col(lc.traceId);
  // The traces table keeps the exporter's own `SpanId` column.
  const spans = `SELECT ${col(tc.traceId)}, ${quoteIdentifier(LOG_SPAN_ID)} FROM ${table(traces)}
      WHERE ${col(tc.timestamp)} >= $__fromTime - INTERVAL ${CORRELATION_PAD_MINUTES} MINUTE AND ${col(tc.timestamp)} <= $__toTime + INTERVAL ${CORRELATION_PAD_MINUTES} MINUTE`;
  return {
    id: 'DC-LOGS-CORRELATION',
    source: 'raw',
    sql: `SELECT ${text(lc.serviceName)} AS service, count() AS n, countIf(${traceId} != '') AS withTrace,
    countIf(${traceId} != '' AND ${traceId} IN (SELECT ${col(tc.traceId)} FROM (${spans}))) AS traceFound,
    countIf(${traceId} != '' AND (${traceId}, ${spanId}) IN (${spans})) AS spanFound
FROM ${table(logs)}
WHERE ${col(lc.timestamp)} >= $__fromTime AND ${col(lc.timestamp)} <= $__toTime
GROUP BY service
ORDER BY n DESC
LIMIT ${CORRELATION_SERVICES_LIMIT}`,
    map: (rows) =>
      rows.map((r) => ({
        service: String(r.service ?? ''),
        logs: Number(r.n ?? 0),
        withTrace: Number(r.withTrace ?? 0),
        traceFound: Number(r.traceFound ?? 0),
        spanFound: Number(r.spanFound ?? 0),
      })),
  };
}

/** True when under half the service's logs reach a span (shown amber: "Logs not correlated to traces"). */
export function poorlyCorrelated(row: CorrelationRow): boolean {
  return row.logs > 0 && row.spanFound / row.logs < CORRELATION_WARN_SHARE;
}
