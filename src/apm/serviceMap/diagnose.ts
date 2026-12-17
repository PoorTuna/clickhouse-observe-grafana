/**
 * Service map "Missing connections?" diagnostic (DEPMAP-09): why a service has no edge, or no edge to
 * another service. Pure: reads the map's own graph (what the queries found), the browser services the
 * map leaves out and the nodes the user hid, so it costs no query.
 */
import { GraphNode, ServiceGraph } from './graph';

export type FindingLevel = 'problem' | 'info';

export interface Finding {
  level: FindingLevel;
  text: string;
}

export const FINDING_TEXT = {
  rum: 'is a browser (RUM) service: the map leaves browser services out, so its calls are not drawn.',
  absent:
    'has no server or exit spans in this range, search and environment. Widen the range or clear the filters; the map only draws services seen in them.',
  hidden: 'is hidden from the map. Restore it from the "Hidden" list.',
  isolated:
    'has no connections: it has no CLIENT / PRODUCER (exit) spans naming another service or a dependency, and none of its SERVER / CONSUMER spans has a CLIENT span of another service as parent. Check that the callers propagate trace context and that outgoing calls have a CLIENT span kind and a destination attribute (peer.service, server.address, db.system).',
  noOutgoing:
    'makes no calls the map can place: it has no CLIENT / PRODUCER spans that name a destination (peer.service, server.address, db.system, messaging.system) or that an instrumented service answered.',
  noIncoming:
    'receives no calls the map can place: its SERVER / CONSUMER spans have no parent CLIENT span of another service (root spans, or trace context lost between the services).',
  connected: 'is connected.',
  pairMissing:
    "No connection between these two services: no CLIENT span of one has the other's SERVER span as its child. They may not call each other directly, or the context is not propagated between them.",
  pairFound: 'These two services are connected.',
  same: 'Pick two different services to diagnose a connection.',
} as const;

export interface DiagnoseInput {
  /** The whole graph before filters and hiding. */
  graph: ServiceGraph;
  /** Browser (RUM) services the map leaves out. */
  rum: ReadonlySet<string>;
  /** Ids of the nodes the user hid. */
  hidden: readonly string[];
}

/** Findings for one service. */
export function diagnoseService(name: string, input: DiagnoseInput): Finding[] {
  const say = (level: FindingLevel, text: string): Finding => ({ level, text: `"${name}" ${text}` });
  if (input.rum.has(name)) {
    return [say('problem', FINDING_TEXT.rum)];
  }
  const node = serviceNode(input.graph, name);
  if (!node) {
    return [say('problem', FINDING_TEXT.absent)];
  }
  const findings: Finding[] = [];
  if (input.hidden.includes(node.id)) {
    findings.push(say('info', FINDING_TEXT.hidden));
  }
  const outgoing = input.graph.edges.some((e) => e.source === node.id);
  const incoming = input.graph.edges.some((e) => e.target === node.id);
  if (!outgoing && !incoming) {
    findings.push(say('problem', FINDING_TEXT.isolated));
  } else if (!outgoing) {
    findings.push(say('info', FINDING_TEXT.noOutgoing));
  } else if (!incoming) {
    findings.push(say('info', FINDING_TEXT.noIncoming));
  } else {
    findings.push(say('info', FINDING_TEXT.connected));
  }
  return findings;
}

/** Findings for a pair: whether an edge joins them (either direction), then each side. */
export function diagnosePair(source: string, destination: string, input: DiagnoseInput): Finding[] {
  if (source === destination) {
    return [{ level: 'problem', text: FINDING_TEXT.same }];
  }
  const a = serviceNode(input.graph, source);
  const b = serviceNode(input.graph, destination);
  const joined =
    a !== undefined &&
    b !== undefined &&
    input.graph.edges.some((e) => (e.source === a.id && e.target === b.id) || (e.source === b.id && e.target === a.id));
  const pair: Finding = joined
    ? { level: 'info', text: FINDING_TEXT.pairFound }
    : { level: 'problem', text: FINDING_TEXT.pairMissing };
  return [pair, ...diagnoseService(source, input), ...diagnoseService(destination, input)];
}

/** Why a service shows no connections, for the popover and the empty states; undefined when it has some. */
export function missingConnectionsHint(name: string, input: DiagnoseInput): string | undefined {
  return diagnoseService(name, input).find((f) => f.level === 'problem')?.text;
}

function serviceNode(graph: ServiceGraph, name: string): GraphNode | undefined {
  return graph.nodes.find((n) => n.kind === 'service' && n.name === name);
}
