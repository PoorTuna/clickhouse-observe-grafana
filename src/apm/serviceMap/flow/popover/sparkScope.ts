/** Which spans a popover's mini charts read: a service's own, or an edge's calls; none for a dependency. */
import { MapSparkPoint, SparkScope } from '../../../contracts/mapSparklines';
import { formatDuration, formatRate, formatThroughput } from '../../../format';
import { GraphNode } from '../../graph';

export function nodeSparkScope(node: GraphNode): SparkScope | undefined {
  return node.kind === 'service' ? { kind: 'service', service: node.name } : undefined;
}

/** A messaging topic -> consumer edge has no calling service: no charts. */
export function edgeSparkScope(source: GraphNode, target: GraphNode): SparkScope | undefined {
  if (source.kind !== 'service') {
    return undefined;
  }
  if (target.kind === 'service') {
    return { kind: 'edgeToService', source: source.name, target: target.name };
  }
  const destinations = target.kind === 'group' ? (target.members ?? []) : [target.name];
  return destinations.length > 0 ? { kind: 'edgeToDependency', source: source.name, destinations } : undefined;
}

export interface Series {
  key: string;
  label: string;
  values: Array<number | null>;
  /** The value over the whole range, shown next to the label. */
  total: string;
}

/** The three series of the points, each with its figure over the whole range (call-weighted). */
export function seriesOf(points: MapSparkPoint[]): Series[] {
  const calls = points.map((p) => (p.failureRate === null ? 0 : p.throughput));
  const sumCalls = calls.reduce((a, b) => a + b, 0);
  const weighted = (pick: (p: MapSparkPoint) => number | null) =>
    sumCalls > 0 ? points.reduce((s, p, i) => s + (pick(p) ?? 0) * calls[i], 0) / sumCalls : null;
  return [
    {
      key: 'latency',
      label: 'Latency (avg.)',
      values: points.map((p) => p.latencyMs),
      total: formatDuration(weighted((p) => p.latencyMs)),
    },
    {
      key: 'throughput',
      label: 'Throughput',
      values: points.map((p) => p.throughput),
      total: formatThroughput(points.length > 0 ? points.reduce((s, p) => s + p.throughput, 0) / points.length : 0),
    },
    {
      key: 'failed',
      label: 'Failed rate',
      values: points.map((p) => p.failureRate),
      total: formatRate(weighted((p) => p.failureRate)),
    },
  ];
}
