/**
 * Pure graph rewrites on top of the plain edge list (DC-MAP-02): two-way edges, Kibana's grouped
 * resources, and messaging consumers (producer -> topic -> consumer services).
 */
import type { ConsumerStat } from '../contracts/serviceMap';
import type { EdgeDirection, GraphEdge, GraphNode, ServiceGraph } from './graph';

/** Kibana groups external dependencies once at least this many share the same callers. */
export const GROUP_MIN_MEMBERS = 4;
export const GROUP_ID_PREFIX = '>group:';
const CALLER_SEP = ',';

/** A->B and B->A become one edge (the first seen direction), with the sums of each direction kept. */
export function mergeBidirectional(edges: GraphEdge[]): GraphEdge[] {
  const byPair = new Map<string, GraphEdge>();
  const out: GraphEdge[] = [];
  for (const e of edges) {
    const back = byPair.get(`${e.target}\u0000${e.source}`);
    if (back && !back.bidirectional) {
      back.bidirectional = true;
      back.forward = directionOf(back);
      back.reverse = directionOf(e);
      back.calls += e.calls;
      back.failed += e.failed;
      back.latencyMs = weightedLatency([back.forward, back.reverse]);
      back.quantiles = undefined;
      continue;
    }
    const copy = { ...e };
    byPair.set(`${e.source}\u0000${e.target}`, copy);
    out.push(copy);
  }
  return out;
}

/** Kibana grouping: >= 4 `external` dependencies called by exactly the same services become one `group` node. */
export function groupExternals(graph: ServiceGraph): ServiceGraph {
  const callers = new Map<string, Set<string>>();
  const outgoing = new Set<string>();
  for (const e of graph.edges) {
    outgoing.add(e.source);
    const set = callers.get(e.target) ?? new Set<string>();
    set.add(e.source);
    callers.set(e.target, set);
  }
  const bySet = new Map<string, GraphNode[]>();
  for (const n of graph.nodes) {
    if (n.kind !== 'external' || outgoing.has(n.id) || !callers.has(n.id)) {
      continue;
    }
    const key = [...(callers.get(n.id) ?? [])].sort().join(CALLER_SEP);
    bySet.set(key, [...(bySet.get(key) ?? []), n]);
  }
  const groups = [...bySet.entries()].filter(([, members]) => members.length >= GROUP_MIN_MEMBERS);
  if (groups.length === 0) {
    return graph;
  }
  const replaced = new Map<string, string>();
  const groupNodes: GraphNode[] = [];
  for (const [key, members] of groups) {
    const node = groupNode(key, members);
    groupNodes.push(node);
    members.forEach((m) => replaced.set(m.id, node.id));
  }
  return {
    nodes: [...graph.nodes.filter((n) => !replaced.has(n.id)), ...groupNodes],
    edges: rewriteEdges(graph.edges, replaced),
  };
}

/** Adds topic -> consumer service edges for every messaging dependency the consumers' spans name; returns them. */
export function addConsumers(
  nodes: Map<string, GraphNode>,
  edges: GraphEdge[],
  consumers: ConsumerStat[],
  serviceId: (name: string) => string
): GraphEdge[] {
  const added: GraphEdge[] = [];
  for (const topic of [...nodes.values()].filter((n) => n.kind === 'messaging')) {
    const bySvc = new Map<string, EdgeDirection>();
    for (const c of consumers.filter((c) => matchesTopic(topic, c))) {
      const prev = bySvc.get(c.service);
      bySvc.set(
        c.service,
        prev ? sumDirections(prev, c) : { calls: c.calls, failed: c.failed, latencyMs: c.latencyMs }
      );
    }
    for (const [name, d] of bySvc) {
      const id = serviceId(name);
      if (!nodes.has(id)) {
        nodes.set(id, { id, name, kind: 'service', calls: 0, failed: 0, latencyMs: null });
      }
      const edge = { id: `${topic.id}~${id}`, source: topic.id, target: id, ...d };
      edges.push(edge);
      added.push(edge);
    }
  }
  return added;
}

/** The service graph names a topic by its system (`kafka`), raw spans by `system/topic`. */
function matchesTopic(node: GraphNode, c: ConsumerStat): boolean {
  return node.name === c.system || node.name === `${c.system}/${c.topic}`;
}

function sumDirections(a: EdgeDirection, b: EdgeDirection): EdgeDirection {
  return { calls: a.calls + b.calls, failed: a.failed + b.failed, latencyMs: weightedLatency([a, b]) };
}

function groupNode(callerKey: string, members: GraphNode[]): GraphNode {
  const names = members.map((m) => m.name).sort();
  const calls = members.reduce((s, m) => s + m.calls, 0);
  return {
    id: `${GROUP_ID_PREFIX}${callerKey}`,
    name: `${members.length} resources`,
    kind: 'group',
    calls,
    failed: members.reduce((s, m) => s + m.failed, 0),
    latencyMs: weightedLatency(members.map((m) => ({ calls: m.calls, failed: m.failed, latencyMs: m.latencyMs }))),
    members: names,
  };
}

/** Edges into members of one group are summed per caller into one edge to the group. */
export function rewriteEdges(edges: GraphEdge[], replaced: Map<string, string>): GraphEdge[] {
  const out = new Map<string, GraphEdge>();
  for (const e of edges) {
    const target = replaced.get(e.target) ?? e.target;
    const id = target === e.target ? e.id : `${e.source}~${target}`;
    const prev = out.get(id);
    if (!prev) {
      out.set(id, { ...e, id, target });
      continue;
    }
    prev.latencyMs = weightedLatency([prev, e]);
    prev.quantiles = undefined;
    prev.calls += e.calls;
    prev.failed += e.failed;
  }
  return [...out.values()];
}

function directionOf(e: GraphEdge): EdgeDirection {
  return { calls: e.calls, failed: e.failed, latencyMs: e.latencyMs };
}

/** Call-weighted mean latency of the parts that have one; null when none does. */
export function weightedLatency(parts: EdgeDirection[]): number | null {
  const timed = parts.filter((p) => p.latencyMs !== null && p.calls > 0);
  const calls = timed.reduce((s, p) => s + p.calls, 0);
  return calls > 0 ? timed.reduce((s, p) => s + (p.latencyMs ?? 0) * p.calls, 0) / calls : null;
}
