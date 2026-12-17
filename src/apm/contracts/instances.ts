/**
 * Service instances (feature 14): DC-OVR-06 (per-instance latency, throughput, failed rate, CPU and
 * memory), DC-OVR-07 (their sparklines) and DC-OVR-08 (one instance's details), re-based in
 * docs/spec/apm/rebase/service-overview.md.
 *
 * An instance (Kibana's "node") is the first non-empty of the resource attributes `service.instance.id`,
 * `host.name`, `container.id`. The transaction part reads spanmetrics when the page's source rules allow
 * it (same as the overview charts), raw spans otherwise. CPU and memory come from the runtime metrics
 * (gauge / sum tables) and exist only for services that export them (JVM ones and the load generator on
 * the lab); the rest show no value.
 */
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import {
  CPU_METRICS,
  MEMORY_METRICS,
  METRICS_GAUGE_TABLE,
  METRICS_SUM_TABLE,
  NODE_MISSING,
  RES_ATTR,
} from '../constants';
import { RAW_DURATION_MS, RAW_FAILED } from '../sql/raw';
import { SpanSource } from '../sql/source';
import { histogramQuantile, SM_AGGREGATES, smBucket, smDeltaSql, smInRange } from '../sql/spanmetrics';
import { overviewSource, OverviewInput, rawScope, smScope, table, TimePoint } from './serviceOverview';
import { numbers, toMillis } from './rows';
import { ContractQuery, Row } from './useContract';

type InstanceInput = Omit<OverviewInput, 'transactionName'>;

export interface InstanceRow {
  /** The instance id (or NODE_MISSING). */
  node: string;
  /** Which resource attribute holds it ('' when none): what a filter on this instance must use. */
  attribute: string;
  calls: number;
  avgMs: number | null;
  p95Ms: number | null;
  p99Ms: number | null;
  tpm: number;
  failureRate: number | null;
  /** CPU utilisation 0..1 and memory usage 0..1; null when the service exports no such metric. */
  cpu: number | null;
  memory: number | null;
}

export interface RuntimePoint {
  time: number;
  cpu: number | null;
  memory: number | null;
}

export interface InstanceDetails {
  node: string;
  version: string;
  runtimeName: string;
  runtimeVersion: string;
  containerId: string;
  hostName: string;
  pod: string;
  namespace: string;
  cloudProvider: string;
  agent: string;
}

/** The instance of a row, from its resource attributes. */
export const NODE_EXPR = `coalesce(${RES_ATTR.instance.map((k) => `nullIf(ResourceAttributes[${quoteString(k)}], '')`).join(', ')}, ${quoteString(NODE_MISSING)})`;

/** The resource attribute that carries the instance ('' when none does). */
export const NODE_ATTRIBUTE_EXPR = `multiIf(${RES_ATTR.instance
  .map((k) => `ResourceAttributes[${quoteString(k)}] != '', ${quoteString(k)}`)
  .join(', ')}, '')`;

/** DC-OVR-06: transaction numbers per instance over the whole range. */
export function instancesQuery(input: InstanceInput & { rangeSeconds: number }): ContractQuery<InstanceRow[]> {
  const source = overviewSource({ ...input, bucketSeconds: undefined });
  const minutes = input.rangeSeconds / 60;
  const sql =
    source === 'sm'
      ? `SELECT ${NODE_EXPR} AS node, any(${NODE_ATTRIBUTE_EXPR}) AS attribute, ${SM_AGGREGATES}
FROM (${smDeltaSql({ database: input.database, conditions: smScope(input), transactionsOnly: true })})
WHERE ${smInRange()}
GROUP BY node
HAVING calls > 0`
      : `SELECT ${NODE_EXPR} AS node, any(${NODE_ATTRIBUTE_EXPR}) AS attribute, count() AS calls, countIf(${RAW_FAILED}) AS failures,
    sum(${RAW_DURATION_MS}) AS sumMs, quantileTDigest(0.95)(${RAW_DURATION_MS}) AS p95Ms, quantileTDigest(0.99)(${RAW_DURATION_MS}) AS p99Ms
FROM ${table(input)}
WHERE ${rawScope(input).join('\n  AND ')}
GROUP BY node`;
  return {
    id: 'DC-OVR-06',
    source,
    sql: `${sql}\nORDER BY calls DESC\nLIMIT ${INSTANCE_LIMIT}`,
    map: (rows) => rows.map((r) => toInstance(r, source, minutes)),
  };
}

/** DC-OVR-06 (CPU, memory): the runtime metrics averaged over the range, per instance. */
export function instanceRuntimeQuery(
  input: Pick<OverviewInput, 'database' | 'service'>
): ContractQuery<Map<string, { cpu: number | null; memory: number | null }>> {
  const sql = runtimeSql(input, undefined, undefined);
  return {
    id: 'DC-OVR-06',
    source: 'raw',
    sql,
    map: (rows) => {
      const out = new Map<string, { cpu: number | null; memory: number | null }>();
      for (const [node, points] of groupRuntime(rows)) {
        out.set(node, { cpu: points[0]?.cpu ?? null, memory: points[0]?.memory ?? null });
      }
      return out;
    },
  };
}

/** DC-OVR-07: per instance series (latency, throughput, failed rate) for the table's sparklines. */
export function instanceSparklinesQuery(input: InstanceInput & { nodes: string[] }): ContractQuery<Map<string, TimePoint[]>> {
  const source = overviewSource(input);
  const minutes = input.bucketSeconds / 60;
  const nodeFilter = `${NODE_EXPR} IN (${nodeList(input.nodes)})`;
  const sql =
    source === 'sm'
      ? `SELECT ${NODE_EXPR} AS node, ${smBucket(input.bucketSeconds)} AS bucket, ${SM_AGGREGATES}
FROM (${smDeltaSql({ database: input.database, conditions: [...smScope(input), nodeFilter], transactionsOnly: true })})
WHERE ${smInRange()}
GROUP BY node, bucket ORDER BY bucket`
      : `SELECT ${NODE_EXPR} AS node, toStartOfInterval(Timestamp, INTERVAL ${Math.round(input.bucketSeconds)} SECOND) AS bucket,
    count() AS calls, countIf(${RAW_FAILED}) AS failures, sum(${RAW_DURATION_MS}) AS sumMs
FROM ${table(input)}
WHERE ${[...rawScope(input), nodeFilter].join('\n  AND ')}
GROUP BY node, bucket ORDER BY bucket`;
  return {
    id: 'DC-OVR-07',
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
        const node = String(r.node ?? '');
        out.set(node, [...(out.get(node) ?? []), point]);
      }
      return out;
    },
  };
}

/** DC-OVR-07 (CPU, memory): the runtime metrics per instance and bucket. */
export function instanceRuntimeSparklinesQuery(
  input: Pick<OverviewInput, 'database' | 'service' | 'bucketSeconds'> & { nodes: string[] }
): ContractQuery<Map<string, RuntimePoint[]>> {
  return {
    id: 'DC-OVR-07',
    source: 'raw',
    sql: runtimeSql(input, input.bucketSeconds, input.nodes),
    map: (rows) => groupRuntime(rows),
  };
}

/** DC-OVR-08: the resource attributes of an instance's latest span in the range. */
export function instanceDetailsQuery(input: Pick<OverviewInput, 'database' | 'tracesTable' | 'service'> & { node: string }): ContractQuery<InstanceDetails> {
  const attr = (key: string) => `ResourceAttributes[${quoteString(key)}]`;
  return {
    id: 'DC-OVR-08',
    source: 'raw',
    sql: `SELECT ${NODE_EXPR} AS node, ${attr('service.version')} AS version,
  ${attr('process.runtime.name')} AS runtimeName, ${attr('process.runtime.version')} AS runtimeVersion,
  ${attr('container.id')} AS containerId, ${attr('host.name')} AS hostName, ${attr('k8s.pod.name')} AS pod,
  ${attr('k8s.namespace.name')} AS namespace, ${attr('cloud.provider')} AS cloudProvider,
  ${attr('telemetry.sdk.language')} AS sdkLanguage
FROM ${table(input)}
WHERE ServiceName = ${quoteString(input.service)} AND Timestamp >= $__fromTime AND Timestamp <= $__toTime
  AND ${NODE_EXPR} = ${quoteString(input.node)}
ORDER BY Timestamp DESC
LIMIT 1`,
    map: (rows) => {
      const r = rows[0] ?? {};
      const text = (k: string) => String(r[k] ?? '');
      return {
        node: input.node,
        version: text('version'),
        runtimeName: text('runtimeName'),
        runtimeVersion: text('runtimeVersion'),
        containerId: text('containerId'),
        hostName: text('hostName'),
        pod: text('pod'),
        namespace: text('namespace'),
        cloudProvider: text('cloudProvider'),
        agent: text('sdkLanguage') ? `opentelemetry/${text('sdkLanguage')}` : '',
      };
    },
  };
}

const INSTANCE_LIMIT = 100;

function toInstance(r: Row, source: SpanSource, minutes: number): InstanceRow {
  const calls = Number(r.calls ?? 0);
  const quantile = (q: number, rawKey: string) =>
    source === 'sm' ? histogramQuantile(numbers(r.buckets), numbers(r.bounds), q) : calls > 0 ? Number(r[rawKey]) : null;
  return {
    node: String(r.node ?? ''),
    attribute: String(r.attribute ?? ''),
    calls,
    avgMs: calls > 0 ? Number(r.sumMs) / calls : null,
    p95Ms: quantile(0.95, 'p95Ms'),
    p99Ms: quantile(0.99, 'p99Ms'),
    tpm: minutes > 0 ? calls / minutes : 0,
    failureRate: calls > 0 ? Number(r.failures ?? 0) / calls : null,
    cpu: null,
    memory: null,
  };
}

/** CPU (gauge) and memory (sum) rows: node, x (bucket start, 0 without buckets), kind, value. */
function runtimeSql(input: Pick<OverviewInput, 'database' | 'service'>, bucketSeconds: number | undefined, nodes: string[] | undefined): string {
  const db = quoteIdentifier(input.database);
  const x = (col: string) =>
    bucketSeconds === undefined ? '0' : `toUnixTimestamp(toStartOfInterval(${col}, INTERVAL ${Math.round(bucketSeconds)} SECOND)) * 1000`;
  const nodeFilter = nodes ? `AND ${NODE_EXPR} IN (${nodeList(nodes)})` : '';
  const idle = `MetricName = ${quoteString(CPU_METRICS.system)} AND Attributes['state'] = 'idle'`;
  const heap = `Attributes['jvm.memory.type'] = 'heap'`;
  const avgOf = (metric: string) => `avgIfOrNull(Value, MetricName = ${quoteString(metric)})`;
  return `SELECT ${NODE_EXPR} AS node, ${x('TimeUnix')} AS x, 'cpu' AS kind,
  coalesce(if(countIf(${idle}) > 0, 1 - avgIfOrNull(Value, ${idle}), NULL), ${[
    CPU_METRICS.jvmSystem,
    CPU_METRICS.jvmProcess,
    CPU_METRICS.jvmRecent,
    CPU_METRICS.process,
  ]
    .map(avgOf)
    .join(', ')}) AS value
FROM ${db}.${quoteIdentifier(METRICS_GAUGE_TABLE)}
WHERE ServiceName = ${quoteString(input.service)} AND TimeUnix >= $__fromTime AND TimeUnix <= $__toTime
  AND MetricName IN (${Object.values(CPU_METRICS).map(quoteString).join(', ')}) ${nodeFilter}
GROUP BY node, x
UNION ALL
SELECT ${NODE_EXPR} AS node, ${x('TimeUnix')} AS x, 'memory' AS kind,
  avgIfOrNull(Value, MetricName = ${quoteString(MEMORY_METRICS.used)} AND ${heap})
    / nullIf(avgIfOrNull(Value, MetricName = ${quoteString(MEMORY_METRICS.limit)} AND ${heap}), 0) AS value
FROM ${db}.${quoteIdentifier(METRICS_SUM_TABLE)}
WHERE ServiceName = ${quoteString(input.service)} AND TimeUnix >= $__fromTime AND TimeUnix <= $__toTime
  AND MetricName IN (${quoteString(MEMORY_METRICS.used)}, ${quoteString(MEMORY_METRICS.limit)}) ${nodeFilter}
GROUP BY node, x
ORDER BY x`;
}

function groupRuntime(rows: Row[]): Map<string, RuntimePoint[]> {
  const byNode = new Map<string, Map<number, RuntimePoint>>();
  for (const r of rows) {
    const node = String(r.node ?? '');
    const time = Number(r.x ?? 0);
    const points = byNode.get(node) ?? new Map<number, RuntimePoint>();
    const point = points.get(time) ?? { time, cpu: null, memory: null };
    const value = r.value === null || r.value === undefined || !Number.isFinite(Number(r.value)) ? null : Number(r.value);
    if (r.kind === 'cpu') {
      point.cpu = value;
    } else {
      point.memory = value;
    }
    points.set(time, point);
    byNode.set(node, points);
  }
  return new Map([...byNode].map(([node, points]) => [node, [...points.values()].sort((a, b) => a.time - b.time)]));
}

function nodeList(nodes: string[]): string {
  return nodes.map(quoteString).join(', ') || "''";
}
