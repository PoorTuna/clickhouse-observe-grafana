/**
 * DC-INV-04 (environments list) and DC-SHARED-03 (environment filter), re-based on the collector
 * dataset (docs/spec/apm/rebase/global-inventory.md).
 *
 * The environment is a resource attribute, so the same condition works on raw spans and on
 * spanmetrics (which keep the span's resource). Apps that set none land in "Not defined" (the lab
 * sets none at all, so the select then offers only All and Not defined).
 */
import { ENVIRONMENT_ALL, ENVIRONMENT_NOT_DEFINED, METRICS_HISTOGRAM_TABLE, RES_ATTR, SM_DURATION_METRIC } from '../constants';
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import { firstResourceAttr } from '../sql/raw';
import { ContractQuery } from './useContract';

/** The environment condition for a selection; null for "All". Valid on raw and SM rows. */
export function environmentCondition(environment: string): string | null {
  if (environment === ENVIRONMENT_ALL) {
    return null;
  }
  const expr = firstResourceAttr(RES_ATTR.environment);
  return environment === ENVIRONMENT_NOT_DEFINED ? `${expr} = ''` : `${expr} = ${quoteString(environment)}`;
}

/**
 * Environments seen in the range, from spanmetrics (one row per series flush, far fewer rows than
 * spans). `service` narrows to one service's environments (the service page's select).
 */
export function environmentsQuery(database: string, service?: string): ContractQuery<string[]> {
  const where = [
    `MetricName = ${quoteString(SM_DURATION_METRIC)}`,
    'TimeUnix >= $__fromTime AND TimeUnix <= $__toTime',
    ...(service ? [`ServiceName = ${quoteString(service)}`] : []),
  ];
  return {
    id: 'DC-INV-04',
    source: 'sm',
    sql: `SELECT DISTINCT ${firstResourceAttr(RES_ATTR.environment)} AS environment
FROM ${quoteIdentifier(database)}.${quoteIdentifier(METRICS_HISTOGRAM_TABLE)}
WHERE ${where.join(' AND ')}
ORDER BY environment
LIMIT 100`,
    map: (rows) => environmentOptions(rows.map((r) => String(r.environment ?? ''))),
  };
}

/** All first, then named environments, then Not defined when some spans have none (Kibana order). */
export function environmentOptions(seen: string[]): string[] {
  const named = seen.filter((e) => e !== '').sort();
  const hasUndefined = seen.some((e) => e === '');
  return [ENVIRONMENT_ALL, ...named, ...(hasUndefined ? [ENVIRONMENT_NOT_DEFINED] : [])];
}

export function environmentLabel(environment: string): string {
  if (environment === ENVIRONMENT_ALL) {
    return 'All';
  }
  return environment === ENVIRONMENT_NOT_DEFINED ? 'Not defined' : environment;
}
