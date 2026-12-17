/** DC-WF-02 step 10: the critical path (port of Kibana's getCriticalPath), in microseconds. */
import { WaterfallRow } from './tree';

export interface PathSegment {
  id: string;
  offset: number;
  duration: number;
  self: boolean;
}

/** A parent gap before a child shorter than this is not drawn as self time (1 ms). */
const MIN_SELF_GAP_US = 1000;

/** Segments per row id; rows absent from the map are not on the critical path. */
export function criticalPath(rows: WaterfallRow[]): Map<string, PathSegment[]> {
  const root = rows[0];
  if (!root) {
    return new Map();
  }
  const byId = new Map(rows.map((r) => [r.id, r]));
  const segments: PathSegment[] = [];
  const ends = new Map<string, number>();
  const start = root.offset + root.skew;
  walk(root, start, effectiveEnd(root, byId, ends), byId, ends, segments);
  const grouped = new Map<string, PathSegment[]>();
  for (const s of segments) {
    grouped.set(s.id, [...(grouped.get(s.id) ?? []), s]);
  }
  return grouped;
}

/**
 * Where a span really ends: its own end, or later when a descendant outlives it (async work, a
 * consumer, a clock-skewed child). Kibana's port drops those children; the real intervals keep them.
 */
function effectiveEnd(item: WaterfallRow, byId: Map<string, WaterfallRow>, memo: Map<string, number>): number {
  const known = memo.get(item.id);
  if (known !== undefined) {
    return known;
  }
  let end = item.offset + item.skew + item.durationUs;
  for (const id of item.childIds) {
    const kid = byId.get(id);
    if (kid) {
      end = Math.max(end, effectiveEnd(kid, byId, memo));
    }
  }
  memo.set(item.id, end);
  return end;
}

function walk(
  item: WaterfallRow,
  start: number,
  end: number,
  byId: Map<string, WaterfallRow>,
  ends: Map<string, number>,
  out: PathSegment[]
): void {
  out.push({ id: item.id, offset: start, duration: end - start, self: false });
  const kids = item.childIds.map((id) => byId.get(id)).filter((r): r is WaterfallRow => r !== undefined);
  if (kids.length === 0) {
    out.push({ id: item.id, offset: start, duration: end - start, self: true });
    return;
  }
  const latestFirst = [...kids].sort((a, b) => effectiveEnd(b, byId, ends) - effectiveEnd(a, byId, ends));
  let cursor = end;
  for (const k of latestFirst) {
    const ks = Math.max(k.offset + k.skew, start);
    const ke = effectiveEnd(k, byId, ends);
    const kEnd = Math.min(ke, cursor);
    if (ks >= cursor || kEnd < start || ke > cursor) {
      continue;
    }
    if (kEnd < cursor - MIN_SELF_GAP_US) {
      out.push({ id: item.id, offset: kEnd, duration: cursor - kEnd, self: true });
    }
    walk(k, ks, ke, byId, ends, out);
    cursor = ks;
  }
  if (cursor > start) {
    out.push({ id: item.id, offset: start, duration: cursor - start, self: true });
  }
}
