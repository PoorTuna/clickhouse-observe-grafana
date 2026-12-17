/**
 * Infrastructure tab contracts (APM-MET-19): instances of the service rolled up by the resource
 * attributes the SDKs send (container, host, pod) with the CPU and memory the app SDKs report.
 * No dependence on hostmetrics, docker_stats or k8sattributes.
 */
import { quoteIdentifier } from '../../sql/queryBuilder';
import { METRICS_GAUGE_TABLE, METRICS_SUM_TABLE } from '../constants';
import { INSTANCE_EXPR, MetricsScope, scopeConditions } from '../sql/metrics';
import { toMillis } from './rows';
import { ContractQuery, Row } from './useContract';

const TIME_RANGE = 'TimeUnix >= $__fromTime AND TimeUnix <= $__toTime';
/** CPU time counters, best first: JVM, .NET, then the process metric (Python, others). */
export const CPU_METRICS = ['jvm.cpu.time', 'dotnet.process.cpu.time', 'process.cpu.time'];
/** Memory sources, best first; they are different quantities, so the source is shown with the value. */
export const MEMORY_METRICS = ['process.memory.usage', 'dotnet.process.memory.working_set', 'jvm.memory.used', 'go.memory.used', 'v8js.memory.heap.used'];
export const MEMORY_LABEL: Record<string, string> = {
  'process.memory.usage': 'RSS',
  'dotnet.process.memory.working_set': 'Working set',
  'jvm.memory.used': 'JVM used',
  'go.memory.used': 'Go used',
  'v8js.memory.heap.used': 'V8 heap',
};

export interface InfraInstance {
  instance: string;
  host: string;
  container: string;
  pod: string;
  namespace: string;
  node: string;
  os: string;
  language: string;
  cpuCores: number | null;
  cpuSource: string;
  memoryBytes: number | null;
  memorySource: string;
  lastSeen: number;
}

const list = (xs: string[]) => xs.map((x) => `'${x}'`).join(', ');
const rank = (xs: string[]) => `multiIf(${xs.map((x, i) => `MetricName = '${x}', ${i + 1}`).join(', ')}, ${xs.length + 1})`;

/** APM-MET-19 probe I06: one row per instance. */
export function infraInstancesQuery(scope: MetricsScope): ContractQuery<InfraInstance[]> {
  const db = quoteIdentifier(scope.database);
  const where = [...scopeConditions({ ...scope, instances: [] }), TIME_RANGE].join(' AND ');
  const both = (cols: string) =>
    `SELECT ${cols} FROM ${db}.${quoteIdentifier(METRICS_GAUGE_TABLE)} WHERE ${where} UNION ALL SELECT ${cols} FROM ${db}.${quoteIdentifier(METRICS_SUM_TABLE)} WHERE ${where}`;
  const sum = `${db}.${quoteIdentifier(METRICS_SUM_TABLE)}`;
  return {
    id: 'DC-INFRA-01',
    source: 'raw',
    sql: `WITH res AS (
  SELECT ${INSTANCE_EXPR} AS inst, any(ResourceAttributes['host.name']) AS host, any(ResourceAttributes['container.id']) AS container_id,
         any(ResourceAttributes['k8s.pod.name']) AS pod, any(ResourceAttributes['k8s.namespace.name']) AS namespace, any(ResourceAttributes['k8s.node.name']) AS node,
         any(ResourceAttributes['os.type']) AS os_type, any(ResourceAttributes['telemetry.sdk.language']) AS lang, max(TimeUnix) AS last_seen
  FROM (${both('ResourceAttributes, TimeUnix')}) GROUP BY inst),
cpu AS (
  SELECT inst, argMin(cores, rnk) AS cpu_c, argMin(src, rnk) AS cpu_s FROM (
    SELECT ${INSTANCE_EXPR} AS inst, ${rank(CPU_METRICS)} AS rnk, MetricName AS src,
           sum(v1 - if(st >= $__fromTime, 0, v0)) / nullIf(max(dateDiff('second', if(st >= $__fromTime, st, t0), t1)), 0) AS cores
    FROM (SELECT ServiceName, ResourceAttributes, MetricName, any(StartTimeUnix) AS st, argMin(Value, TimeUnix) AS v0, argMax(Value, TimeUnix) AS v1,
                 min(TimeUnix) AS t0, max(TimeUnix) AS t1
          FROM ${sum}
          WHERE ${where} AND MetricName IN (${list(CPU_METRICS)})
          GROUP BY ServiceName, ResourceAttributes, MetricName, cityHash64(Attributes, StartTimeUnix))
    GROUP BY inst, rnk, src)
  GROUP BY inst),
mem AS (
  SELECT inst, argMin(bytes, rnk) AS mem_b, argMin(src, rnk) AS mem_s FROM (
    SELECT ${INSTANCE_EXPR} AS inst, ${rank(MEMORY_METRICS)} AS rnk, MetricName AS src, sum(v) AS bytes
    FROM (SELECT ServiceName, ResourceAttributes, MetricName, argMax(Value, TimeUnix) AS v
          FROM (${both('ServiceName, TimeUnix, ResourceAttributes, MetricName, Attributes, Value')})
          WHERE MetricName IN (${list(MEMORY_METRICS)})
          GROUP BY ServiceName, ResourceAttributes, MetricName, cityHash64(Attributes))
    GROUP BY inst, rnk, src)
  GROUP BY inst)
SELECT res.inst AS inst, host, substring(container_id, 1, 12) AS container, pod, namespace, node, os_type, lang,
       if(cpu.inst = '', NULL, cpu_c) AS cpu_cores, cpu_s AS cpu_src, if(mem.inst = '', NULL, mem_b) AS memory_bytes, mem_s AS mem_src, last_seen
FROM res LEFT JOIN cpu ON res.inst = cpu.inst LEFT JOIN mem ON res.inst = mem.inst
ORDER BY last_seen DESC LIMIT 200`,
    map: (rows) => rows.map(toInfraInstance),
  };
}

function toInfraInstance(r: Row): InfraInstance {
  const num = (v: unknown) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
  return {
    instance: String(r.inst),
    host: String(r.host ?? ''),
    container: String(r.container ?? ''),
    pod: String(r.pod ?? ''),
    namespace: String(r.namespace ?? ''),
    node: String(r.node ?? ''),
    os: String(r.os_type ?? ''),
    language: String(r.lang ?? ''),
    cpuCores: num(r.cpu_cores),
    cpuSource: String(r.cpu_src ?? ''),
    memoryBytes: num(r.memory_bytes),
    memorySource: String(r.mem_src ?? ''),
    lastSeen: toMillis(r.last_seen),
  };
}

export type InfraGroupBy = 'container' | 'host' | 'pod';

export interface InfraGroup {
  key: string;
  host: string;
  instances: InfraInstance[];
  cpuCores: number | null;
  memoryBytes: number | null;
  memorySource: string;
  os: string;
  lastSeen: number;
  /** Instances whose last point is within `liveSince`. */
  live: number;
}

/** Rolls instances up by container, host or pod; instances without that attribute are left out. */
export function rollup(instances: InfraInstance[], by: InfraGroupBy, liveSince: number): InfraGroup[] {
  const groups = new Map<string, InfraInstance[]>();
  for (const i of instances) {
    const key = by === 'container' ? i.container : by === 'host' ? i.host : i.pod;
    if (key) {
      groups.set(key, [...(groups.get(key) ?? []), i]);
    }
  }
  const sumOrNull = (xs: Array<number | null>) => (xs.some((x) => x !== null) ? xs.reduce<number>((a, x) => a + (x ?? 0), 0) : null);
  return [...groups].map(([key, list]) => ({
    key,
    host: list[0].host,
    instances: list,
    cpuCores: sumOrNull(list.map((i) => i.cpuCores)),
    memoryBytes: sumOrNull(list.map((i) => i.memoryBytes)),
    memorySource: list.find((i) => i.memorySource)?.memorySource ?? '',
    os: list[0].os,
    lastSeen: Math.max(...list.map((i) => i.lastSeen)),
    live: list.filter((i) => i.lastSeen >= liveSince).length,
  }));
}
