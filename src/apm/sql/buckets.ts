/**
 * Bucket sizes (DC-SHARED-01, Kibana's getBucketSize): about `target` buckets over the range,
 * rounded up to a calendar-friendly step. Tables use 20 buckets for sparklines, charts 100.
 */
const STEPS = [10, 30, 60, 300, 600, 900, 1800, 3600, 3 * 3600, 6 * 3600, 12 * 3600, 86400];

export const SPARKLINE_BUCKETS = 20;
export const CHART_BUCKETS = 100;

export function bucketSeconds(rangeSeconds: number, target: number): number {
  const raw = rangeSeconds / Math.max(1, target);
  return STEPS.find((s) => s >= raw) ?? STEPS[STEPS.length - 1];
}

/** Range length of a Grafana TimeRange, in seconds (at least 1). */
export function rangeSecondsOf(range: { from: { valueOf(): number }; to: { valueOf(): number } }): number {
  return Math.max(1, Math.round((range.to.valueOf() - range.from.valueOf()) / 1000));
}
