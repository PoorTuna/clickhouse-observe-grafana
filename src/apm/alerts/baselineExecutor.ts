/**
 * Executor of the "Baseline deviation" rule: the SQL twin of baseline/model.ts for one service. One row
 * with `value` = the worst robust z-score across throughput (both directions), latency and failed rate
 * (upward only); no row when the baseline has too little history, so the rule stays quiet (no-data = OK).
 * Windows are hours counted back from now(); the threshold of the rule is a score (baseline levels).
 */
import { quoteIdentifier, quoteString } from '../../sql/queryBuilder';
import {
  BASELINE_WINDOWS,
  CURRENT_WINDOW,
  MAD_FLOOR,
  MAD_TO_SIGMA,
  MIN_BASELINE_WINDOWS,
  MIN_CURRENT_CALLS,
  MIN_WINDOW_CALLS,
  WINDOW_SECONDS,
} from '../baseline/model';
import { TRACES_TABLE } from '../constants';
import { environmentCondition } from '../contracts/environments';
import { RAW_DURATION_MS, RAW_FAILED, RAW_TRANSACTION } from '../sql/raw';
import { RuleParams } from './types';

export interface BaselineLabelColumns {
  service: string;
  environment: string;
  type: string;
  transaction: string;
}

export function baselineScoreSql(database: string, p: RuleParams, columns: BaselineLabelColumns): string {
  const env = environmentCondition(p.environment);
  const where = [
    `(${windowRanges()})`,
    RAW_TRANSACTION,
    `ServiceName = ${quoteString(p.service)}`,
    ...(env ? [env] : []),
    ...(p.kqlCondition ? [`(${p.kqlCondition})`] : []),
  ];
  return `WITH w AS (
  SELECT intDiv(toUnixTimestamp(now()) - toUnixTimestamp(Timestamp), ${WINDOW_SECONDS}) AS win,
    count() AS calls, countIf(${RAW_FAILED}) AS f, sum(${RAW_DURATION_MS}) AS ms
  FROM ${quoteIdentifier(database)}.${quoteIdentifier(TRACES_TABLE)}
  WHERE ${where.join('\n    AND ')}
  GROUP BY win),
b AS (
  SELECT ms / calls AS lat, calls / ${WINDOW_SECONDS / 60} AS thr, f / calls AS fr
  FROM w WHERE win != ${CURRENT_WINDOW} AND calls >= ${MIN_WINDOW_CALLS}),
m AS (SELECT count() AS n, median(lat) AS ml, median(thr) AS mt, median(fr) AS mf FROM b),
d AS (
  SELECT median(abs(lat - ml)) AS dl, median(abs(thr - mt)) AS dt, median(abs(fr - mf)) AS df
  FROM b CROSS JOIN m),
c AS (
  SELECT sumIf(calls, win = ${CURRENT_WINDOW}) AS cc, sumIf(f, win = ${CURRENT_WINDOW}) AS cf, sumIf(ms, win = ${CURRENT_WINDOW}) AS cms
  FROM w)
SELECT now() AS time, ${quoteString(p.service)} AS ${columns.service}, '' AS ${columns.environment}, '' AS ${columns.type}, '' AS ${columns.transaction},
  round(greatest(
    abs(cc / ${WINDOW_SECONDS / 60} - mt) / ${spread('dt', 'mt', 'throughput')},
    if(cc >= ${MIN_CURRENT_CALLS}, greatest(cms / cc - ml, 0) / ${spread('dl', 'ml', 'latency')}, 0),
    if(cc >= ${MIN_CURRENT_CALLS}, greatest(cf / cc - mf, 0) / ${spread('df', 'mf', 'failureRate')}, 0)), 2) AS value
FROM m CROSS JOIN d CROSS JOIN c
WHERE n >= ${MIN_BASELINE_WINDOWS}`;
}

/** SQL of the floored sigma estimate: 1.4826 * max(MAD, absolute floor, relative floor * |median|). */
function spread(mad: string, med: string, metric: keyof typeof MAD_FLOOR): string {
  const floor = MAD_FLOOR[metric];
  return `(${MAD_TO_SIGMA} * greatest(${mad}, ${floor.absolute}, ${floor.relative} * abs(${med})))`;
}

/** Timestamp ranges of the current window and each baseline window, as one OR. */
function windowRanges(): string {
  return [CURRENT_WINDOW, ...BASELINE_WINDOWS]
    .map(
      (w) =>
        `(Timestamp > now() - INTERVAL ${(w + 1) * WINDOW_SECONDS} SECOND AND Timestamp <= now() - INTERVAL ${w * WINDOW_SECONDS} SECOND)`
    )
    .join(' OR ');
}
