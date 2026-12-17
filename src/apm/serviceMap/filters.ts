/**
 * Service map filter panel (parity item 18, LIC-04/LIC-05): pure, client-side filtering of the fetched
 * graph (no new query), then Kibana's "Max visible" cap. Filters live in URL keys (constants.ts APM_URL).
 *
 * Decision on connectors: a node the filters hide is hidden, never drawn faded. Fading a filtered-out
 * neighbour would contradict the kind toggles (a database unticked must disappear) and the "Showing N of M"
 * count; an edge stays only when both its ends are visible.
 */
import { APM_URL } from '../constants';
import type { ApmUrlKey } from '../state/useApmSearch';
import { GraphNode, ServiceGraph } from './graph';
import { GROUP_ID_PREFIX, rewriteEdges, weightedLatency } from './group';
import { HealthLevel, healthOf } from './flow/style';

export const FILTER_KINDS = ['service', 'database', 'messaging', 'external'] as const;
export type FilterKind = (typeof FILTER_KINDS)[number];
export const FILTER_KIND_LABELS: Record<FilterKind, string> = {
  service: 'Services',
  database: 'Databases',
  messaging: 'Messaging',
  external: 'External',
};

/** healthy = no failures; warning = some failures or 1 % or more; critical = 5 % or more (the map's health levels). */
export const FILTER_HEALTH = ['healthy', 'warning', 'critical'] as const;
export type FilterHealth = (typeof FILTER_HEALTH)[number];
export const FILTER_HEALTH_LABELS: Record<FilterHealth, string> = {
  healthy: 'Healthy',
  warning: 'Warning',
  critical: 'Critical',
};
const HEALTH_GROUP: Record<HealthLevel, FilterHealth> = {
  ok: 'healthy',
  warn: 'warning',
  degraded: 'warning',
  critical: 'critical',
};

export const DEFAULT_MAX_VISIBLE = 50;
export const MAX_VISIBLE_ALL = 'all';
/** The one group node that stands for the dependencies beyond the cap. */
export const MORE_DEPENDENCIES_ID = `${GROUP_ID_PREFIX}more`;
const LIST_SEP = ',';

export interface MapFilters {
  /** Empty = every kind. */
  kinds: FilterKind[];
  /** Empty = every health. */
  health: FilterHealth[];
  alertsOnly: boolean;
  /** Empty = every service. Otherwise the selected services and the dependencies they call. */
  services: string[];
  /** Name contains (case-insensitive). */
  text: string;
  /** Null = no cap. */
  maxVisible: number | null;
}

export interface FilterContext {
  /** Firing alerts by service name. */
  alertCounts: ReadonlyMap<string, number>;
  /** The user clicked "N more dependencies": draw the dependencies the cap cut. */
  showHiddenDependencies?: boolean;
}

export interface FilterResult {
  graph: ServiceGraph;
  /** Nodes of the graph before filtering / really drawn (the "more dependencies" group is not counted). */
  total: number;
  shown: number;
  /** Nodes the cap cut: services dropped and dependencies grouped (0 once revealed). */
  cut: number;
  /** Dependencies the cap grouped into the "N more dependencies" node. */
  groupedDependencies: number;
}

export function applyMapFilters(graph: ServiceGraph, f: MapFilters, ctx: FilterContext): FilterResult {
  const visible = filterNodes(graph, f, ctx);
  const ids = new Set(visible.map((n) => n.id));
  const edges = graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target));
  const capped = capNodes({ nodes: visible, edges }, f.maxVisible, ctx.showHiddenDependencies === true);
  const shown = capped.graph.nodes.filter((n) => n.id !== MORE_DEPENDENCIES_ID).length;
  return {
    graph: capped.graph,
    total: graph.nodes.length,
    shown,
    cut: visible.length - shown,
    groupedDependencies: capped.grouped,
  };
}

/** True when any filter narrows the map (the cap is a separate control). */
export function hasFilters(f: MapFilters): boolean {
  return f.kinds.length > 0 || f.health.length > 0 || f.alertsOnly || f.services.length > 0 || f.text.trim() !== '';
}

/** Filters from the URL (`get` reads one APM key); unknown values are ignored. */
export function filtersFromUrl(get: (key: ApmUrlKey) => string | null | undefined): MapFilters {
  const max = get(APM_URL.mapMaxVisible);
  const n = Number(max);
  return {
    kinds: listOf(get(APM_URL.mapKinds)).filter((k): k is FilterKind => isOneOf(FILTER_KINDS, k)),
    health: listOf(get(APM_URL.mapHealth)).filter((h): h is FilterHealth => isOneOf(FILTER_HEALTH, h)),
    alertsOnly: get(APM_URL.mapAlertsOnly) === 'true',
    services: listOf(get(APM_URL.mapServices)),
    text: get(APM_URL.mapText) ?? '',
    maxVisible: max === MAX_VISIBLE_ALL ? null : Number.isInteger(n) && n > 0 ? n : DEFAULT_MAX_VISIBLE,
  };
}

/** URL keys of a filters value; a default value maps to `undefined` (the key is removed). */
export function filtersToUrl(f: MapFilters): Record<string, string | undefined> {
  return {
    [APM_URL.mapKinds]: listToUrl(f.kinds, FILTER_KINDS.length),
    [APM_URL.mapHealth]: listToUrl(f.health, FILTER_HEALTH.length),
    [APM_URL.mapAlertsOnly]: f.alertsOnly ? 'true' : undefined,
    [APM_URL.mapServices]: listToUrl(f.services),
    [APM_URL.mapText]: f.text === '' ? undefined : f.text,
    [APM_URL.mapMaxVisible]:
      f.maxVisible === null ? MAX_VISIBLE_ALL : f.maxVisible === DEFAULT_MAX_VISIBLE ? undefined : String(f.maxVisible),
  };
}

/** Stable text of a filters value: a change of it re-lays-out the map (and closes revealed dependencies). */
export function filtersKey(f: MapFilters): string {
  return JSON.stringify(f);
}

/**
 * Whether a new node set differs enough from the drawn one to refit the view: more than half of the
 * larger set is not shared. Smaller changes keep the view where the user left it.
 */
export function nodeSetChangedALot(previous: ReadonlySet<string>, next: ReadonlySet<string>): boolean {
  let shared = 0;
  next.forEach((id) => previous.has(id) && shared++);
  return shared * 2 < Math.max(previous.size, next.size);
}

function listToUrl(items: string[], all?: number): string | undefined {
  // Every option ticked is the same as no restriction.
  return items.length === 0 || items.length === all ? undefined : items.join(LIST_SEP);
}

function listOf(value: string | null | undefined): string[] {
  return value ? value.split(LIST_SEP).filter((v) => v !== '') : [];
}

function isOneOf<T extends string>(options: readonly T[], value: string): value is T {
  return (options as readonly string[]).includes(value);
}

function kindOf(node: GraphNode): FilterKind {
  switch (node.kind) {
    case 'service':
      return 'service';
    case 'db':
      return 'database';
    case 'messaging':
      return 'messaging';
    default:
      return 'external';
  }
}

function filterNodes(graph: ServiceGraph, f: MapFilters, ctx: FilterContext): GraphNode[] {
  const reachable = f.services.length > 0 ? selectedAndTheirDependencies(graph, f.services) : undefined;
  const text = f.text.trim().toLowerCase();
  return graph.nodes.filter(
    (n) =>
      (f.kinds.length === 0 || f.kinds.includes(kindOf(n))) &&
      (f.health.length === 0 || f.health.includes(HEALTH_GROUP[healthOf(n.calls, n.failed)])) &&
      (!f.alertsOnly || (n.kind === 'service' && (ctx.alertCounts.get(n.name) ?? 0) > 0)) &&
      (reachable === undefined || reachable.has(n.id)) &&
      (text === '' || [n.name, ...(n.members ?? [])].some((name) => name.toLowerCase().includes(text)))
  );
}

/** The selected services, and the dependencies they call (a dependency of nobody selected is out). */
function selectedAndTheirDependencies(graph: ServiceGraph, services: string[]): Set<string> {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const keep = new Set(graph.nodes.filter((n) => n.kind === 'service' && services.includes(n.name)).map((n) => n.id));
  for (const e of graph.edges) {
    const target = byId.get(e.target);
    if (keep.has(e.source) && target && target.kind !== 'service') {
      keep.add(target.id);
    }
  }
  return keep;
}

/**
 * Keeps the `max` most-called nodes. Services beyond it are dropped; dependencies beyond it become one
 * group node "N more dependencies" (edges summed per caller), or are all drawn once revealed.
 */
function capNodes(graph: ServiceGraph, max: number | null, reveal: boolean): { graph: ServiceGraph; grouped: number } {
  if (max === null || graph.nodes.length <= max) {
    return { graph, grouped: 0 };
  }
  // Rank by traffic in either direction: an entry service (load generator, browser) receives no calls but sends many.
  const sent = new Map<string, number>();
  graph.edges.forEach((e) => sent.set(e.source, (sent.get(e.source) ?? 0) + e.calls));
  const traffic = (n: ServiceGraph['nodes'][number]) => Math.max(n.calls, sent.get(n.id) ?? 0);
  const ranked = [...graph.nodes].sort((a, b) => traffic(b) - traffic(a) || a.name.localeCompare(b.name));
  const kept = new Set(ranked.slice(0, max).map((n) => n.id));
  const cutDependencies = ranked.slice(max).filter((n) => n.kind !== 'service');
  if (reveal) {
    cutDependencies.forEach((n) => kept.add(n.id));
    return { graph: restrictTo(graph, kept), grouped: 0 };
  }
  const restricted = restrictTo(graph, kept);
  if (cutDependencies.length === 0) {
    return { graph: restricted, grouped: 0 };
  }
  const group = moreDependenciesNode(cutDependencies);
  const replaced = new Map(cutDependencies.map((n) => [n.id, group.id]));
  const toGroup = graph.edges.filter((e) => kept.has(e.source) && replaced.has(e.target));
  return {
    graph: { nodes: [...restricted.nodes, group], edges: [...restricted.edges, ...rewriteEdges(toGroup, replaced)] },
    grouped: cutDependencies.length,
  };
}

function restrictTo(graph: ServiceGraph, ids: ReadonlySet<string>): ServiceGraph {
  return {
    nodes: graph.nodes.filter((n) => ids.has(n.id)),
    edges: graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target)),
  };
}

function moreDependenciesNode(members: GraphNode[]): GraphNode {
  return {
    id: MORE_DEPENDENCIES_ID,
    name: `${members.length} more ${members.length === 1 ? 'dependency' : 'dependencies'}`,
    kind: 'group',
    calls: members.reduce((s, m) => s + m.calls, 0),
    failed: members.reduce((s, m) => s + m.failed, 0),
    latencyMs: weightedLatency(members),
    members: members.map((m) => m.name).sort(),
  };
}
