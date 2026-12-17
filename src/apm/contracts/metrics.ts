/**
 * Metrics tab contracts (APM-MET-03..05, 12, 13, 17): the metric catalog of one service (which also
 * drives the dashboard dispatch), the instance options, panel series, the instances table.
 * Everything reads the exporter's gauge / sum / histogram tables for ONE service and skips the rows
 * the spanmetrics connector wrote.
 */
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import { METRICS_GAUGE_TABLE, METRICS_HISTOGRAM_TABLE, METRICS_SUM_TABLE } from '../constants';
import { PanelDef } from '../metrics/panels';
import { conditionsFitAggregates } from '../sql/source';
import {
  histTableSql,
  INSTANCE_EXPR,
  MAX_SPLIT_INSTANCES,
  MetricsScope,
  MetricTable,
  panelSql,
  scopeConditions,
  SeriesSpec,
} from '../sql/metrics';
import { toMillis } from './rows';
import { ContractQuery, Row } from './useContract';

const TIME_RANGE = 'TimeUnix >= $__fromTime AND TimeUnix <= $__toTime';

export type MetricKind = 'gauge' | 'up-down' | 'counter' | 'histogram';

export interface CatalogEntry {
  name: string;
  kind: MetricKind;
  table: MetricTable;
  unit: string;
  description: string;
  points: number;
  series: number;
  lastSeen: number;
  /** Attribute keys seen on the metric's points (first 30). */
  attributes: string[];
  sdkLanguage: string;
  runtimeName: string;
}

export interface PanelSeries {
  key: string;
  points: Array<{ time: number; value: number | null }>;
}

export interface InstanceOption {
  value: string;
  sourceKey: string;
  points: number;
  lastSeen: number;
  host: string;
}

/** Search conditions the metrics tables can answer (resource-level ones). */
export function metricConditions(conditions: string[]): string[] {
  return conditionsFitAggregates(conditions) ? conditions : conditions.filter((c) => conditionsFitAggregates([c]));
}

function tableRef(database: string, table: string): string {
  return `${quoteIdentifier(database)}.${quoteIdentifier(table)}`;
}

/** The three tables as one relation with a `kind` column (rows of the service, derived rows skipped). */
function unionAll(scope: MetricsScope, columns: string): string {
  const where = scopeConditions(scope).concat(TIME_RANGE).join(' AND ');
  const parts: Array<[string, string]> = [
    [METRICS_GAUGE_TABLE, `'gauge'`],
    [METRICS_SUM_TABLE, `if(IsMonotonic, 'counter', 'up-down')`],
    [METRICS_HISTOGRAM_TABLE, `'histogram'`],
  ];
  return parts
    .map(([table, kind]) => `SELECT ${columns.replace(/\$KIND/g, kind)} FROM ${tableRef(scope.database, table)} WHERE ${where}`)
    .join('\nUNION ALL\n');
}

/** APM-MET-17 probe M01: one row per metric name of the service in range. */
export function catalogQuery(scope: MetricsScope): ContractQuery<CatalogEntry[]> {
  const inner = unionAll(
    scope,
    `MetricName, $KIND AS kind, MetricUnit, MetricDescription, Attributes, TimeUnix, ResourceAttributes`
  );
  return {
    id: 'DC-MET-01',
    source: 'raw',
    sql: `SELECT MetricName AS name, any(kind) AS kind, any(MetricUnit) AS unit, any(MetricDescription) AS description,
  count() AS points, uniqExact(cityHash64(Attributes)) AS series, max(TimeUnix) AS last_seen,
  arraySlice(groupUniqArrayArray(mapKeys(Attributes)), 1, 30) AS attributes,
  any(ResourceAttributes['telemetry.sdk.language']) AS lang, any(ResourceAttributes['process.runtime.name']) AS runtime_name
FROM (${inner})
GROUP BY MetricName ORDER BY points DESC LIMIT 1000`,
    map: (rows) => rows.map(toCatalogEntry),
  };
}

function toCatalogEntry(r: Row): CatalogEntry {
  const kind = String(r.kind) as MetricKind;
  return {
    name: String(r.name),
    kind,
    table: kind === 'gauge' ? 'gauge' : kind === 'histogram' ? 'histogram' : 'sum',
    unit: String(r.unit ?? ''),
    description: String(r.description ?? ''),
    points: Number(r.points),
    series: Number(r.series),
    lastSeen: toMillis(r.last_seen),
    attributes: Array.isArray(r.attributes) ? r.attributes.map(String) : [],
    sdkLanguage: String(r.lang ?? ''),
    runtimeName: String(r.runtime_name ?? ''),
  };
}

/** APM-MET-05 probe INST: instances of the service in range, with their last point. */
export function instancesQuery(scope: MetricsScope): ContractQuery<InstanceOption[]> {
  const inner = unionAll(
    { ...scope, instances: [] },
    `${INSTANCE_EXPR} AS inst, multiIf(ResourceAttributes['service.instance.id'] != '', 'service.instance.id', ResourceAttributes['host.name'] != '', 'host.name', ResourceAttributes['container.id'] != '', 'container.id', '') AS source_key, ResourceAttributes['host.name'] AS host, TimeUnix`
  );
  return {
    id: 'DC-MET-02',
    source: 'raw',
    sql: `SELECT inst AS value, any(source_key) AS source_key, count() AS points, max(TimeUnix) AS last_seen, any(host) AS host
FROM (${inner})
GROUP BY inst ORDER BY points DESC LIMIT 50`,
    map: (rows) =>
      rows.map((r) => ({
        value: String(r.value),
        sourceKey: String(r.source_key ?? ''),
        points: Number(r.points),
        lastSeen: toMillis(r.last_seen),
        host: String(r.host ?? ''),
      })),
  };
}

/** One panel: every series as (t, k, value) rows, grouped by key. */
export function panelQuery(scope: MetricsScope, panel: PanelDef): ContractQuery<PanelSeries[]> {
  return seriesQuery(scope, `DC-MET-${panel.id}`, panel.series);
}

export function seriesQuery(scope: MetricsScope, id: string, specs: SeriesSpec[]): ContractQuery<PanelSeries[]> {
  return { id, source: 'raw', sql: panelSql(scope, specs), map: groupSeries };
}

/** Rows (t, k, value) -> one series per key; the series with most points first, capped by the caller. */
export function groupSeries(rows: Row[]): PanelSeries[] {
  const byKey = new Map<string, PanelSeries>();
  for (const r of rows) {
    const key = String(r.k);
    const s = byKey.get(key) ?? { key, points: [] };
    const v = r.value === null || r.value === undefined ? null : Number(r.value);
    s.points.push({ time: toMillis(r.t), value: v !== null && Number.isFinite(v) ? v : null });
    byKey.set(key, s);
  }
  return [...byKey.values()];
}

/** The instances a split panel draws: the selected ones, else the most active ones (APM-MET-05). */
export function splitInstances(selected: string[], options: InstanceOption[]): string[] {
  return selected.length > 0 ? selected : options.slice(0, MAX_SPLIT_INSTANCES).map((o) => o.value);
}

/** A column of the instances table: the latest value of a metric per instance. */
export interface InstanceColumn {
  id: string;
  label: string;
  metric: string;
  agg: 'sum' | 'avg' | 'max';
  /** Extra SQL condition on the metric's attributes. */
  where?: string;
  format: 'bytes' | 'percent' | 'number';
}

export interface InstanceRow extends InstanceOption {
  values: Record<string, number | null>;
}

/** Instances table (J01 / N01 / G01 / Y01 / P01): identity from INST plus the latest metric values. */
export function instanceTableQuery(scope: MetricsScope, columns: InstanceColumn[]): ContractQuery<Map<string, Record<string, number | null>>> {
  const all = { ...scope, instances: [] };
  const names = [...new Set(columns.map((c) => c.metric))].map(quoteString).join(', ');
  const where = scopeConditions(all).concat(TIME_RANGE, `MetricName IN (${names || "''"})`).join(' AND ');
  const rel = (table: string) =>
    `SELECT ${INSTANCE_EXPR} AS inst, MetricName, Attributes, TimeUnix, Value FROM ${tableRef(scope.database, table)} WHERE ${where}`;
  const exprs = columns.map((c, i) => {
    const cond = `MetricName = ${quoteString(c.metric)}${c.where ? ` AND ${c.where}` : ''}`;
    return `if(countIf(${cond}) = 0, NULL, ${c.agg}If(v, ${cond})) AS c${i}`;
  });
  return {
    id: 'DC-MET-03',
    source: 'raw',
    sql: `SELECT inst${exprs.length ? ', ' : ''}${exprs.join(', ')} FROM (
  SELECT inst, MetricName, Attributes, argMax(Value, TimeUnix) AS v FROM (${rel(METRICS_GAUGE_TABLE)} UNION ALL ${rel(METRICS_SUM_TABLE)})
  GROUP BY inst, MetricName, Attributes)
GROUP BY inst`,
    map: (rows) =>
      new Map(
        rows.map((r) => [
          String(r.inst),
          Object.fromEntries(columns.map((c, i) => [c.id, r[`c${i}`] === null || r[`c${i}`] === undefined ? null : Number(r[`c${i}`])])),
        ])
      ),
  };
}

export interface OperationRow {
  operation: string;
  requests: number;
  perSecond: number;
  errorRatio: number | null;
  avg: number | null;
  p50: number | null;
  p95: number | null;
  p99: number | null;
}

/** APM-MET-13 R04: operations of one request metric over the whole range. */
export function operationsQuery(
  scope: MetricsScope,
  spec: SeriesSpec,
  operationExpr: string,
  errorExpr: string,
  rangeSeconds: number
): ContractQuery<OperationRow[]> {
  const num = (v: unknown) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
  return {
    id: 'DC-MET-R04',
    source: 'raw',
    sql: histTableSql(scope, spec, operationExpr, errorExpr, rangeSeconds),
    map: (rows) =>
      rows.map((r) => ({
        operation: String(r.k),
        requests: Number(r.requests),
        perSecond: Number(r.per_s),
        errorRatio: num(r.error_ratio),
        avg: num(r.avg_v),
        p50: num(r.p50),
        p95: num(r.p95),
        p99: num(r.p99),
      })),
  };
}
