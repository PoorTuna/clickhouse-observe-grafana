/**
 * DC-BASE-01: hourly windows per service for the "Baseline deviation" score (apm/baseline/model.ts).
 *
 * One query for all services over raw spans (the only source with 72 h of history and the transaction
 * rule). The window index is the age in hours counted back from the range end, and the WHERE keeps only
 * the current hour and the baseline windows as separate Timestamp ranges, so ClickHouse prunes the rest
 * (a plain 50 h scan costs 10x more). Window 0 is the last hour; window 24d + n is the same hour d days earlier.
 */
import { quoteIdentifier } from '../../sql/queryBuilder';
import { BASELINE_WINDOWS, CURRENT_WINDOW, scoreServices, ServiceHealth, WINDOW_SECONDS } from '../baseline/model';
import { RAW_DURATION_MS, RAW_FAILED, RAW_TRANSACTION } from '../sql/raw';
import { ContractQuery, Row } from './useContract';

export interface BaselineInput {
  database: string;
  tracesTable: string;
  /** Environment and other scope conditions (ApmContext.conditions). */
  conditions: string[];
}

export function baselineQuery(input: BaselineInput): ContractQuery<Map<string, ServiceHealth>> {
  return {
    id: 'DC-BASE-01',
    source: 'raw',
    sql: baselineSql(input),
    map: (rows) => scoreServices(rows.map(toWindow)),
  };
}

export function baselineSql(input: BaselineInput): string {
  const table = `${quoteIdentifier(input.database)}.${quoteIdentifier(input.tracesTable)}`;
  const where = [`(${windowRanges()})`, RAW_TRANSACTION, ...input.conditions];
  return `SELECT ServiceName AS service,
    intDiv(toUnixTimestamp($__toTime) - toUnixTimestamp(Timestamp), ${WINDOW_SECONDS}) AS win,
    count() AS calls,
    countIf(${RAW_FAILED}) AS failures,
    sum(${RAW_DURATION_MS}) AS sumMs
  FROM ${table}
  WHERE ${where.join('\n    AND ')}
  GROUP BY service, win`;
}

/** The Timestamp ranges of the current window and each baseline window, as one OR. */
function windowRanges(): string {
  return [CURRENT_WINDOW, ...BASELINE_WINDOWS]
    .map(
      (w) =>
        `(Timestamp > $__toTime - INTERVAL ${(w + 1) * WINDOW_SECONDS} SECOND AND Timestamp <= $__toTime - INTERVAL ${w * WINDOW_SECONDS} SECOND)`
    )
    .join(' OR ');
}

function toWindow(r: Row) {
  return {
    service: String(r.service),
    window: Number(r.win),
    calls: Number(r.calls),
    failures: Number(r.failures),
    sumMs: Number(r.sumMs),
  };
}
