/**
 * Chooses how a field-statistics sample is drawn (R12-FSTATS): the newest rows are biased on a long
 * range (a billion-row table's newest 5,000 rows cover the last seconds), so a large result is
 * sampled across the whole time range instead.
 *
 * - Few matching rows (EXPLAIN ESTIMATE <= sampleSize): the newest rows, i.e. every matching
 *   row up to the cap, so small ranges stay exact.
 * - The table has a sampling key (`system.tables.sampling_key`, SAMPLE BY): `SAMPLE <fraction>`.
 * - Otherwise a time-sliced sample (SAMPLE_SLICES equal slices of the range, newest rows of each).
 * - No estimate / no time field: the newest rows, as before.
 */
import { TimeRange } from '@grafana/data';
import { SourceConfig } from '../types';
import { runQueryRows } from '../data/runQuery';
import { quoteString, SamplePlan, SAMPLE_SLICES } from './queryBuilder';
import { buildRowEstimateQuery } from './fullScan';
import { configSettingsFragments, withSettings } from './settings';
import { timeExpr } from './timeExpr';

/** Share of the sample size a native SAMPLE aims for: leaves room for filters that the estimate
 *  (index pruning only) does not see, and for the row cap never to cut the sample. */
const NATIVE_TARGET = 0.8;

/** `SELECT sampling_key FROM system.tables` for one table (empty string = no SAMPLE BY). */
export function buildSamplingKeyQuery(config: SourceConfig, table: string): string {
  return withSettings(
    [
      `SELECT sampling_key FROM system.tables`,
      `WHERE database = ${quoteString(config.database)} AND name = ${quoteString(table)}`,
    ],
    configSettingsFragments(config)
  );
}

const samplingKeyCache = new Map<string, Promise<boolean>>();

/** Whether the table has a sampling key. Cached per datasource + table; a failed lookup is not
 *  cached and reads as "no sampling key". */
export function hasSamplingKey(config: SourceConfig, table: string, timeRange: TimeRange): Promise<boolean> {
  const key = `${config.datasourceUid}:${config.database}.${table}`;
  const hit = samplingKeyCache.get(key);
  if (hit) {
    return hit;
  }
  const p = runQueryRows({
    datasourceUid: config.datasourceUid,
    sql: buildSamplingKeyQuery(config, table),
    timeRange, // metadata only: the range does not matter
    op: 'fieldStats',
  })
    .then((rows) => rows.length > 0 && String(rows[0]['sampling_key'] ?? '').trim() !== '')
    .catch(() => {
      samplingKeyCache.delete(key);
      return false;
    });
  samplingKeyCache.set(key, p);
  return p;
}

export function clearSamplingKeyCache(): void {
  samplingKeyCache.clear();
}

/** Sum of EXPLAIN ESTIMATE `rows`, or undefined when the estimate can't be had. */
export async function estimateRows(
  config: SourceConfig,
  table: string,
  conditions: string[],
  timeRange: TimeRange,
  signal?: AbortSignal
): Promise<number | undefined> {
  try {
    const rows = await runQueryRows({
      datasourceUid: config.datasourceUid,
      sql: buildRowEstimateQuery(config, table, conditions),
      timeRange,
      op: 'fieldStats',
      signal,
    });
    if (rows.length === 0 || !rows.every((r) => Number.isFinite(Number(r['rows'])))) {
      return undefined;
    }
    return rows.reduce((sum, r) => sum + Number(r['rows']), 0);
  } catch {
    return undefined;
  }
}

/** Pure decision, see the module comment. */
export function decideSamplePlan(args: {
  estimatedRows: number | undefined;
  sampleSize: number;
  hasTime: boolean;
  samplingKey: boolean;
}): SamplePlan {
  const { estimatedRows, sampleSize, hasTime, samplingKey } = args;
  if (estimatedRows !== undefined && estimatedRows <= sampleSize) {
    return { kind: 'newest' };
  }
  if (samplingKey && estimatedRows !== undefined) {
    return { kind: 'native', fraction: (sampleSize * NATIVE_TARGET) / estimatedRows };
  }
  if (hasTime) {
    return { kind: 'sliced', slices: SAMPLE_SLICES };
  }
  return { kind: 'newest' };
}

export async function resolveSamplePlan(
  config: SourceConfig,
  opts: { table: string; conditions: string[]; timeRange: TimeRange; sampleSize: number; signal?: AbortSignal }
): Promise<SamplePlan> {
  const hasTime = Boolean(timeExpr(config));
  const [estimatedRows, samplingKey] = await Promise.all([
    estimateRows(config, opts.table, opts.conditions, opts.timeRange, opts.signal),
    hasSamplingKey(config, opts.table, opts.timeRange),
  ]);
  return decideSamplePlan({ estimatedRows, sampleSize: opts.sampleSize, hasTime, samplingKey });
}

/** Shown instead of treating the top values of a sample as meaningful. */
export const HIGH_CARDINALITY_HINT =
  'High cardinality: most values are unique, so the top values of a sample may not be representative. Scan the full range for exact counts.';

/**
 * True when a sample's values are mostly distinct (distinct count close to the rows with a value)
 * and the shown top values cover little of it: the percentages then only reflect which near-tied
 * values happened to be sampled. Needs a sample big enough to say so.
 */
export function isHighCardinality(args: { distinct: number; total: number; topCount: number }): boolean {
  const { distinct, total, topCount } = args;
  return total >= 100 && distinct >= total * 0.5 && topCount < total * 0.2;
}

/** The caption suffix for a sample drawn across the range (empty for the newest-rows sample). */
export function samplePlanSuffix(plan: SamplePlan['kind'] | undefined): string {
  return plan === 'sliced' || plan === 'native' ? ' across the time range' : '';
}
