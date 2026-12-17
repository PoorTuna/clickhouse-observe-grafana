/**
 * Transaction detail (feature 8): DC-TXN-01 latency distribution + 95th marker, DC-TXN-02 trace
 * samples, DC-TXN-03 sample metadata and the sample's trace logs, re-based in
 * docs/spec/apm/rebase/transactions-correlations.md. The charts of the page are the service
 * overview contracts with `transactionName` set (contracts/serviceOverview.ts).
 *
 * All of these need individual spans (drag-selection, samples, attributes), so they read raw
 * `otel_traces`; spanmetrics cannot answer them (rebase "SM and SG cannot serve any correlation DC").
 */
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import { RAW_FAILED, RAW_TRANSACTION, RAW_TRANSACTION_TYPE } from '../sql/raw';
import { ContractQuery } from './useContract';

export interface GroupInput {
  database: string;
  tracesTable: string;
  service: string;
  transactionType: string;
  transactionName: string;
  /** Conditions from the search bar, pills and environment select. */
  conditions: string[];
}

/** One bar of the latency distribution; bounds in milliseconds, `to` exclusive (Infinity = last bin). */
export interface DistributionBin {
  fromMs: number;
  toMs: number;
  count: number;
  failed: number;
}

export interface LatencyDistribution {
  total: number;
  bins: DistributionBin[];
  /** 95th percentile of the whole group, milliseconds. */
  p95Ms: number;
}

export interface TraceSample {
  traceId: string;
  /** The transaction's span id. */
  spanId: string;
  timestamp: number;
  durationMs: number;
  failed: boolean;
}

export interface SampleDetail {
  name: string;
  timestamp: number;
  durationMs: number;
  /** Duration of the whole trace, to print "x% of trace". */
  traceDurationMs: number;
  /** Errors in the whole trace: exception events, plus error-status spans that have none. */
  traceErrors: number;
  failed: boolean;
  statusMessage: string;
  parentSpanId: string;
  resource: Record<string, string>;
  attributes: Record<string, string>;
}

/**
 * Errors of one span, as the waterfall counts them (contracts/trace.ts traceErrorsQuery): each
 * exception event, or one for an error-status span without any, never both.
 */
const TRACE_ERRORS_EXPR = `greatest(arrayCount(n -> n = 'exception', Events.Name), if(${RAW_FAILED}, 1, 0))`;

/** Kibana's TRACE_SAMPLES_SIZE. */
export const SAMPLE_LIMIT = 500;
/** Number of log-spaced histogram bounds (DC-TXN-01: 100 steps, 101 bins). */
export const DISTRIBUTION_STEPS = 100;
/** The trace of a sample is looked up this far around the sample's start. */
const TRACE_WINDOW_HOURS = 6;

/** DC-TXN-01: log-spaced latency histogram (all and failed series) and the group's p95, one scan. */
export function latencyDistributionQuery(input: GroupInput): ContractQuery<LatencyDistribution> {
  const steps = DISTRIBUTION_STEPS;
  return {
    id: 'DC-TXN-01',
    source: 'raw',
    sql: `WITH st AS (
  SELECT greatest(1, min(dur)) AS lo, greatest(1, max(dur) * 2) AS hi, quantileExact(0.95)(dur) AS p95
  FROM (SELECT intDiv(Duration, 1000) AS dur FROM ${table(input)} WHERE ${groupScope(input).join('\n    AND ')})
),
(SELECT lo FROM st) AS lo, (SELECT hi FROM st) AS hi,
arrayMap(i -> toUInt64(round(lo * pow(hi / lo, (i - 1) / ${steps - 1}))), range(0, ${steps})) AS bounds
SELECT arrayCount(b -> b <= dur, bounds) AS idx, count() AS c, countIf(failed) AS f,
  any(bounds) AS bnds, any((SELECT p95 FROM st)) AS p95
FROM (SELECT intDiv(Duration, 1000) AS dur, ${RAW_FAILED} AS failed FROM ${table(input)} WHERE ${groupScope(input).join('\n    AND ')})
GROUP BY idx ORDER BY idx`,
    map: (rows) => {
      if (rows.length === 0) {
        return { total: 0, bins: [], p95Ms: 0 };
      }
      const bounds = (Array.isArray(rows[0].bnds) ? rows[0].bnds : []).map(Number);
      const byIdx = new Map(rows.map((r) => [Number(r.idx), r]));
      // Key idx 0 = [0, bounds[0]), idx k = [bounds[k-1], bounds[k]) in microseconds.
      const bins: DistributionBin[] = [];
      for (let idx = 0; idx <= bounds.length; idx++) {
        const r = byIdx.get(idx);
        bins.push({
          fromMs: idx === 0 ? 0 : bounds[idx - 1] / 1000,
          toMs: idx < bounds.length ? bounds[idx] / 1000 : Infinity,
          count: Number(r?.c ?? 0),
          failed: Number(r?.f ?? 0),
        });
      }
      return { total: bins.reduce((a, b) => a + b.count, 0), bins, p95Ms: Number(rows[0].p95 ?? 0) / 1000 };
    },
  };
}

/** DC-TXN-02: newest-first transaction samples of the group, optionally inside a duration range (microseconds). */
export function traceSamplesQuery(input: GroupInput & { fromUs?: number; toUs?: number }): ContractQuery<TraceSample[]> {
  const range =
    input.fromUs !== undefined && input.toUs !== undefined
      ? [`intDiv(Duration, 1000) BETWEEN ${Math.floor(input.fromUs)} AND ${Math.ceil(input.toUs)}`]
      : [];
  return {
    id: 'DC-TXN-02',
    source: 'raw',
    sql: `SELECT TraceId AS traceId, SpanId AS spanId, toUnixTimestamp64Milli(Timestamp) AS ts, Duration / 1e6 AS durMs,
  ${RAW_FAILED} AS failed
FROM ${table(input)}
WHERE ${[...groupScope(input), ...range].join('\n  AND ')}
ORDER BY Timestamp DESC
LIMIT ${SAMPLE_LIMIT}`,
    map: (rows) =>
      rows.map((r) => ({
        traceId: String(r.traceId ?? ''),
        spanId: String(r.spanId ?? ''),
        timestamp: Number(r.ts ?? 0),
        durationMs: Number(r.durMs ?? 0),
        failed: Boolean(Number(r.failed ?? 0)),
      })),
  };
}

/** DC-TXN-03: the sample's span (resource + span attributes) and the duration of its trace. */
export function sampleDetailQuery(
  input: Pick<GroupInput, 'database' | 'tracesTable'> & { traceId: string; spanId: string; timestamp: number }
): ContractQuery<SampleDetail | null> {
  const around = `fromUnixTimestamp64Milli(${Math.round(input.timestamp)})`;
  const window = `Timestamp >= ${around} - INTERVAL ${TRACE_WINDOW_HOURS} HOUR AND Timestamp <= ${around} + INTERVAL ${TRACE_WINDOW_HOURS} HOUR`;
  return {
    id: 'DC-TXN-03',
    source: 'raw',
    sql: `SELECT SpanName AS name, toUnixTimestamp64Milli(Timestamp) AS ts, Duration / 1e6 AS durMs, ${RAW_FAILED} AS failed,
  StatusMessage AS statusMessage, ParentSpanId AS parentSpanId,
  toJSONString(ResourceAttributes) AS resource, toJSONString(SpanAttributes) AS attributes,
  (SELECT (max(toUnixTimestamp64Nano(Timestamp) + Duration) - min(toUnixTimestamp64Nano(Timestamp))) / 1e6
   FROM ${table(input)} WHERE TraceId = ${quoteString(input.traceId)} AND ${window}) AS traceMs,
  (SELECT sum(${TRACE_ERRORS_EXPR})
   FROM ${table(input)} WHERE TraceId = ${quoteString(input.traceId)} AND ${window}) AS traceErrors
FROM ${table(input)}
WHERE TraceId = ${quoteString(input.traceId)} AND SpanId = ${quoteString(input.spanId)} AND ${window}
LIMIT 1`,
    map: (rows) => {
      const r = rows[0];
      if (!r) {
        return null;
      }
      return {
        name: String(r.name ?? ''),
        timestamp: Number(r.ts ?? 0),
        durationMs: Number(r.durMs ?? 0),
        traceDurationMs: Number(r.traceMs ?? 0),
        traceErrors: Number(r.traceErrors ?? 0),
        failed: Boolean(Number(r.failed ?? 0)),
        statusMessage: String(r.statusMessage ?? ''),
        parentSpanId: String(r.parentSpanId ?? ''),
        resource: parseStringMap(r.resource),
        attributes: parseStringMap(r.attributes),
      };
    },
  };
}

/** Groups a flat attribute map by its first dotted segment (Kibana's Metadata sections). */
export function groupMetadata(entries: Array<[string, string]>): Array<{ section: string; rows: Array<[string, string]> }> {
  const sections = new Map<string, Array<[string, string]>>();
  for (const [key, value] of entries) {
    const dot = key.indexOf('.');
    const section = dot > 0 ? key.slice(0, dot) : 'other';
    sections.set(section, [...(sections.get(section) ?? []), [key, value]]);
  }
  return [...sections.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([section, rows]) => ({ section, rows: rows.sort(([a], [b]) => a.localeCompare(b)) }));
}

/** Index of the bin holding a duration; the last bin is open ended. */
export function binIndexOf(bins: DistributionBin[], ms: number): number {
  const i = bins.findIndex((b) => ms >= b.fromMs && ms < b.toMs);
  return i < 0 ? bins.length - 1 : i;
}

export function groupScope(input: GroupInput): string[] {
  return [
    `ServiceName = ${quoteString(input.service)}`,
    'Timestamp >= $__fromTime AND Timestamp <= $__toTime',
    RAW_TRANSACTION,
    `${RAW_TRANSACTION_TYPE} = ${quoteString(input.transactionType)}`,
    `SpanName = ${quoteString(input.transactionName)}`,
    ...input.conditions,
  ];
}

export function table(input: Pick<GroupInput, 'database' | 'tracesTable'>): string {
  return `${quoteIdentifier(input.database)}.${quoteIdentifier(input.tracesTable)}`;
}

/** A JSON object of strings (toJSONString of a Map); anything else reads as empty. */
function parseStringMap(v: unknown): Record<string, string> {
  try {
    const parsed: unknown = typeof v === 'string' ? JSON.parse(v) : v;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return Object.fromEntries(Object.entries(parsed).map(([k, val]) => [k, String(val)]));
    }
  } catch {
    // fall through
  }
  return {};
}
