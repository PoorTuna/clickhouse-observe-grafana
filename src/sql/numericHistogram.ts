/**
 * Distribution of a numeric field for the Field statistics tab (R11 item 9a).
 *
 * Two steps, both pure: `planHistogram` picks the bars from the field's summary (min / max /
 * 1st and 99th percentile / integer?), the stats query then counts rows per bar EXACTLY
 * (fieldStats.ts: buildNumericBarsQuery), and `histogramFromCounts` labels the result.
 * - "nice" bar edges (1, 2, 2.5, 5 x 10^k) with about 6-15 bars;
 * - integer fields get integer-aligned bars (one bar per value while the range is small);
 * - a long tail does not squash the bulk: when the max (or min) lies far outside the
 *   1st-99th percentile range, the range is clipped there and an open-ended "< x" / ">= y" bar
 *   carries what lies beyond;
 * - one distinct value gives `single` (no chart), no values gives no plan.
 */

export interface HistogramSummary {
  min: number;
  max: number;
  /** 1st and 99th percentile (without them nothing is clipped). */
  p01?: number;
  p99?: number;
  /** Every value is a whole number. */
  integer?: boolean;
  /** Values with a number. */
  count: number;
}

export interface HistogramPlan {
  integer: boolean;
  step: number;
  /** Lower edge of the first regular bar. */
  start: number;
  /** Regular bars (edges start, start + step, ... start + n * step). */
  n: number;
  clipLow: boolean;
  clipHigh: boolean;
}

export interface HistogramBar {
  from: number;
  /** Exclusive upper edge (integers: the bar holds from .. to - 1). */
  to: number;
  count: number;
  /** Tooltip / aria label, e.g. "10 - 20" or "< 5". */
  label: string;
  open?: 'low' | 'high';
}

export interface NumericHistogram {
  bars: HistogramBar[];
  integer: boolean;
  step: number;
  /** Axis ticks: position as a fraction of the bar row width, and its text. */
  ticks: Array<{ pos: number; text: string }>;
}

/** Target bar count; the nice step rounds it to between ~6 and this. */
export const HISTOGRAM_TARGET_BARS = 15;
const MAX_BARS = 60;
/** A tail further than this many (p99 - p01) spreads beyond the percentile is clipped. */
const CLIP_SPREADS = 3;

export function niceStep(raw: number, integer: boolean): number {
  if (!(raw > 0) || !Number.isFinite(raw)) {
    return 1;
  }
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / mag;
  let step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
  if (integer) {
    step = Math.max(1, step);
    if (!Number.isInteger(step)) {
      step = Math.round(step * 2); // 2.5 -> 5 (a whole-number step)
    }
  }
  return step;
}

/** Strip binary noise from computed edges (0.1 * 3 = 0.30000000000000004). */
const clean = (x: number) => Number(x.toPrecision(12));

export function formatNumber(n: number, step: number): string {
  const decimals = step >= 1 ? 0 : Math.min(6, Math.ceil(-Math.log10(step) - 1e-9));
  return n.toLocaleString(undefined, { maximumFractionDigits: Math.max(decimals, 0) });
}

/** The bars for a field, or null when there is nothing to chart (no values, or a single value). */
export function planHistogram(s: HistogramSummary): HistogramPlan | null {
  const { min, max } = s;
  const integer = !!s.integer;
  if (!(s.count > 0) || !Number.isFinite(min) || !Number.isFinite(max) || min === max) {
    return null;
  }
  let lo = min;
  let hi = max;
  let clipLow = false;
  let clipHigh = false;
  if (s.p01 !== undefined && s.p99 !== undefined && s.p99 > s.p01) {
    const spread = s.p99 - s.p01;
    if (max - s.p99 > CLIP_SPREADS * spread) {
      hi = s.p99;
      clipHigh = true;
    }
    if (s.p01 - min > CLIP_SPREADS * spread) {
      lo = s.p01;
      clipLow = true;
    }
  }
  const layout = (step: number) => {
    const start = clean(Math.floor(lo / step) * step);
    let end = clean(integer ? (Math.floor(hi / step) + 1) * step : Math.ceil(hi / step) * step);
    if (end <= start) {
      end = clean(start + step);
    }
    return { start, n: Math.max(1, Math.round((end - start) / step)) };
  };
  let step = niceStep((hi - lo) / HISTOGRAM_TARGET_BARS, integer);
  if (integer && hi - lo + 1 <= HISTOGRAM_TARGET_BARS + 5) {
    step = 1; // few integers: one bar per value
  }
  let { start, n } = layout(step);
  if (n > MAX_BARS) {
    step = niceStep((hi - lo) / MAX_BARS, integer);
    ({ start, n } = layout(step));
  }
  return { integer, step, start, n, clipLow, clipHigh };
}

/**
 * Labelled bars from the per-slot counts the bars query returns: slot 0 = below `start`,
 * 1..n = the bars, n + 1 = at or above the last edge.
 */
export function histogramFromCounts(plan: HistogramPlan, slots: number[]): NumericHistogram {
  const { integer, step, start, n, clipLow, clipHigh } = plan;
  const c = (i: number) => Math.max(0, Number(slots[i] ?? 0));
  const end = clean(start + n * step);
  const perValue = integer && step === 1;
  const label = (from: number, to: number) =>
    integer
      ? perValue
        ? formatNumber(from, step)
        : `${formatNumber(from, step)} - ${formatNumber(to - 1, step)}`
      : `${formatNumber(from, step)} - ${formatNumber(to, step)}`;
  const bars: HistogramBar[] = [];
  if (clipLow && c(0) > 0) {
    bars.push({ from: -Infinity, to: start, count: c(0), label: `< ${formatNumber(start, step)}`, open: 'low' });
  }
  const offset = bars.length;
  for (let b = 0; b < n; b++) {
    const from = clean(start + b * step);
    const to = clean(start + (b + 1) * step);
    // Without clipping nothing lies outside; anything that does is folded into the end bars.
    const extra = (b === 0 && !clipLow ? c(0) : 0) + (b === n - 1 && !clipHigh ? c(n + 1) : 0);
    bars.push({ from, to, count: c(b + 1) + extra, label: label(from, to) });
  }
  if (clipHigh && c(n + 1) > 0) {
    bars.push({ from: end, to: Infinity, count: c(n + 1), label: `\u2265 ${formatNumber(end, step)}`, open: 'high' });
  }
  // Ticks: edges (one bar per integer: the value) at about 5 evenly spaced positions.
  const ticks: Array<{ pos: number; text: string }> = [];
  const every = Math.max(1, Math.ceil(n / Math.min(n, 5)));
  for (let b = 0; b < n; b += every) {
    ticks.push({
      pos: (b + offset + (perValue ? 0.5 : 0)) / bars.length,
      text: formatNumber(clean(start + b * step), step),
    });
  }
  if (!perValue) {
    ticks.push({ pos: (n + offset) / bars.length, text: formatNumber(end, step) });
  }
  return { bars, integer, step, ticks };
}
