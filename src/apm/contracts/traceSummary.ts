/**
 * Trace summary for the Discover log flyout (APM-LOGS-06): root service and name, duration, span and
 * error counts of the log's trace in one query. Keyed by TraceId through the exporter's trace id
 * lookup table (trace.ts `traceWindow`), so the span scan is bounded to the trace's own window and
 * uses the TraceId bloom filter of `otel_traces`.
 */
import { quoteString } from '../../sql/queryBuilder';
import { RAW_STATUS_ERROR } from '../constants';
import { isTraceId, TraceInput, traceWindow, tracesFrom } from './trace';
import { ContractQuery } from './useContract';

export interface TraceSummary {
  rootService: string;
  rootName: string;
  durationMs: number;
  spans: number;
  errors: number;
}

/** The root is the parentless span, earliest first; traces whose root is missing fall back to the earliest span. */
const ROOT_ORDER = `(ParentSpanId != '', Timestamp)`;

export function traceSummaryQuery(input: TraceInput): ContractQuery<TraceSummary | null> | null {
  if (!isTraceId(input.traceId)) {
    return null;
  }
  return {
    id: 'DC-LOGS-TRACE-SUMMARY',
    source: 'raw',
    sql: `${traceWindow(input)}
SELECT argMin(ServiceName, ${ROOT_ORDER}) AS rootService, argMin(SpanName, ${ROOT_ORDER}) AS rootName,
  argMin(Duration, ${ROOT_ORDER}) / 1000000 AS durationMs, count() AS spans,
  countIf(StatusCode = ${quoteString(RAW_STATUS_ERROR)}) AS errors
${tracesFrom(input)}
SETTINGS max_execution_time = 10, max_memory_usage = 500000000`,
    map: (rows) => {
      const r = rows[0];
      if (!r || Number(r.spans ?? 0) === 0) {
        return null;
      }
      return {
        rootService: String(r.rootService ?? ''),
        rootName: String(r.rootName ?? ''),
        durationMs: Number(r.durationMs ?? 0),
        spans: Number(r.spans),
        errors: Number(r.errors ?? 0),
      };
    },
  };
}
