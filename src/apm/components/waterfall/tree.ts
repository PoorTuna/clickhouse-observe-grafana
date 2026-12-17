/**
 * DC-WF-02 (docs/spec/apm/contracts/waterfall-errors.md): trace items -> ordered rows with offsets,
 * clock-skew correction, orphan handling and the error markers. Pure functions, no React.
 */
import { TraceError, TraceItem } from '../../contracts/trace';

export type TraceState = 'full' | 'partial' | 'missingEntry' | 'empty';

export interface WaterfallRow extends TraceItem {
  depth: number;
  /** Microseconds from the root start. */
  offset: number;
  /** Clock-skew correction in microseconds (child centred in its parent when it starts early). */
  skew: number;
  isOrphan: boolean;
  /** Number of descendants (the badge on the toggle). */
  descendants: number;
  /** Direct children, in start order. */
  childIds: string[];
}

export interface ErrorMark {
  spanId: string;
  /** Microseconds on the axis (offset + skew of the span the error belongs to). */
  at: number;
  error: TraceError;
}

export interface Waterfall {
  state: TraceState;
  rows: WaterfallRow[];
  /** Axis length in microseconds: the end of the last item, not the root's duration. */
  axisUs: number;
  rootId: string | undefined;
  services: string[];
  marks: ErrorMark[];
}

const EMPTY: Waterfall = { state: 'empty', rows: [], axisUs: 0, rootId: undefined, services: [], marks: [] };

/** Builds the waterfall; `entryId` (a transaction the host is about) keeps only its subtree plus orphans. */
export function buildWaterfall(items: TraceItem[], errors: TraceError[] = [], entryId?: string): Waterfall {
  if (items.length === 0) {
    return EMPTY;
  }
  const ids = new Set(items.map((i) => i.id));
  const parentless = items.filter((i) => !i.parentId);
  const orphans = items.filter((i) => i.parentId && !ids.has(i.parentId));
  // Several parentless items (browser document loads): the earliest is the root, the rest hang under it like orphans.
  const firstRoot = [...parentless].sort((a, b) => a.timestampUs - b.timestampUs)[0];
  const entry = entryId ? items.find((i) => i.id === entryId) : undefined;
  const root = entry ?? firstRoot ?? [...orphans].sort((a, b) => a.timestampUs - b.timestampUs)[0] ?? items[0];
  const extraRoots = parentless.filter((i) => i.id !== root.id);
  const detached = new Set([...orphans, ...extraRoots].filter((i) => i.id !== root.id).map((i) => i.id));

  const children = new Map<string, TraceItem[]>();
  for (const item of items) {
    const parent = detached.has(item.id) ? root.id : item.parentId;
    if (!parent || item.id === root.id) {
      continue;
    }
    children.set(parent, [...(children.get(parent) ?? []), item]);
  }
  for (const list of children.values()) {
    list.sort((a, b) => a.timestampUs - b.timestampUs);
  }

  const rows: WaterfallRow[] = [];
  visit(root, 0, children, detached, new Set(), rows, root.timestampUs);
  applySkew(rows);
  const axisUs = Math.max(0, ...rows.map((r) => Math.max(0, r.offset + r.skew) + r.durationUs));
  const state: TraceState = entryId && !entry ? 'missingEntry' : orphans.length > 0 || extraRoots.length > 0 || !firstRoot ? 'partial' : 'full';
  const services = Array.from(new Set(rows.map((r) => r.service)));
  return { state, rows, axisUs, rootId: root.id, services, marks: errorMarks(rows, errors) };
}

/** Depth-first, siblings by start time; a span seen twice (cycle) is skipped. Returns the descendant count. */
function visit(
  item: TraceItem,
  depth: number,
  children: Map<string, TraceItem[]>,
  detached: Set<string>,
  seen: Set<string>,
  out: WaterfallRow[],
  rootStart: number
): number {
  if (seen.has(item.id)) {
    return 0;
  }
  seen.add(item.id);
  const row: WaterfallRow = {
    ...item,
    depth,
    offset: item.timestampUs - rootStart,
    skew: 0,
    isOrphan: detached.has(item.id),
    descendants: 0,
    childIds: [],
  };
  out.push(row);
  let total = 0;
  for (const child of children.get(item.id) ?? []) {
    if (seen.has(child.id)) {
      continue;
    }
    const n = visit(child, depth + 1, children, detached, seen, out, rootStart);
    row.childIds.push(child.id);
    total += 1 + n;
  }
  row.descendants = total;
  return total;
}

/** Kibana: a child that starts before its parent is shifted to sit centred inside it. */
function applySkew(rows: WaterfallRow[]): void {
  const byId = new Map(rows.map((r) => [r.id, r]));
  // Rows are in preorder, so a parent is always corrected before its children.
  for (const parent of rows) {
    for (const id of parent.childIds) {
      const row = byId.get(id)!;
      const gap = parent.offset + parent.skew - row.offset;
      row.skew = gap > 0 ? gap + Math.max(parent.durationUs - row.durationUs, 0) / 2 : 0;
    }
  }
}

function errorMarks(rows: WaterfallRow[], errors: TraceError[]): ErrorMark[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const root = rows[0];
  const marks: ErrorMark[] = [];
  for (const error of errors) {
    const row = byId.get(error.spanId);
    if (row && root) {
      marks.push({ spanId: row.id, at: Math.max(error.timestampUs - root.timestampUs, 0) + row.skew, error });
    }
  }
  return marks;
}

/** Visible rows after folds: a row is hidden when any ancestor is collapsed. */
export function visibleRows(rows: WaterfallRow[], collapsed: ReadonlySet<string>): WaterfallRow[] {
  const out: WaterfallRow[] = [];
  let hideBelow = Infinity;
  for (const row of rows) {
    if (row.depth > hideBelow) {
      continue;
    }
    hideBelow = Infinity;
    out.push(row);
    if (collapsed.has(row.id) && row.childIds.length > 0) {
      hideBelow = row.depth;
    }
  }
  return out;
}

/** Ids of the rows that have children (what "fold all" collapses). */
export function foldableIds(rows: WaterfallRow[]): string[] {
  return rows.filter((r) => r.childIds.length > 0).map((r) => r.id);
}

/** Tolerance (microseconds) before a child counts as outliving its parent (clock rounding). */
const ASYNC_TOLERANCE_US = 1000;

/** Ids of the spans that end after their parent ends (async work: a consumer, a fire-and-forget call). */
export function asyncSpanIds(rows: WaterfallRow[]): Set<string> {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const endOf = (r: WaterfallRow) => r.offset + r.skew + r.durationUs;
  const out = new Set<string>();
  for (const parent of rows) {
    for (const id of parent.childIds) {
      const child = byId.get(id);
      if (child && endOf(child) > endOf(parent) + ASYNC_TOLERANCE_US) {
        out.add(id);
      }
    }
  }
  return out;
}

/** The ids from a row's parent up to the root (opened when a row is focused or selected). */
export function ancestorsOf(rows: WaterfallRow[], id: string): string[] {
  const parentOf = new Map<string, string>();
  for (const r of rows) {
    for (const c of r.childIds) {
      parentOf.set(c, r.id);
    }
  }
  const out: string[] = [];
  for (let p = parentOf.get(id); p; p = parentOf.get(p)) {
    out.push(p);
  }
  return out;
}
