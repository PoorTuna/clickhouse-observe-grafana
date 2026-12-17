/**
 * DC-SHARED-02 (re-based, docs/spec/apm/rebase/global-inventory.md): which table answers a request.
 *
 * - `sm`  spanmetrics: cheap, ~60 s behind, only service / span name / kind / status attributes plus
 *         the span's full resource (`ResourceAttributes`), so resource filters work there too.
 * - `sg`  service graph: edges only, no resource attributes.
 * - `raw` otel_traces: everything else.
 *
 * Panels ask for the cheapest source they accept; this module downgrades to `raw` whenever the
 * request carries something the aggregate cannot answer exactly.
 */
import { SM_FLUSH_SECONDS } from '../constants';

export type SpanSource = 'sm' | 'sg' | 'raw';

export interface SourceRequest {
  /** Sources the panel can be drawn from, cheapest first (e.g. `['sm', 'raw']`). */
  accepts: SpanSource[];
  /** The compiled WHERE conditions from the search bar and filter pills. */
  conditions: string[];
  /** Chart bucket in seconds; undefined for panels with no time axis. */
  bucketSeconds?: number;
}

/**
 * Columns of `otel_traces` that the aggregates do not carry. A condition that mentions one of them
 * can only be answered from raw spans. `ServiceName` and `ResourceAttributes` exist with the same
 * meaning on the metrics tables, so they are not listed.
 */
export const RAW_ONLY_COLUMNS = [
  'Timestamp',
  'TraceId',
  'SpanId',
  'ParentSpanId',
  'TraceState',
  'SpanName',
  'SpanKind',
  'ScopeName',
  'ScopeVersion',
  'SpanAttributes',
  'Duration',
  'StatusCode',
  'StatusMessage',
  'Events',
  'Links',
] as const;

/** Columns both the raw table and the spanmetrics tables have. */
export const SHARED_COLUMNS = ['ServiceName', 'ResourceAttributes'] as const;

/** Picks the first accepted source that can answer the request exactly. */
export function chooseSource(req: SourceRequest): SpanSource {
  for (const source of req.accepts) {
    if (canAnswer(source, req)) {
      return source;
    }
  }
  return 'raw';
}

/** True when the conditions only read columns the aggregate tables have too. */
export function conditionsFitAggregates(conditions: string[]): boolean {
  return conditions.every((c) => referencedRawOnlyColumns(c).length === 0);
}

/** The raw-only columns a SQL condition mentions (string literals are ignored). */
export function referencedRawOnlyColumns(condition: string): string[] {
  const code = stripStringLiterals(condition);
  return RAW_ONLY_COLUMNS.filter((col) => new RegExp(`(^|[^\\w.'"\`])\`?${col}\`?(?![\\w])`).test(code));
}

function canAnswer(source: SpanSource, req: SourceRequest): boolean {
  if (source === 'raw') {
    return true;
  }
  // A bucket finer than one flush would show the flush cadence, not the traffic.
  if (req.bucketSeconds !== undefined && req.bucketSeconds < SM_FLUSH_SECONDS) {
    return false;
  }
  if (source === 'sg') {
    // The service graph has no resource attributes: any filter at all needs raw spans.
    return req.conditions.length === 0;
  }
  return conditionsFitAggregates(req.conditions);
}

/** Replaces '...' string literals (with \' and '' escapes) by '', so values never look like columns. */
function stripStringLiterals(sql: string): string {
  return sql.replace(/'(?:[^'\\]|\\.|'')*'/g, "''");
}
