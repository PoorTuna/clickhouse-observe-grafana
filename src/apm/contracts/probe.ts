/**
 * Probe mode shared by the long-range inventories (service map D1, dependencies, databases, services).
 * Above EXACT_MAX_SECONDS an exact scan reads span attribute maps on millions of spans (24 h: 20-30 s).
 * Instead the attribute-derived facts (destination, database, normalised statement, transaction type) are
 * learned from a few short windows per `(ServiceName, SpanName)`, the whole range is counted on ordering-key
 * columns only (`ServiceName, SpanName, Timestamp`, Duration, StatusCode) and the two are combined by share.
 * Later (production): a materialized view with those facts precomputed replaces the probe.
 */
import { EXACT_MAX_SECONDS, isProbeRange, probeWindows } from './serviceMap';

export { EXACT_MAX_SECONDS, isProbeRange };

/** Probe windows of the page queries: this many windows of this many minutes, spread from the range start to its end. */
export const PAGE_PROBE_WINDOWS = 6;
export const PAGE_PROBE_MINUTES = 3;

/** The note appended to a page's source info when its numbers come from the probe. */
export const APPROXIMATE_NOTE =
  ' Long ranges are approximate: destinations and statements are learned from a few short windows, volumes are counted over the whole range.';

/** `Timestamp` predicate matching the probe windows of a range (each stretched by `marginSeconds` past its end). */
export function probeWindowsSql(rangeSeconds: number, marginSeconds = 0): string {
  const windows = probeWindows(rangeSeconds, PAGE_PROBE_WINDOWS, PAGE_PROBE_MINUTES);
  return `(${windows
    .map(
      ([a, b]) =>
        `(Timestamp >= $__fromTime + INTERVAL ${a} SECOND AND Timestamp <= $__fromTime + INTERVAL ${b + marginSeconds} SECOND)`
    )
    .join(' OR ')})`;
}
