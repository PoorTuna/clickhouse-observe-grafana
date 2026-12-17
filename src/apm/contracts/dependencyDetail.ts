/**
 * Dependency detail contracts (DC-DEP-06, 08..11, docs/spec/apm/rebase/dependencies-map.md): the
 * metadata of one destination, its upstream services, its operations (span names), the samples of
 * one operation and their latency distribution. The three charts (DC-DEP-07) are
 * `dependencySeriesQuery` scoped to the destination (contracts/dependencies.ts).
 *
 * All raw exit spans: the spanmetrics and the service graph carry no destination per operation.
 */
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import { RAW_KIND } from '../constants';
import { MAX_OPERATIONS, MAX_SAMPLES, destinationIn, exitSpansSql } from '../sql/dependency';
import { dependencyStats, DependencyRow, withImpact } from './dependencies';
import { toMillis } from './rows';
import { ContractQuery, Row } from './useContract';

export interface DependencyScope {
  database: string;
  tracesTable: string;
  conditions: string[];
  /** The raw destination (`postgresql`, `kafka/orders`, `api.stripe.com:443`). */
  name: string;
}

export interface DependencyMetadata {
  type: string;
  subtype: string;
}

/** An upstream service or an operation: a dependency row keyed by something else than the destination. */
export interface DetailRow extends DependencyRow {
  /** Upstream services: `telemetry.sdk.language` of the caller. */
  language: string;
}

export interface SampleSpan {
  spanId: string;
  traceId: string;
  time: number;
  service: string;
  spanName: string;
  durationMs: number;
  failed: boolean;
}

export interface TraceRoot {
  traceId: string;
  rootSpanId: string;
  rootName: string;
  rootService: string;
}

export interface DistributionBucket {
  /** Lower edge of the bucket, ms. */
  fromMs: number;
  toMs: number;
  all: number;
  failed: number;
}

export interface Distribution {
  buckets: DistributionBucket[];
  total: number;
  failedTotal: number;
  p95Ms: number | null;
}

/** Log-scale steps of the latency distribution: this many buckets per decade (Kibana: 100 over the range). */
export const DISTRIBUTION_STEPS_PER_DECADE = 20;

/** DC-DEP-06: the newest span's type / subtype. */
export function dependencyMetadataQuery(input: DependencyScope): ContractQuery<DependencyMetadata | undefined> {
  const exit = exitSpansSql({ ...input, extra: [destination(input.name)], columns: ['Timestamp AS ts'] });
  return {
    id: 'DC-DEP-06',
    source: 'raw',
    sql: `SELECT dtype, dsub FROM (${exit}) ORDER BY ts DESC LIMIT 1`,
    map: (rows) => (rows[0] ? { type: String(rows[0].dtype ?? ''), subtype: String(rows[0].dsub ?? '') } : undefined),
  };
}

/** DC-DEP-08: the services that call the destination. */
export function upstreamServicesQuery(input: DependencyScope & { rangeSeconds: number }): ContractQuery<DetailRow[]> {
  const exit = exitSpansSql({
    ...input,
    extra: [destination(input.name)],
    columns: [NO_LANGUAGE],
  });
  return {
    id: 'DC-DEP-08',
    source: 'raw',
    sql: `${SELECT_GROUPS('service')}
FROM (${exit})
GROUP BY service
ORDER BY sumUs DESC
LIMIT ${MAX_OPERATIONS}`,
    map: (rows) => withImpact(rows.map((r) => toDetailRow(r, input.rangeSeconds, true))),
  };
}

/** DC-DEP-09: the destination's operations (span names), impact over all of them. */
export function operationsQuery(input: DependencyScope & { rangeSeconds: number }): ContractQuery<DetailRow[]> {
  const exit = exitSpansSql({
    ...input,
    extra: [destination(input.name)],
    columns: ['SpanName AS spanName', NO_LANGUAGE],
  });
  return {
    id: 'DC-DEP-09',
    source: 'raw',
    sql: `${SELECT_GROUPS('spanName')}
FROM (${exit})
GROUP BY spanName
ORDER BY sumUs DESC
LIMIT ${MAX_OPERATIONS}`,
    map: (rows) => withImpact(rows.map((r) => toDetailRow(r, input.rangeSeconds, false))),
  };
}

/** DC-DEP-10: the newest spans of one operation, optionally within a latency range (ms). */
export function operationSamplesQuery(
  input: DependencyScope & { spanName: string; latencyFromMs?: number; latencyToMs?: number }
): ContractQuery<SampleSpan[]> {
  const exit = exitSpansSql({
    ...input,
    extra: [destination(input.name), `SpanName = ${quoteString(input.spanName)}`, ...latencyRange(input)],
    columns: ['Timestamp AS ts', 'TraceId AS traceId', 'SpanName AS spanName'],
  });
  return {
    id: 'DC-DEP-10',
    source: 'raw',
    sql: `SELECT spanId, traceId, ts, service, spanName, us, failed FROM (${exit}) ORDER BY ts DESC LIMIT ${MAX_SAMPLES}`,
    map: (rows) =>
      rows.map((r) => ({
        spanId: String(r.spanId ?? ''),
        traceId: String(r.traceId ?? ''),
        time: toMillis(r.ts),
        service: String(r.service ?? ''),
        spanName: String(r.spanName ?? ''),
        durationMs: Number(r.us ?? 0) / 1000,
        failed: Number(r.failed ?? 0) === 1,
      })),
  };
}

/** The root span (entry transaction) of each sampled trace, for the sample summary line. */
export function traceRootsQuery(input: { database: string; tracesTable: string; traceIds: string[] }): ContractQuery<Map<string, TraceRoot>> {
  const table = `${quoteIdentifier(input.database)}.${quoteIdentifier(input.tracesTable)}`;
  const ids = input.traceIds.map(quoteString).join(', ') || "''";
  return {
    id: 'DC-DEP-10-ROOT',
    source: 'raw',
    sql: `SELECT TraceId AS traceId, argMin(SpanId, Timestamp) AS rootSpanId, argMin(SpanName, Timestamp) AS rootName,
    argMin(ServiceName, Timestamp) AS rootService
FROM ${table}
WHERE TraceId IN (${ids}) AND Timestamp >= $__fromTime - INTERVAL 1 HOUR AND Timestamp <= $__toTime + INTERVAL 1 HOUR
  AND (ParentSpanId = '' OR SpanKind IN (${quoteString(RAW_KIND.server)}, ${quoteString(RAW_KIND.consumer)}))
GROUP BY TraceId`,
    map: (rows) =>
      new Map(
        rows.map((r) => [
          String(r.traceId),
          {
            traceId: String(r.traceId),
            rootSpanId: String(r.rootSpanId ?? ''),
            rootName: String(r.rootName ?? ''),
            rootService: String(r.rootService ?? ''),
          },
        ])
      ),
  };
}

/**
 * DC-DEP-11: all and failed spans on a log latency scale, plus the 95th percentile. Buckets are
 * fixed steps of the log10 duration (not Kibana's 100 steps between the min and max): one scan, no
 * min / max pass, and every bucket edge is the same for the same operation whatever the range.
 */
export function latencyDistributionQuery(input: DependencyScope & { spanName: string }): ContractQuery<Distribution> {
  const exit = exitSpansSql({
    ...input,
    extra: [destination(input.name), `SpanName = ${quoteString(input.spanName)}`, 'Duration > 0'],
    columns: ['SpanName AS spanName'],
  });
  const step = DISTRIBUTION_STEPS_PER_DECADE;
  return {
    id: 'DC-DEP-11',
    source: 'raw',
    sql: `SELECT toInt32(floor(log10(greatest(us, 1)) * ${step})) AS step, toInt64(count()) AS n, toInt64(sum(failed)) AS failedN
FROM (${exit})
GROUP BY step
ORDER BY step`,
    map: (rows) => toDistribution(rows, step),
  };
}

/** Shapes the step rows into buckets (ms edges) and estimates the 95th percentile from their counts. */
export function toDistribution(rows: Row[], stepsPerDecade: number): Distribution {
  const edge = (i: number) => 10 ** (i / stepsPerDecade) / 1000;
  const byStep = new Map(rows.map((r) => [Number(r.step), r]));
  const steps = [...byStep.keys()];
  const buckets: DistributionBucket[] = [];
  // Contiguous from the first to the last step: empty steps are drawn as empty bars.
  for (let s = steps.length > 0 ? Math.min(...steps) : 0; steps.length > 0 && s <= Math.max(...steps); s++) {
    const r = byStep.get(s);
    buckets.push({ fromMs: edge(s), toMs: edge(s + 1), all: Number(r?.n ?? 0), failed: Number(r?.failedN ?? 0) });
  }
  const total = buckets.reduce((a, b) => a + b.all, 0);
  return {
    buckets,
    total,
    failedTotal: buckets.reduce((a, b) => a + b.failed, 0),
    p95Ms: percentileOf(buckets, total, 0.95),
  };
}

function percentileOf(buckets: DistributionBucket[], total: number, q: number): number | null {
  if (total === 0) {
    return null;
  }
  let seen = 0;
  for (const b of buckets) {
    if (seen + b.all >= q * total && b.all > 0) {
      return b.fromMs + ((q * total - seen) / b.all) * (b.toMs - b.fromMs);
    }
    seen += b.all;
  }
  return buckets[buckets.length - 1].toMs;
}

/** The detail tables show no language: reading `ResourceAttributes` per exit span cost seconds on 24 h. */
const NO_LANGUAGE = "'' AS lang";

const SELECT_GROUPS = (key: string) => `SELECT ${key} AS name, toInt64(count()) AS calls, toInt64(sum(failed)) AS failures,
    sum(us) AS sumUs, any(lang) AS lang`;

function toDetailRow(r: Row, rangeSeconds: number, isService: boolean): DetailRow {
  const calls = Number(r.calls ?? 0);
  const failures = Number(r.failures ?? 0);
  const sumUs = Number(r.sumUs ?? 0);
  return {
    name: String(r.name ?? ''),
    destinations: [],
    isService,
    type: '',
    subtype: '',
    calls,
    failures,
    totalMs: sumUs / 1000,
    ...dependencyStats(calls, failures, sumUs, rangeSeconds / 60),
    impact: 0,
    language: String(r.lang ?? ''),
  };
}

function destination(name: string): string {
  return destinationIn([name]);
}

/** `us` between the two ms bounds, when set. */
function latencyRange(input: { latencyFromMs?: number; latencyToMs?: number }): string[] {
  const out: string[] = [];
  if (input.latencyFromMs !== undefined && Number.isFinite(input.latencyFromMs)) {
    out.push(`Duration >= ${Math.floor(input.latencyFromMs * 1e6)}`);
  }
  if (input.latencyToMs !== undefined && Number.isFinite(input.latencyToMs)) {
    out.push(`Duration <= ${Math.ceil(input.latencyToMs * 1e6)}`);
  }
  return out;
}
