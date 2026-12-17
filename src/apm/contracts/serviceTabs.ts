/**
 * Which service tabs have data (APM-MET-02 / APM-MET-19 tab visibility): Metrics needs at least one
 * non-derived metric row of the service in range, Infrastructure one with a container / host / pod
 * attribute or a `system.*` / `process.*` metric. Ordering-key scan (`ServiceName` first), no search filters.
 */
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import { METRICS_GAUGE_TABLE, METRICS_HISTOGRAM_TABLE, METRICS_SUM_TABLE } from '../constants';
import { DERIVED_SCOPE } from '../sql/metrics';
import { ContractQuery, Row } from './useContract';

export interface ServiceTabsData {
  metrics: boolean;
  infrastructure: boolean;
}

const INFRA_ATTRIBUTES = ['container.id', 'host.name', 'k8s.pod.name'];
const INFRA_METRIC_PREFIXES = ['system.', 'process.'];

/** DC-TABS-01: two flags for the service over the three metric tables. */
export function serviceTabsQuery(args: { database: string; service: string }): ContractQuery<ServiceTabsData> {
  const db = quoteIdentifier(args.database);
  const infra = [
    ...INFRA_ATTRIBUTES.map((a) => `ResourceAttributes[${quoteString(a)}] != ''`),
    ...INFRA_METRIC_PREFIXES.map((p) => `startsWith(MetricName, ${quoteString(p)})`),
  ].join(' OR ');
  const part = (table: string) =>
    `SELECT 1 AS m, max(${infra}) AS i FROM ${db}.${quoteIdentifier(table)}
  WHERE ServiceName = ${quoteString(args.service)} AND ScopeName != ${quoteString(DERIVED_SCOPE)} AND TimeUnix >= $__fromTime AND TimeUnix <= $__toTime
  HAVING count() > 0`;
  return {
    id: 'DC-TABS-01',
    source: 'raw',
    sql: `SELECT max(m) AS metrics, max(i) AS infra FROM (
  ${[METRICS_GAUGE_TABLE, METRICS_SUM_TABLE, METRICS_HISTOGRAM_TABLE].map(part).join('\n  UNION ALL\n  ')})`,
    map: (rows) => toServiceTabs(rows[0]),
  };
}

export function toServiceTabs(r: Row | undefined): ServiceTabsData {
  return { metrics: Number(r?.metrics ?? 0) > 0, infrastructure: Number(r?.infra ?? 0) > 0 };
}
