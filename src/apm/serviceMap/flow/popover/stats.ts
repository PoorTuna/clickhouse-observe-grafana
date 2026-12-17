/** Pure helpers of the node and edge popovers: the three stats Kibana shows, labels and a11y text. */
import { formatDuration, formatRate, formatThroughput } from '../../../format';
import { ServiceResources } from '../../../contracts/mapResources';
import { Quantiles } from '../../../contracts/serviceMap';
import { formatCell } from '../../../metrics/format';
import { GraphNode, NodeKind } from '../../graph';
import { MapScale } from '../model';

export const POPOVER_LABEL = {
  latency: 'Latency (avg.)',
  throughput: 'Throughput (avg.)',
  failed: 'Failed rate (avg.)',
  cpu: 'CPU usage (avg.)',
  memory: 'Memory usage (avg.)',
  p50: 'Latency p50',
  p95: 'Latency p95',
  p99: 'Latency p99',
  members: 'External resources',
  detailsService: 'Service details',
  detailsDependency: 'Dependency details',
  focus: 'Focus map',
  discover: 'Open in Discover',
  close: 'Close',
  hide: 'Hide node',
  hideDependencies: 'Hide its dependencies',
  diagnose: 'Missing connections?',
} as const;

export const NODE_KIND_LABEL: Record<NodeKind, string> = {
  service: 'Service',
  db: 'Database',
  messaging: 'Messaging',
  external: 'External',
  group: 'Grouped resources',
};

export const NOTE_DEPENDENCY =
  'Stats are the calls received from instrumented services; the dependency itself is not instrumented.';
export const NOTE_SAMPLED = 'Approximate: counted on a sample of the traces (set in Sampling).';
export const NOTE_PROBE =
  'Approximate: long range. Destinations were learned from short windows of the range, and latency is the caller’s own span.';
export const NOTE_TWO_WAY = 'Two-way connection: calls in both directions are combined.';

export interface StatLine {
  label: string;
  value: string;
}

/** Why the values of the map are approximate (long range, or a sample of the traces); undefined when exact. */
export function approximateNote(scale: Pick<MapScale, 'sampleEvery' | 'approximate'>): string | undefined {
  if (scale.approximate) {
    return NOTE_PROBE;
  }
  return (scale.sampleEvery ?? 1) > 1 ? NOTE_SAMPLED : undefined;
}

/** The stats of a node or an edge; `~` marks values scaled up from a sample or probed, percentiles show when known. */
export function callStats(
  calls: number,
  failed: number,
  latencyMs: number | null,
  scale: Pick<MapScale, 'rangeSeconds' | 'sampleEvery' | 'approximate'>,
  quantiles?: Quantiles
): StatLine[] {
  const minutes = Math.max(scale.rangeSeconds / 60, 1 / 60);
  const approx = approximateNote(scale) ? '~' : '';
  const lines: StatLine[] = [
    { label: POPOVER_LABEL.latency, value: formatDuration(latencyMs) },
    { label: POPOVER_LABEL.throughput, value: approx + formatThroughput(calls / minutes) },
    { label: POPOVER_LABEL.failed, value: approx + formatRate(calls > 0 ? failed / calls : null) },
  ];
  if (quantiles) {
    lines.splice(
      1,
      0,
      { label: POPOVER_LABEL.p50, value: formatDuration(quantiles.p50) },
      { label: POPOVER_LABEL.p95, value: formatDuration(quantiles.p95) },
      { label: POPOVER_LABEL.p99, value: formatDuration(quantiles.p99) }
    );
  }
  return lines;
}

/**
 * The CPU and memory lines of a service; empty when it reports neither. CPU is cores in use, memory is
 * the bytes with the metric they come from (RSS, JVM used...) because the sources differ.
 */
export function resourceStats(resources: ServiceResources | undefined): StatLine[] {
  if (!resources) {
    return [];
  }
  const lines: StatLine[] = [];
  if (resources.cpuCores !== null) {
    lines.push({ label: POPOVER_LABEL.cpu, value: `${formatCell(resources.cpuCores, 'cores')} cores` });
  }
  if (resources.memoryBytes !== null) {
    const source = resources.memorySource ? ` (${resources.memorySource})` : '';
    lines.push({ label: POPOVER_LABEL.memory, value: formatCell(resources.memoryBytes, 'bytes') + source });
  }
  return lines;
}

/** "Database · postgresql", "Service · go". */
export function nodeSubtitle(node: GraphNode): string {
  const detail = node.kind === 'service' ? node.language : node.subtype;
  return [NODE_KIND_LABEL[node.kind], detail].filter(Boolean).join(' · ');
}

export function nodeNotes(node: GraphNode): string[] {
  return node.kind === 'service' ? [] : [NOTE_DEPENDENCY];
}

export function nodeAriaLabel(name: string): string {
  return `Details for ${name}. Press Escape to close.`;
}

export function edgeAriaLabel(source: string, target: string): string {
  return `Details for connection from ${source} to ${target}. Press Escape to close.`;
}
