/**
 * Field statistics tab (DISC-FIELDSTATS-01): one sampled aggregation per batch of fields.
 *
 * Every field in a batch is profiled over the SAME sample (about `sampleSize` rows that match the
 * page's query + filters, drawn across the whole time range: see samplePlan.ts), read once. Time
 * fields are the exception: their count / range are exact over all matching records. Per field: documents with a value, distinct
 * values, the top values with counts and — for numbers — min / median / max / average and a
 * histogram with nice, exactly counted bars (a second query, buildNumericBarsQuery).
 *
 * SQL safety: `sqlExpr` comes from field discovery (FieldModel, built with quoted identifiers),
 * never from the URL or other user input; aliases are positional (`v0`, `n0`, …) so a field name
 * never reaches the SQL text as an identifier.
 */
import { TimeRange } from '@grafana/data';
import { SourceConfig } from '../types';
import { buildSampleSource, SamplePlan, tableRef } from './queryBuilder';
import { estimateRows, resolveSamplePlan } from './samplePlan';
import { configSettingsFragments, withSettings } from './settings';
import { runQueryRows } from '../data/runQuery';
import { histogramFromCounts, HistogramPlan, NumericHistogram, planHistogram } from './numericHistogram';
import {
  budgetSettingsFragments,
  ScanBudget,
  scanCompleteness,
  ScanStatus,
  STATS_SCAN_BUDGET,
} from './fullScan';

export interface FieldStatsTarget {
  sqlExpr: string;
  numeric: boolean;
  /** Time field: profiled as a min / max range instead of categories. */
  time?: boolean;
  /** An empty string is a value (shown as "(blank)"), only NULL is missing — true for real columns,
   *  false for Map keys, where ClickHouse returns '' for an absent key. */
  blankIsValue?: boolean;
}

export type { NumericHistogram } from './numericHistogram';

export interface FieldStatsBatchOpts {
  table: string;
  /** Pre-built WHERE conditions (buildWhereConditions). */
  conditions: string[];
  sampleSize: number;
  /** How the sample is drawn (samplePlan.ts); default the newest rows. */
  plan?: SamplePlan;
  /** Top values kept per field. */
  topN?: number;
}

export interface FieldTopValue {
  value: string;
  count: number;
}

export interface FieldNumericSummary {
  min: number;
  max: number;
  median: number;
  /** Sampled rows with a numeric value. */
  count: number;
  /** Mean of the numeric values. */
  avg: number;
  /** 1st / 99th percentile (outlier clipping of the distribution). */
  p01: number;
  p99: number;
  /** Every value is a whole number. */
  integer: boolean;
  /** Distribution bars (a second query planned from this summary; absent when it failed or there
   *  is a single value). */
  hist?: NumericHistogram;
}

export interface FieldStats {
  /** Rows in the sample (same for every field of a batch). */
  sampled: number;
  /** Sampled rows where the field has a (non-empty) value. */
  docs: number;
  distinct: number;
  top: FieldTopValue[];
  numeric?: FieldNumericSummary;
  /** Time fields: earliest / latest value (text as ClickHouse renders it). */
  range?: { min: string; max: string };
  /** Computed over every matching record (no sampling): `sampled` is the record count. */
  exact?: boolean;
  /** How the sample was drawn (absent for exact stats). */
  plan?: SamplePlan['kind'];
}

/** Same "absent" stand-ins buildFieldTopValuesQuery drops (empty, '{}', '[]', 'null'). With
 *  `blankIsValue` the empty string counts (Kibana's "(blank)") and only NULL is missing. */
const present = (v: string, blankIsValue?: boolean) =>
  blankIsValue ? `(isNotNull(${v}) AND ${v} NOT IN ('{}', '[]', 'null'))` : `(notEmpty(${v}) AND ${v} NOT IN ('{}', '[]', 'null'))`;

/** A value that parses as a finite number (inf / nan would break min / max / bins). */
const finiteNumber = (v: string) => `isNotNull(toFloat64OrNull(${v})) AND isFinite(assumeNotNull(toFloat64OrNull(${v})))`;

export function buildFieldStatsBatchQuery(
  config: SourceConfig,
  targets: FieldStatsTarget[],
  opts: FieldStatsBatchOpts
): string {
  if (targets.length === 0) {
    return '';
  }
  const topN = Math.max(1, Math.floor(opts.topN ?? 10));
  const sampleSize = Math.max(1, Math.floor(opts.sampleSize));

  const inner: string[] = [];
  const mid: string[] = ['count() AS total'];
  const outer: string[] = ['total'];
  targets.forEach((t, i) => {
    inner.push(t.blankIsValue ? `toString(${t.sqlExpr}) AS v${i}` : `ifNull(toString(${t.sqlExpr}), '') AS v${i}`);
    const pr = present(`v${i}`, t.blankIsValue);
    // value -> count over the sample, absent values left out.
    mid.push(`sumMap(if(${pr}, [assumeNotNull(v${i})], []), if(${pr}, [toUInt64(1)], [])) AS m${i}`);
    if (t.time) {
      // DateTime / Date render as fixed-width sortable text, so string min / max is the time range.
      mid.push(`minIf(v${i}, ${pr}) AS tmin${i}`, `maxIf(v${i}, ${pr}) AS tmax${i}`);
      outer.push(`ifNull(tmin${i}, '') AS tlo${i}`, `ifNull(tmax${i}, '') AS thi${i}`);
    }
    const sorted = `arraySlice(arrayReverseSort(x -> x.2, arrayZip(tupleElement(m${i}, 1), tupleElement(m${i}, 2))), 1, ${topN})`;
    outer.push(
      `arraySum(tupleElement(m${i}, 2)) AS d${i}`,
      `length(tupleElement(m${i}, 1)) AS u${i}`,
      `arrayMap(x -> x.1, ${sorted}) AS tv${i}`,
      `arrayMap(x -> x.2, ${sorted}) AS tc${i}`
    );
    if (t.numeric) {
      mid.push(`groupArrayIf(toFloat64OrNull(v${i}), ${finiteNumber(`v${i}`)}) AS a${i}`);
      const some = `length(a${i}) > 0`;
      outer.push(
        `length(a${i}) AS nn${i}`,
        `if(${some}, arrayMin(a${i}), 0) AS lo${i}`,
        `if(${some}, arrayMax(a${i}), 0) AS hi${i}`,
        `if(${some}, arrayReduce('quantileExact(0.5)', a${i}), 0) AS med${i}`,
        `if(${some}, arrayAvg(a${i}), 0) AS avg${i}`,
        `if(${some}, arrayReduce('quantileExact(0.01)', a${i}), 0) AS pl${i}`,
        `if(${some}, arrayReduce('quantileExact(0.99)', a${i}), 0) AS ph${i}`,
        `if(${some}, arrayAll(x -> x = floor(x), a${i}), 1) AS int${i}`
      );
    }
  });

  return withSettings(
    [
      `SELECT ${outer.join(',\n  ')}`,
      `FROM (`,
      `  SELECT ${mid.join(',\n    ')}`,
      `  FROM (`,
      ...buildSampleSource(config, {
        table: opts.table,
        select: inner.join(', '),
        conditions: opts.conditions,
        sampleSize,
        plan: opts.plan,
        indent: '    ',
      }),
      `  )`,
      `)`,
    ],
    configSettingsFragments(config)
  );
}

/** Array columns may arrive as an array or as JSON text depending on the datasource frame format. */
function arr(raw: unknown): unknown[] {
  if (Array.isArray(raw)) {
    return raw;
  }
  if (typeof raw === 'string' && raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function parseFieldStatsRow(
  row: Record<string, unknown> | undefined,
  targets: FieldStatsTarget[]
): FieldStats[] {
  const sampled = row ? Number(row['total'] ?? 0) : 0;
  return targets.map((t, i) => {
    if (!row) {
      return { sampled: 0, docs: 0, distinct: 0, top: [] };
    }
    const values = arr(row[`tv${i}`]).map((v) => String(v));
    const counts = arr(row[`tc${i}`]).map(Number);
    const stats: FieldStats = {
      sampled,
      docs: Number(row[`d${i}`] ?? 0),
      distinct: Number(row[`u${i}`] ?? 0),
      top: values.map((value, j) => ({ value, count: counts[j] ?? 0 })),
    };
    if (t.time && stats.docs > 0) {
      stats.range = { min: String(row[`tlo${i}`] ?? ''), max: String(row[`thi${i}`] ?? '') };
    }
    if (t.numeric) {
      const count = Number(row[`nn${i}`] ?? 0);
      stats.numeric = {
        count,
        min: Number(row[`lo${i}`] ?? 0),
        max: Number(row[`hi${i}`] ?? 0),
        median: Number(row[`med${i}`] ?? 0),
        avg: Number(row[`avg${i}`] ?? 0),
        p01: Number(row[`pl${i}`] ?? row[`lo${i}`] ?? 0),
        p99: Number(row[`ph${i}`] ?? row[`hi${i}`] ?? 0),
        integer: Number(row[`int${i}`] ?? 0) !== 0,
      };
    }
    return stats;
  });
}

/**
 * Exact count / range of time fields over every matching record (no sampling), like Kibana's
 * "Calculated from N records". One bounded aggregate under the stats scan budget; no row back =
 * the time limit hit (the caller then keeps the sampled range).
 */
export function buildTimeRangeStatsQuery(
  config: SourceConfig,
  targets: FieldStatsTarget[],
  opts: { table: string; conditions: string[]; budget?: ScanBudget }
): string {
  if (targets.length === 0) {
    return '';
  }
  const inner: string[] = [];
  const mid: string[] = ['count() AS total'];
  const outer: string[] = ['total'];
  targets.forEach((t, i) => {
    inner.push(`ifNull(toString(${t.sqlExpr}), '') AS v${i}`);
    const pr = present(`v${i}`, false);
    mid.push(`countIf(${pr}) AS d${i}`, `uniqIf(v${i}, ${pr}) AS u${i}`, `minIf(v${i}, ${pr}) AS tmin${i}`, `maxIf(v${i}, ${pr}) AS tmax${i}`);
    outer.push(`d${i}`, `u${i}`, `ifNull(tmin${i}, '') AS tlo${i}`, `ifNull(tmax${i}, '') AS thi${i}`);
  });
  const condClause = opts.conditions.length > 0 ? `    WHERE ${opts.conditions.join(' AND ')}` : null;
  return withSettings(
    [
      `SELECT ${outer.join(', ')}`,
      `FROM (`,
      `  SELECT ${mid.join(', ')}`,
      `  FROM (`,
      `    SELECT ${inner.join(', ')}`,
      `    FROM ${tableRef(config, opts.table)}`,
      condClause,
      `  )`,
      `)`,
    ],
    budgetSettingsFragments(config, opts.budget ?? STATS_SCAN_BUDGET)
  );
}

export async function fetchFieldStatsBatch(
  config: SourceConfig,
  targets: FieldStatsTarget[],
  opts: FieldStatsBatchOpts & { timeRange: TimeRange; signal?: AbortSignal }
): Promise<FieldStats[]> {
  if (targets.length === 0) {
    return [];
  }
  const plan = opts.plan ?? (await resolveSamplePlan(config, opts));
  const sql = buildFieldStatsBatchQuery(config, targets, { ...opts, plan });
  const run = (q: string) =>
    runQueryRows({ datasourceUid: config.datasourceUid, sql: q, timeRange: opts.timeRange, op: 'fieldStats', signal: opts.signal });
  // Time fields are counted exactly in parallel (a failure keeps the sampled value).
  const timeIdx = targets.map((t, i) => (t.time ? i : -1)).filter((i) => i >= 0);
  const exactTargets = timeIdx.map((i) => targets[i]);
  const exactRun =
    timeIdx.length > 0
      ? run(buildTimeRangeStatsQuery(config, exactTargets, opts)).catch((e) => {
          if (opts.signal?.aborted) {
            throw e;
          }
          return undefined;
        })
      : Promise.resolve(undefined);
  const [rows, exactRows] = await Promise.all([run(sql), exactRun]);
  const stats = parseFieldStatsRow(rows[0], targets);
  stats.forEach((st) => {
    st.plan = plan.kind;
  });
  if (exactRows && exactRows[0]) {
    const exact = parseFieldStatsRow(exactRows[0], exactTargets);
    timeIdx.forEach((i, k) => {
      stats[i] = { ...exact[k], exact: true };
    });
  }
  return attachHistograms(config, targets, stats, {
    table: opts.table,
    conditions: opts.conditions,
    sampleSize: opts.sampleSize,
    plan,
    timeRange: opts.timeRange,
    signal: opts.signal,
  });
}

// ── Full-range scan (R5-SAMPLING) ────────────────────────────────────────────────────────────────
// "Scan full range": the same per-field profile over EVERY matching row in the time range instead
// of the newest `sampleSize`, under STATS_SCAN_BUDGET (sql/fullScan.ts). The sampled batch's
// sumMap / groupArray would hold every distinct value / every number in memory — unbounded over
// millions of rows — so the scan uses bounded aggregates instead:
// - top values: topKIf(topN, 1000, 'counts') — exact while a field has ≤ topN×1000 distinct
//   values; above that the counts carry an error bound and the field is marked `approximate`;
// - distinct: uniqIf (approximate above ~65k distinct values, also marked `approximate`);
// - numbers: exact min / max / count, quantileIf median and 1st / 99th percentile, and
//   bars counted exactly by a second pass (buildNumericBarsQuery).
// Output columns match the sampled batch where they can, so parseFieldStatsRow is reused.

/** topK capacity factor: counts are exact up to topN × this many distinct values. */
const TOPK_LOAD_FACTOR = 1000;
/** uniq() is exact (no sampling) below this many distinct values. */
const UNIQ_EXACT_BELOW = 65536;

export type FieldStatsFullScanOpts = Omit<FieldStatsBatchOpts, 'sampleSize'> & { budget?: ScanBudget };

export function buildFieldStatsFullScanQuery(
  config: SourceConfig,
  targets: FieldStatsTarget[],
  opts: FieldStatsFullScanOpts
): string {
  if (targets.length === 0) {
    return '';
  }
  const tbl = tableRef(config, opts.table);
  const topN = Math.max(1, Math.floor(opts.topN ?? 10));
  const condClause = opts.conditions.length > 0 ? `    WHERE ${opts.conditions.join(' AND ')}` : null;

  const inner: string[] = [];
  const mid: string[] = ['count() AS total'];
  const outer: string[] = ['total'];
  targets.forEach((t, i) => {
    inner.push(t.blankIsValue ? `toString(${t.sqlExpr}) AS v${i}` : `ifNull(toString(${t.sqlExpr}), '') AS v${i}`);
    const pr = present(`v${i}`, t.blankIsValue);
    mid.push(
      `countIf(${pr}) AS d${i}`,
      `uniqIf(v${i}, ${pr}) AS u${i}`,
      `topKIf(${topN}, ${TOPK_LOAD_FACTOR}, 'counts')(assumeNotNull(v${i}), ${pr}) AS k${i}`
    );
    outer.push(
      `d${i}`,
      `u${i}`,
      `arrayMap(x -> x.1, k${i}) AS tv${i}`,
      `arrayMap(x -> x.2, k${i}) AS tc${i}`,
      `arraySum(arrayMap(x -> x.3, k${i})) AS te${i}`
    );
    if (t.time) {
      mid.push(`minIf(v${i}, ${pr}) AS tmin${i}`, `maxIf(v${i}, ${pr}) AS tmax${i}`);
      outer.push(`ifNull(tmin${i}, '') AS tlo${i}`, `ifNull(tmax${i}, '') AS thi${i}`);
    }
    if (t.numeric) {
      const n = `toFloat64OrNull(v${i})`;
      const has = `(${finiteNumber(`v${i}`)})`;
      mid.push(
        `countIf(${has}) AS nn${i}`,
        `minIf(assumeNotNull(${n}), ${has}) AS lo${i}`,
        `maxIf(assumeNotNull(${n}), ${has}) AS hi${i}`,
        `quantileIf(0.5)(assumeNotNull(${n}), ${has}) AS med${i}`,
        `avgIf(assumeNotNull(${n}), ${has}) AS avg${i}`,
        `quantileIf(0.01)(assumeNotNull(${n}), ${has}) AS pl${i}`,
        `quantileIf(0.99)(assumeNotNull(${n}), ${has}) AS ph${i}`,
        `countIf(${has} AND assumeNotNull(${n}) != floor(assumeNotNull(${n}))) AS frac${i}`
      );
      outer.push(
        `nn${i}`,
        `lo${i}`,
        `hi${i}`,
        `med${i}`,
        `avg${i}`,
        `pl${i}`,
        `ph${i}`,
        `if(frac${i} = 0, 1, 0) AS int${i}`
      );
    }
  });

  return withSettings(
    [
      `SELECT ${outer.join(',\n  ')}`,
      `FROM (`,
      `  SELECT ${mid.join(',\n    ')}`,
      `  FROM (`,
      `    SELECT ${inner.join(', ')}`,
      `    FROM ${tbl}`,
      condClause,
      `  )`,
      `)`,
    ],
    budgetSettingsFragments(config, opts.budget ?? STATS_SCAN_BUDGET)
  );
}

export interface FullScanFieldStats extends FieldStats {
  /** Counts / distinct values are estimates (see the section comment). */
  approximate?: boolean;
}

export function parseFieldStatsFullScanRow(
  row: Record<string, unknown> | undefined,
  targets: FieldStatsTarget[],
  topN = 10
): FullScanFieldStats[] {
  return parseFieldStatsRow(row, targets).map((stats, i) => {
    if (!row) {
      return stats;
    }
    const out: FullScanFieldStats = { ...stats };
    // More distinct values than topK keeps = its counts may be off even when it reports no error.
    if (Number(row[`te${i}`] ?? 0) > 0 || stats.distinct > topN * TOPK_LOAD_FACTOR || stats.distinct >= UNIQ_EXACT_BELOW) {
      out.approximate = true;
    }
    return out;
  });
}

export interface FullScanResult {
  /** One entry per target; empty when the scan hit its time limit (no result at all). */
  stats: FullScanFieldStats[];
  status: ScanStatus;
}

/** Runs the full-range scan and, alongside it, the row estimate that tells complete from partial.
 *  Throws when the scan query itself fails. */
export async function fetchFieldStatsFullScan(
  config: SourceConfig,
  targets: FieldStatsTarget[],
  opts: FieldStatsFullScanOpts & { timeRange: TimeRange; signal?: AbortSignal }
): Promise<FullScanResult> {
  const budget = opts.budget ?? STATS_SCAN_BUDGET;
  if (targets.length === 0) {
    return { stats: [], status: { scanned: 0, complete: true, budget } };
  }
  const sql = buildFieldStatsFullScanQuery(config, targets, { ...opts, budget });
  const [rows, estimatedRows] = await Promise.all([
    runQueryRows({ datasourceUid: config.datasourceUid, sql, timeRange: opts.timeRange, op: 'fieldStats', signal: opts.signal }),
    estimateRows(config, opts.table, opts.conditions, opts.timeRange, opts.signal),
  ]);
  // An aggregate without GROUP BY always returns one row; none means the time limit cut it off.
  const row = rows[0];
  const status = scanCompleteness({ scanned: row ? Number(row['total'] ?? 0) : 0, timedOut: !row, estimatedRows, budget });
  let stats = row ? parseFieldStatsFullScanRow(row, targets, opts.topN) : [];
  if (stats.length > 0) {
    stats = await attachHistograms(config, targets, stats, { ...opts, budget });
  }
  return { stats, status };
}

// ── Distribution bars (R11 item 9a) ──────────────────────────────────────────────────────────────
// A second query, planned from the summary above, counts rows per bar EXACTLY (no histogram()
// approximation, so integer fields get one bar per value and the counts add up). Same rows as the
// summary: the same sample (newest `sampleSize`) or, for a scan, every row under the scan budget.

/** SQL number literal; the plan is computed here from query results, never typed by a user. */
const numLit = (n: number) => {
  if (!Number.isFinite(n)) {
    throw new Error('non-finite histogram edge');
  }
  return n < 0 ? `(${n})` : `${n}`;
};

export function buildNumericBarsQuery(
  config: SourceConfig,
  targets: Array<{ sqlExpr: string; plan: HistogramPlan }>,
  opts: { table: string; conditions: string[]; sampleSize?: number; plan?: SamplePlan; budget?: ScanBudget }
): string {
  if (targets.length === 0) {
    return '';
  }
  const tbl = tableRef(config, opts.table);
  const condClause = opts.conditions.length > 0 ? `    WHERE ${opts.conditions.join(' AND ')}` : null;
  const inner: string[] = [];
  const mid: string[] = [];
  const outer: string[] = [];
  targets.forEach((t, i) => {
    const { start, step, n } = t.plan;
    const end = start + n * step;
    const x = `x${i}`;
    inner.push(`toFloat64OrNull(toString(${t.sqlExpr})) AS ${x}`);
    // Slot 0: below the first edge, 1..n: the bars, n + 1: at / above the last edge.
    const slot = `if(${x} < ${numLit(start)}, 0, if(${x} >= ${numLit(end)}, ${n + 1}, 1 + toUInt32(least(${n - 1}, floor((${x} - ${numLit(start)}) / ${numLit(step)})))))`;
    const has = `(isNotNull(${x}) AND isFinite(assumeNotNull(${x})))`;
    mid.push(`sumMap(if(${has}, [toUInt32(${slot})], []), if(${has}, [toUInt64(1)], [])) AS m${i}`);
    outer.push(`tupleElement(m${i}, 1) AS bk${i}`, `tupleElement(m${i}, 2) AS bc${i}`);
  });
  const sampled = opts.sampleSize !== undefined;
  return withSettings(
    [
      `SELECT ${outer.join(', ')}`,
      `FROM (`,
      `  SELECT ${mid.join(', ')}`,
      `  FROM (`,
      ...(sampled
        ? buildSampleSource(config, { table: opts.table, select: inner.join(', '), conditions: opts.conditions, sampleSize: opts.sampleSize!, plan: opts.plan, indent: '    ' })
        : [`    SELECT ${inner.join(', ')}`, `    FROM ${tbl}`, condClause]),
      `  )`,
      `)`,
    ],
    sampled ? configSettingsFragments(config) : budgetSettingsFragments(config, opts.budget ?? STATS_SCAN_BUDGET)
  );
}

export function parseNumericBarsRow(
  row: Record<string, unknown> | undefined,
  plans: HistogramPlan[]
): Array<NumericHistogram | undefined> {
  return plans.map((plan, i) => {
    if (!row) {
      return undefined;
    }
    const keys = arr(row[`bk${i}`]).map(Number);
    const counts = arr(row[`bc${i}`]).map(Number);
    const slots: number[] = new Array(plan.n + 2).fill(0);
    keys.forEach((k, j) => {
      if (Number.isInteger(k) && k >= 0 && k < slots.length) {
        slots[k] += counts[j] ?? 0;
      }
    });
    return histogramFromCounts(plan, slots);
  });
}

/** Plans and counts the bars of every numeric field with values; a failed query leaves `hist`
 *  unset (the summary stays usable) unless the request was cancelled. */
async function attachHistograms<T extends FieldStats>(
  config: SourceConfig,
  targets: FieldStatsTarget[],
  stats: T[],
  opts: { table: string; conditions: string[]; sampleSize?: number; plan?: SamplePlan; budget?: ScanBudget; timeRange: TimeRange; signal?: AbortSignal }
): Promise<T[]> {
  const jobs: Array<{ index: number; sqlExpr: string; plan: HistogramPlan }> = [];
  stats.forEach((st, index) => {
    const num = st.numeric;
    if (!targets[index]?.numeric || !num || num.count <= 0) {
      return;
    }
    const plan = planHistogram({ ...num, integer: num.integer });
    if (plan) {
      jobs.push({ index, sqlExpr: targets[index].sqlExpr, plan });
    }
  });
  if (jobs.length === 0) {
    return stats;
  }
  try {
    const rows = await runQueryRows({
      datasourceUid: config.datasourceUid,
      sql: buildNumericBarsQuery(config, jobs, opts),
      timeRange: opts.timeRange,
      op: 'fieldStats',
      signal: opts.signal,
    });
    const hists = parseNumericBarsRow(
      rows[0],
      jobs.map((j) => j.plan)
    );
    jobs.forEach((j, k) => {
      const num = stats[j.index].numeric!;
      num.hist = hists[k];
    });
  } catch (e) {
    if (opts.signal?.aborted) {
      throw e;
    }
  }
  return stats;
}

/** Exact count and range of one time field over every matching record (null: time limit hit). */
export async function fetchTimeFieldExact(
  config: SourceConfig,
  target: FieldStatsTarget,
  opts: { table: string; conditions: string[]; timeRange: TimeRange; signal?: AbortSignal }
): Promise<FieldStats | null> {
  const rows = await runQueryRows({
    datasourceUid: config.datasourceUid,
    sql: buildTimeRangeStatsQuery(config, [target], opts),
    timeRange: opts.timeRange,
    op: 'fieldStats',
    signal: opts.signal,
  });
  if (!rows[0]) {
    return null;
  }
  return { ...parseFieldStatsRow(rows[0], [target])[0], exact: true };
}
