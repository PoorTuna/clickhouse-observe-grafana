/**
 * Service map "Hide" (LIC-03): nodes the user hid from the popover. Pure helpers over the graph: the
 * hidden ids live in the URL (APM_URL.mapHidden) so a shared link shows the same map; the map lists
 * them and restores them one by one.
 */
import { ServiceGraph } from './graph';

const LIST_SEP = ',';

/** Ids from the URL value; empty and repeated entries are dropped. */
export function hiddenFromUrl(value: string | null | undefined): string[] {
  if (!value) {
    return [];
  }
  const ids = value
    .split(LIST_SEP)
    .map(decode)
    .filter((id) => id !== '');
  return [...new Set(ids)];
}

/** URL value of the ids; `undefined` (key removed) when none. */
export function hiddenToUrl(ids: readonly string[]): string | undefined {
  return ids.length === 0 ? undefined : ids.map(encodeURIComponent).join(LIST_SEP);
}

/** The ids with `id` added (hide) or removed (restore). */
export function toggleHidden(ids: readonly string[], id: string, hide: boolean): string[] {
  const rest = ids.filter((x) => x !== id);
  return hide ? [...rest, id] : rest;
}

/** The graph without the hidden nodes and the edges that touch them. */
export function hideNodes(graph: ServiceGraph, hidden: readonly string[]): ServiceGraph {
  if (hidden.length === 0) {
    return graph;
  }
  const gone = new Set(hidden);
  return {
    nodes: graph.nodes.filter((n) => !gone.has(n.id)),
    edges: graph.edges.filter((e) => !gone.has(e.source) && !gone.has(e.target)),
  };
}

/** The dependencies (databases, queues, external hosts, groups of them) a service calls: "Hide its dependencies". */
export function dependencyIdsOf(graph: ServiceGraph, serviceId: string): string[] {
  const dependencies = new Set(graph.nodes.filter((n) => n.kind !== 'service').map((n) => n.id));
  const ids = graph.edges.filter((e) => e.source === serviceId && dependencies.has(e.target)).map((e) => e.target);
  return [...new Set(ids)];
}

/** Display name of a hidden id: the node's name when it is on the map, else the id without its dependency prefix. */
export function hiddenLabel(graph: ServiceGraph, id: string): string {
  return graph.nodes.find((n) => n.id === id)?.name ?? id.replace(/^>/, '');
}

function decode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}
