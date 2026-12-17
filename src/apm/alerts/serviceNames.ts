/**
 * Service names for the rule form's service picker (the header Alerts menu on the global pages has
 * no service on screen). Spanmetrics: far fewer rows than spans.
 */
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import { METRICS_HISTOGRAM_TABLE, SM_DURATION_METRIC } from '../constants';
import { ContractQuery } from '../contracts/useContract';

const SERVICE_LIMIT = 500;

export function serviceNamesQuery(database: string): ContractQuery<string[]> {
  return {
    id: 'APM-RULE-SERVICES',
    source: 'sm',
    sql: `SELECT DISTINCT ServiceName AS service
FROM ${quoteIdentifier(database)}.${quoteIdentifier(METRICS_HISTOGRAM_TABLE)}
WHERE MetricName = ${quoteString(SM_DURATION_METRIC)} AND TimeUnix >= $__fromTime AND TimeUnix <= $__toTime
ORDER BY service
LIMIT ${SERVICE_LIMIT}`,
    map: (rows) => rows.map((r) => String(r.service ?? '')).filter(Boolean),
  };
}
