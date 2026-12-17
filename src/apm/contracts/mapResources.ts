/**
 * DC-MAP-07: the CPU and memory a service's map popover shows (Kibana: "CPU usage (avg.)", "Memory usage
 * (avg.)"). Read only from the latest minutes of the range, from the same SDK metrics as the
 * Infrastructure tab (CPU_METRICS / MEMORY_METRICS), so it stays a small query and runs only when the
 * popover opens. A service without those metrics yields no rows.
 */
import { quoteIdentifier } from '../../sql/queryBuilder';
import { METRICS_GAUGE_TABLE, METRICS_SUM_TABLE } from '../constants';
import { INSTANCE_EXPR, MetricsScope, scopeConditions } from '../sql/metrics';
import { CPU_METRICS, MEMORY_LABEL, MEMORY_METRICS } from './infra';
import { ContractQuery, Row } from './useContract';

/** How much of the end of the range is read. */
export const RESOURCE_WINDOW_MINUTES = 5;
const KIND_CPU = 'cpu';
const KIND_MEMORY = 'memory';
const WINDOW = `TimeUnix >= greatest($__fromTime, $__toTime - INTERVAL ${RESOURCE_WINDOW_MINUTES} MINUTE) AND TimeUnix <= $__toTime`;

export interface ServiceResources {
  /** Cores used by the service's processes (rate of the CPU time counter); null when not reported. */
  cpuCores: number | null;
  /** Bytes in use, summed over the instances; null when not reported. */
  memoryBytes: number | null;
  /** Which metric the memory is ("RSS", "JVM used"): the sources are different quantities. */
  memorySource: string;
}

export function serviceResourcesQuery(scope: MetricsScope): ContractQuery<ServiceResources> {
  return { id: 'DC-MAP-07', source: 'raw', sql: resourcesSql(scope), map: toResources };
}

function resourcesSql(scope: MetricsScope): string {
  const db = quoteIdentifier(scope.database);
  const where = [...scopeConditions({ ...scope, instances: [] }), WINDOW].join(' AND ');
  const sum = `${db}.${quoteIdentifier(METRICS_SUM_TABLE)}`;
  const gauge = `${db}.${quoteIdentifier(METRICS_GAUGE_TABLE)}`;
  const names = (xs: string[]) => xs.map((x) => `'${x}'`).join(', ');
  const rank = (xs: string[]) =>
    `multiIf(${xs.map((x, i) => `MetricName = '${x}', ${i + 1}`).join(', ')}, ${xs.length + 1})`;
  // Best metric first: the first one the service reports wins.
  return `SELECT '${KIND_CPU}' AS kind, src, value FROM (
  SELECT MetricName AS src, ${rank(CPU_METRICS)} AS rnk,
         sum(v1 - v0) / nullIf(max(dateDiff('second', t0, t1)), 0) AS value
  FROM (SELECT ${INSTANCE_EXPR} AS inst, MetricName, argMin(Value, TimeUnix) AS v0, argMax(Value, TimeUnix) AS v1,
               min(TimeUnix) AS t0, max(TimeUnix) AS t1
        FROM ${sum} WHERE ${where} AND MetricName IN (${names(CPU_METRICS)})
        GROUP BY inst, ResourceAttributes, MetricName, cityHash64(Attributes, StartTimeUnix))
  GROUP BY MetricName ORDER BY rnk LIMIT 1)
UNION ALL
SELECT '${KIND_MEMORY}' AS kind, src, value FROM (
  SELECT MetricName AS src, ${rank(MEMORY_METRICS)} AS rnk, sum(v) AS value
  FROM (SELECT MetricName, argMax(Value, TimeUnix) AS v
        FROM (SELECT ResourceAttributes, MetricName, Attributes, TimeUnix, Value FROM ${sum} WHERE ${where} AND MetricName IN (${names(MEMORY_METRICS)})
              UNION ALL
              SELECT ResourceAttributes, MetricName, Attributes, TimeUnix, Value FROM ${gauge} WHERE ${where} AND MetricName IN (${names(MEMORY_METRICS)}))
        GROUP BY ResourceAttributes, MetricName, cityHash64(Attributes))
  GROUP BY MetricName ORDER BY rnk LIMIT 1)`;
}

/** Rows (kind, src, value) -> the two figures; a missing row or a non-number is null. */
export function toResources(rows: Row[]): ServiceResources {
  const find = (kind: string) => rows.find((r) => r.kind === kind);
  const num = (r: Row | undefined) => {
    const v = r?.value === null || r?.value === undefined ? NaN : Number(r.value);
    return Number.isFinite(v) ? v : null;
  };
  const memory = find(KIND_MEMORY);
  const memoryBytes = num(memory);
  return {
    cpuCores: num(find(KIND_CPU)),
    memoryBytes,
    memorySource: memoryBytes === null ? '' : (MEMORY_LABEL[String(memory?.src)] ?? ''),
  };
}
