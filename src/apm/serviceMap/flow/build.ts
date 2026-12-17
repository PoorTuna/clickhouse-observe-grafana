/** Graph -> React Flow nodes and edges (pure). Positions come from layout.ts. */
import { GraphNode, ServiceGraph } from '../graph';
import { layoutMap } from './layout';
import { flowNodeType, MAP_EDGE_TYPE, MapDirection, MapFlowEdge, MapFlowNode, MapScale } from './model';

export interface FlowOptions {
  rangeSeconds: number;
  direction: MapDirection;
  /** Name of the focused node (focus URL key). */
  focus?: string;
  /** Ids of the nodes the find box matches. */
  matched?: ReadonlySet<string>;
  showLabel?: boolean;
  sampleEvery?: number;
  approximate?: boolean;
}

export function buildFlow(
  graph: ServiceGraph,
  o: FlowOptions
): { nodes: MapFlowNode[]; edges: MapFlowEdge[]; scale: MapScale } {
  const scale = {
    ...scaleOf(graph, o.rangeSeconds),
    sampleEvery: o.sampleEvery ?? 1,
    ...(o.approximate ? { approximate: true } : {}),
  };
  const nodes: MapFlowNode[] = graph.nodes.map((node) => ({
    id: node.id,
    type: flowNodeType(node),
    position: { x: 0, y: 0 },
    data: {
      node,
      scale,
      direction: o.direction,
      focused: o.focus === node.name,
      matched: o.matched?.has(node.id) ?? false,
    },
  }));
  const edges: MapFlowEdge[] = graph.edges.map((edge) => ({
    id: edge.id,
    type: MAP_EDGE_TYPE,
    source: edge.source,
    target: edge.target,
    data: { edge, scale, showLabel: o.showLabel ?? false },
  }));
  return { nodes: layoutMap(nodes, edges, o.direction), edges, scale };
}

export function scaleOf(graph: ServiceGraph, rangeSeconds: number): MapScale {
  return {
    rangeSeconds,
    maxNodeCalls: Math.max(0, ...graph.nodes.map((n) => n.calls)),
    maxEdgeCalls: Math.max(0, ...graph.edges.map((e) => e.calls)),
  };
}

/** Nodes whose name contains the text (case-insensitive), in graph order. */
export function findMatches(nodes: GraphNode[], text: string): GraphNode[] {
  const q = text.trim().toLowerCase();
  return q === '' ? [] : nodes.filter((n) => n.name.toLowerCase().includes(q));
}

/** Next (+1) or previous (-1) index in a ring of `count`; -1 when there is none. */
export function stepMatch(index: number, step: 1 | -1, count: number): number {
  return count === 0 ? -1 : (index + step + count) % count;
}
