/**
 * Deployment markers (feature 18, DC-OVR-09 / APM-ANN-01): a marker for every `service.version` whose
 * first spanmetrics point falls inside the range, drawn on the latency, throughput and failed-rate
 * charts. Derived, not stored: nothing is written anywhere. Like Kibana, no markers when only one
 * version has data in the range (the first version is not a change).
 *
 * "First seen" is the earliest spanmetrics point of the version, so it cannot be older than the
 * collector's spanmetrics retention, and a collector restart that starts a new series does not move
 * it (the version label does not change).
 */
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import { METRICS_HISTOGRAM_TABLE, RES_ATTR, SM_DURATION_METRIC } from '../constants';
import { smTransactionCondition } from '../sql/spanmetrics';
import { toMillis } from './rows';
import { ContractQuery } from './useContract';

export interface Deployment {
  version: string;
  /** First time the version was seen (ms). */
  time: number;
}

export function deploymentsQuery(input: { database: string; service: string }): ContractQuery<Deployment[]> {
  const version = `ResourceAttributes[${quoteString(RES_ATTR.version[0])}]`;
  return {
    id: 'DC-OVR-09',
    source: 'sm',
    sql: `SELECT ${version} AS version, min(TimeUnix) AS firstSeen, firstSeen >= $__fromTime AS isNew,
  countIf(TimeUnix >= $__fromTime AND TimeUnix <= $__toTime) AS inRange
FROM ${quoteIdentifier(input.database)}.${quoteIdentifier(METRICS_HISTOGRAM_TABLE)}
WHERE MetricName = ${quoteString(SM_DURATION_METRIC)} AND ServiceName = ${quoteString(input.service)}
  AND TimeUnix <= $__toTime AND ${smTransactionCondition()} AND ${version} != ''
GROUP BY version
HAVING inRange > 0
ORDER BY firstSeen`,
    map: (rows) =>
      rows.length < 2
        ? []
        : rows
            .filter((r) => Number(r.isNew) === 1)
            .map((r) => ({ version: String(r.version ?? ''), time: toMillis(r.firstSeen) })),
  };
}
