/**
 * Pure row builders of the overview's three bottom panels (errors, dependencies, map neighbours):
 * they cut the Errors tab's, the Dependencies tab's and the service map's contracts down to a few
 * rows, so the numbers are the ones of those pages.
 */
import { DependencyRow } from '../../contracts/dependencies';
import { ErrorGroup, messageTitle } from '../../contracts/errors';
import { ErrorLogGroup } from '../../contracts/logs';
import { GraphNode, NodeKind, ServiceGraph } from '../../serviceMap/graph';

/** Rows each panel shows (Kibana's overview lists a handful). */
export const PANEL_ROWS = 5;

export type ErrorRowSource = 'span' | 'log';

export interface ErrorRow {
  key: string;
  /** Exception message head, else the type. */
  title: string;
  type: string;
  occurrences: number;
  lastSeen: number;
  source: ErrorRowSource;
  /** Span groups: the group id (error group page). */
  groupId?: string;
  /** Log groups: the sample trace and span (trace page). */
  traceId?: string;
  spanId?: string;
}

/**
 * The top error rows: span exception groups (the Errors tab's groups) plus the log errors that are
 * not already one of them (`logsOnly`, after dedupeLogErrors), most occurrences first.
 */
export function topErrorRows(groups: ErrorGroup[], logsOnly: ErrorLogGroup[], limit = PANEL_ROWS): ErrorRow[] {
  const spanRows: ErrorRow[] = groups.map((g) => ({
    key: g.groupId,
    title: messageTitle(g.message) || g.type,
    type: g.type,
    occurrences: g.occurrences,
    lastSeen: g.lastSeen,
    source: 'span',
    groupId: g.groupId,
  }));
  const logRows: ErrorRow[] = logsOnly.map((g) => ({
    key: `log/${g.type}`,
    title: messageTitle(g.message || g.type),
    type: g.type,
    occurrences: g.count,
    lastSeen: g.lastSeen,
    source: 'log',
    traceId: g.sampleTraceId || undefined,
    spanId: g.sampleSpanId || undefined,
  }));
  return [...spanRows, ...logRows]
    .sort((a, b) => b.occurrences - a.occurrences || b.lastSeen - a.lastSeen)
    .slice(0, limit);
}

/** The dependencies with the highest impact (ties: the most time spent), like the tab's default sort. */
export function topDependencies(rows: DependencyRow[], limit = PANEL_ROWS): DependencyRow[] {
  return [...rows].sort((a, b) => b.impact - a.impact || b.totalMs - a.totalMs).slice(0, limit);
}

/** The dependencies by impact (ties: the most time spent), the Dependencies tab's default order. */
export function byImpact(rows: DependencyRow[]): DependencyRow[] {
  return [...rows].sort((a, b) => b.impact - a.impact || b.totalMs - a.totalMs);
}

/** Rows per page of the errors and dependencies tables (Kibana's overview pages by 5). */
export const TABLE_PAGE_SIZE = 5;

export type SortDirection = 'asc' | 'desc';
export interface TableSort<K extends string> {
  key: K;
  direction: SortDirection;
}

/** A new column sorts most first; the same column again flips the direction. */
export function nextSort<K extends string>(current: TableSort<K>, key: K): TableSort<K> {
  if (current.key !== key) {
    return { key, direction: 'desc' };
  }
  return { key, direction: current.direction === 'desc' ? 'asc' : 'desc' };
}

/** Stable sort on a numeric column; null values go last whatever the direction. */
export function sortRows<T>(rows: T[], pick: (row: T) => number | null, direction: SortDirection): T[] {
  const sign = direction === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = pick(a);
    const y = pick(b);
    if (x === y) {
      return 0;
    }
    if (x === null) {
      return 1;
    }
    if (y === null) {
      return -1;
    }
    return x > y ? sign : -sign;
  });
}

/** The name search of the errors table: case-insensitive on the message and the type; blank keeps all. */
export function searchErrorRows(rows: ErrorRow[], query: string): ErrorRow[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return rows;
  }
  return rows.filter((r) => r.title.toLowerCase().includes(q) || r.type.toLowerCase().includes(q));
}

export interface Page<T> {
  rows: T[];
  /** 1-based, clamped into 1..pages. */
  page: number;
  pages: number;
}

export function pageOf<T>(rows: T[], page: number, size = TABLE_PAGE_SIZE): Page<T> {
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const at = Math.min(Math.max(1, page), pages);
  return { rows: rows.slice((at - 1) * size, at * size), page: at, pages };
}

export interface Neighbour {
  id: string;
  name: string;
  kind: NodeKind;
  calls: number;
  failureRate: number | null;
  latencyMs: number | null;
}

export interface Neighbours {
  /** Who calls the service. */
  upstream: Neighbour[];
  /** What the service calls. */
  downstream: Neighbour[];
}

/** The one-hop neighbours of `service` in a (full or focused) graph; empty when it is not in it. */
export function mapNeighbours(graph: ServiceGraph, service: string, limit = PANEL_ROWS): Neighbours {
  const self = graph.nodes.find((n) => n.name === service && n.kind === 'service');
  const none: Neighbours = { upstream: [], downstream: [] };
  if (!self) {
    return none;
  }
  const byId = new Map(graph.nodes.map((n) => [n.id, n] as const));
  const upstream: Neighbour[] = [];
  const downstream: Neighbour[] = [];
  for (const e of graph.edges) {
    if (e.source === e.target) {
      continue;
    }
    const forward: Stat = e.bidirectional && e.forward ? e.forward : e;
    if (e.source === self.id) {
      pushNeighbour(downstream, byId.get(e.target), forward);
      if (e.bidirectional && e.reverse) {
        pushNeighbour(upstream, byId.get(e.target), e.reverse);
      }
    } else if (e.target === self.id) {
      pushNeighbour(upstream, byId.get(e.source), forward);
      if (e.bidirectional && e.reverse) {
        pushNeighbour(downstream, byId.get(e.source), e.reverse);
      }
    }
  }
  const byCalls = (a: Neighbour, b: Neighbour) => b.calls - a.calls || a.name.localeCompare(b.name);
  return { upstream: upstream.sort(byCalls).slice(0, limit), downstream: downstream.sort(byCalls).slice(0, limit) };
}

type Stat = { calls: number; failed: number; latencyMs: number | null };

function pushNeighbour(list: Neighbour[], node: GraphNode | undefined, stat: Stat) {
  if (node) {
    list.push({
      id: node.id,
      name: node.name,
      kind: node.kind,
      calls: stat.calls,
      failureRate: stat.calls > 0 ? stat.failed / stat.calls : null,
      latencyMs: stat.latencyMs,
    });
  }
}
