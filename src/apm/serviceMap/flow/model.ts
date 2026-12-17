/**
 * Shared contract of the React Flow service map (option B): what the canvas hands to node, edge
 * and popover components. Owners: canvas (ServiceMapGraph, layout), visuals (nodes/, edges/,
 * style.ts), popover (popover/), data (graph.ts, contracts/serviceMap.ts). Change it additively.
 */
import type { Edge, Node } from '@xyflow/react';
import type { GraphEdge, GraphNode, ServiceGraph } from '../graph';
import type { ServiceHealth } from '../../baseline/model';

/** React Flow node types registered by the canvas. */
export const MAP_NODE_TYPE = { service: 'service', dependency: 'dependency', group: 'group' } as const;
export type MapNodeType = (typeof MAP_NODE_TYPE)[keyof typeof MAP_NODE_TYPE];
/** React Flow edge type registered by the canvas. */
export const MAP_EDGE_TYPE = 'map';

/** dagre rank direction: left to right (default) or top to bottom (Kibana's Horizontal / Vertical). */
export type MapDirection = 'LR' | 'TB';

/** Range facts every node and edge needs to turn counts into rates. */
export interface MapScale {
  rangeSeconds: number;
  /** Largest calls value of any node / edge on the map (size and thickness are relative to it). */
  maxNodeCalls: number;
  maxEdgeCalls: number;
  /** One trace in this many was counted (1 = all): the popovers mark values with ~ above 1. */
  sampleEvery?: number;
  /** Long range (probe mode): destinations were learned from short windows, values are marked with ~. */
  approximate?: boolean;
}

export type MapNodeData = {
  node: GraphNode;
  scale: MapScale;
  direction: MapDirection;
  /** The focused service (focus URL key) is outlined. */
  focused: boolean;
  /** Find box match (phase 2) is outlined differently. */
  matched?: boolean;
  /** Firing alerts of this service (absent or 0 = none): red badge on the node. */
  alerts?: number;
  /** Baseline deviation of this service (baseline/model.ts); a ring in its severity colour from warning up. */
  baseline?: ServiceHealth;
};

export type MapEdgeData = {
  edge: GraphEdge;
  scale: MapScale;
  /** Show calls / latency as a label on the edge (legend toggle). */
  showLabel: boolean;
};

export type MapFlowNode = Node<MapNodeData, MapNodeType>;
export type MapFlowEdge = Edge<MapEdgeData, typeof MAP_EDGE_TYPE>;

/** Where a node's or edge's buttons lead; built by serviceMap/urls.ts. */
export interface MapLinks {
  /** Service overview or dependency overview. */
  details: string;
  /** Spans in Discover (service: its spans; dependency: its callers' client spans). */
  discover: string;
  /** The map focused on this node. */
  focus: string;
}

export interface NodePopoverProps {
  node: GraphNode;
  /** Firing alerts of the service (0 = none) and the link to its Alerts tab. */
  alerts?: { count: number; href: string };
  graph: ServiceGraph;
  scale: MapScale;
  links: MapLinks;
  /** Hide the given node ids from the map (the node itself, or its dependencies); absent = no Hide buttons. */
  onHide?: (ids: string[]) => void;
  /** The dependencies this node calls (ids): enables "Hide dependencies". */
  dependencyIds?: string[];
  /** Why this service shows no connections (diagnose.ts); absent = it has some. */
  connectionsHint?: string;
  /** Opens the "Missing connections?" diagnostic on this service. */
  onDiagnose?: () => void;
  onClose: () => void;
}

export interface EdgePopoverProps {
  edge: GraphEdge;
  source: GraphNode;
  target: GraphNode;
  scale: MapScale;
  /** Discover: the client spans from source to target. */
  discover: string;
  onClose: () => void;
}

/** React Flow node type of a graph node. */
export function flowNodeType(node: GraphNode): MapNodeType {
  if (node.kind === 'service') {
    return MAP_NODE_TYPE.service;
  }
  return node.kind === 'group' ? MAP_NODE_TYPE.group : MAP_NODE_TYPE.dependency;
}
