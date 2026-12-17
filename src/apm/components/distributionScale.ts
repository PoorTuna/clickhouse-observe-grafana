/**
 * Geometry of the latency distribution (DC-TXN-01): bins are log-spaced in latency, so the chart's
 * x axis is the bin index; positions inside a bin interpolate on the log scale. Pure, tested.
 */
import { DistributionBin } from '../contracts/transaction';

/** Position (0..bins.length) of a latency on the bin axis; the open last bin answers its centre. */
export function positionOfMs(bins: DistributionBin[], ms: number): number {
  if (bins.length === 0) {
    return 0;
  }
  let index = bins.findIndex((b) => ms >= b.fromMs && ms < b.toMs);
  if (index < 0) {
    index = ms < bins[0].fromMs ? 0 : bins.length - 1;
  }
  return index + fractionIn(bins[index], ms);
}

/** Latency at a bin-axis position (inverse of `positionOfMs`). */
export function msAtPosition(bins: DistributionBin[], position: number): number {
  if (bins.length === 0) {
    return 0;
  }
  const clamped = Math.min(Math.max(position, 0), bins.length);
  const index = Math.min(Math.floor(clamped), bins.length - 1);
  const frac = clamped - index;
  const bin = bins[index];
  if (!Number.isFinite(bin.toMs)) {
    return bin.fromMs;
  }
  if (bin.fromMs <= 0) {
    return bin.toMs * frac;
  }
  return bin.fromMs * Math.pow(bin.toMs / bin.fromMs, frac);
}

/** Bounds of a drag between two axis positions as whole microseconds (Kibana's sampleRangeFrom / To). */
export function selectionMicros(bins: DistributionBin[], a: number, b: number): { fromUs: number; toUs: number } {
  const [lo, hi] = a <= b ? [a, b] : [b, a];
  return { fromUs: Math.floor(msAtPosition(bins, lo) * 1000), toUs: Math.ceil(msAtPosition(bins, hi) * 1000) };
}

/** Y position of a count on the log scale (zero counts sit on the floor). */
export function logY(count: number, max: number): number {
  const top = Math.log10(niceMax(max));
  const floor = Math.log10(0.5);
  return (Math.log10(Math.max(count, 0.5)) - floor) / (top - floor);
}

/** The y domain's upper bound: the next power of ten at or above the biggest count. */
export function niceMax(max: number): number {
  return Math.pow(10, Math.max(1, Math.ceil(Math.log10(Math.max(1, max)))));
}

function fractionIn(bin: DistributionBin, ms: number): number {
  if (!Number.isFinite(bin.toMs)) {
    return 0.5;
  }
  if (bin.fromMs <= 0) {
    return Math.min(1, Math.max(0, ms / bin.toMs));
  }
  return Math.min(1, Math.max(0, Math.log(ms / bin.fromMs) / Math.log(bin.toMs / bin.fromMs)));
}
