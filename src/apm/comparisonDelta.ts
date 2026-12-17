/** Comparison in tables: the previous-period delta shown next to a value, and the previous series put on this range. */

/** A change smaller than this (rounded to whole percent) reads "0 %" and is never coloured. */
const DELTA_NEUTRAL_PERCENT = 0.5;
const MS_PER_SECOND = 1000;

/** Relative change from `previous` to `current` in percent; null when either is missing or `previous` is 0. */
export function deltaPercent(current: number | null | undefined, previous: number | null | undefined): number | null {
  if (current === null || current === undefined || previous === null || previous === undefined || !previous) {
    return null;
  }
  return ((current - previous) / Math.abs(previous)) * 100;
}

/** "+12 %", "-3 %" or "0 %". */
export function formatDelta(percent: number): string {
  const rounded = Math.round(percent);
  return `${rounded > 0 ? '+' : ''}${rounded} %`;
}

/** Worse = grew where bigger is bad (latency, failed rate); metrics with no good direction pass `higherIsWorse` undefined. */
export function isWorse(percent: number, higherIsWorse: boolean | undefined): boolean {
  return higherIsWorse === true && percent >= DELTA_NEUTRAL_PERCENT;
}

/** The previous period's points moved forward by `seconds`, onto the current range's time axis. */
export function shiftPoints<T extends { time: number }>(points: T[] | undefined, seconds: number): T[] {
  return (points ?? []).map((p) => ({ ...p, time: p.time + seconds * MS_PER_SECOND }));
}

type Series = { times: number[]; values: Array<number | null> };

/** The `compare` prop of Spark: undefined unless comparison is on and the previous period has points. */
export function compareSeries<T extends { time: number }>(
  previous: T[] | undefined,
  seconds: number,
  pick: (p: T) => number | null
): Series | undefined {
  if (seconds <= 0 || !previous || previous.length === 0) {
    return undefined;
  }
  const shifted = shiftPoints(previous, seconds);
  return { times: shifted.map((p) => p.time), values: shifted.map(pick) };
}
