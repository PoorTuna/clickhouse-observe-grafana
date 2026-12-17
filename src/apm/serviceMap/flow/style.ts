/** Visual rules of the service map: health thresholds, sizes, icons. Pure helpers; the legend reuses them. */
import { GrafanaTheme2 } from '@grafana/data';
import { IconName } from '@grafana/ui';
import { GraphEdge, GraphNode } from '../graph';
import { MapDirection } from './model';

export type HealthLevel = 'ok' | 'warn' | 'degraded' | 'critical';

/** Absolute failure-rate thresholds (HyperDX): any failure, >= 1 %, >= 5 %. */
export const HEALTH_DEGRADED_RATE = 0.01;
export const HEALTH_CRITICAL_RATE = 0.05;

/** Theme token path of each level (resolved by healthColor). */
export const HEALTH_COLORS: Record<HealthLevel, string> = {
  ok: 'success.main',
  warn: 'warning.main',
  degraded: 'warning.shade',
  critical: 'error.main',
};
export const HEALTH_LABELS: Record<HealthLevel, string> = {
  ok: 'No failures',
  warn: 'Some failures',
  degraded: '1% or more failed',
  critical: '5% or more failed',
};
export const HEALTH_LEVELS: HealthLevel[] = ['ok', 'warn', 'degraded', 'critical'];

export const SERVICE_SIZE_MIN = 32;
export const SERVICE_SIZE_MAX = 60;
export const DEPENDENCY_SIZE = 40;
export const GROUP_SIZE = 48;
export const EDGE_WIDTH_MIN = 1;
export const EDGE_WIDTH_MAX = 6;

export function healthOf(calls: number, failed: number): HealthLevel {
  if (calls <= 0 || failed <= 0) {
    return 'ok';
  }
  const rate = failed / calls;
  if (rate >= HEALTH_CRITICAL_RATE) {
    return 'critical';
  }
  return rate >= HEALTH_DEGRADED_RATE ? 'degraded' : 'warn';
}

export function healthColor(theme: GrafanaTheme2, level: HealthLevel): string {
  return tokenColor(theme, HEALTH_COLORS[level]);
}

/** Resolve "group.key" against the theme colors. */
export function tokenColor(theme: GrafanaTheme2, path: string): string {
  const [group, key] = path.split('.');
  const colors = theme.colors as unknown as Record<string, Record<string, string>>;
  return colors[group]?.[key] ?? theme.colors.text.secondary;
}

/** Diameter (service) or side (dependency, group) in px; the layout uses it as the node box. */
export function nodeSize(node: GraphNode, maxCalls: number): number {
  if (node.kind === 'group') {
    return GROUP_SIZE;
  }
  if (node.kind !== 'service') {
    return DEPENDENCY_SIZE;
  }
  const ratio = maxCalls > 0 ? Math.sqrt(Math.max(0, node.calls) / maxCalls) : 0;
  return Math.round(SERVICE_SIZE_MIN + (SERVICE_SIZE_MAX - SERVICE_SIZE_MIN) * Math.min(1, ratio));
}

/** Stroke width 1-6 px by calls relative to the busiest edge (sqrt keeps small edges visible). */
export function edgeWidth(calls: number, maxCalls: number): number {
  const ratio = maxCalls > 0 ? Math.sqrt(Math.max(0, calls) / maxCalls) : 0;
  return Math.round((EDGE_WIDTH_MIN + (EDGE_WIDTH_MAX - EDGE_WIDTH_MIN) * Math.min(1, ratio)) * 10) / 10;
}

/** Edge colour: grey while healthy, amber on any failure, red from 5 % (theme tokens). */
export function edgeColor(theme: GrafanaTheme2, edge: GraphEdge): string {
  const level = healthOf(edge.calls, edge.failed);
  if (level === 'ok') {
    return theme.colors.text.disabled;
  }
  return healthColor(theme, level === 'critical' ? 'critical' : 'degraded');
}

const LANGUAGE_BADGES: Record<string, string> = {
  java: 'Jv',
  go: 'Go',
  python: 'Py',
  nodejs: 'JS',
  webjs: 'JS',
  javascript: 'JS',
  dotnet: '.N',
  ruby: 'Rb',
  php: 'Ph',
  rust: 'Rs',
  cpp: 'C+',
  erlang: 'Er',
  swift: 'Sw',
  kotlin: 'Kt',
};

/** Short badge of a service: its language, else the first letter of its name. */
export function serviceBadge(node: GraphNode): string {
  const known = node.language ? LANGUAGE_BADGES[node.language.toLowerCase()] : undefined;
  return known ?? (node.name.trim().charAt(0).toUpperCase() || '?');
}

const CACHE_SUBTYPES = ['redis', 'valkey', 'memcached', 'memcache'];
const HTTP_SUBTYPES = ['http', 'https'];

export function isCache(node: GraphNode): boolean {
  return node.kind === 'db' && CACHE_SUBTYPES.includes((node.subtype ?? '').toLowerCase());
}

/** Icon of a dependency by kind and subtype. */
export function dependencyIcon(node: GraphNode): IconName {
  if (node.kind === 'group') {
    return 'layer-group';
  }
  if (isCache(node)) {
    return 'bolt';
  }
  if (node.kind === 'db') {
    return 'database';
  }
  if (node.kind === 'messaging') {
    return 'exchange-alt';
  }
  const sub = (node.subtype ?? '').toLowerCase();
  return HTTP_SUBTYPES.includes(sub) || sub === '' ? 'cloud' : 'link';
}

/** Handle sides by layout direction: calls flow left -> right (LR) or top -> bottom (TB). */
export function handleSides(direction: MapDirection): { target: 'left' | 'top'; source: 'right' | 'bottom' } {
  return direction === 'TB' ? { target: 'top', source: 'bottom' } : { target: 'left', source: 'right' };
}

/** Edge label text: "12/min · 45 ms". */
export function edgeLabelText(edge: GraphEdge, rangeSeconds: number): string {
  const perMin = rangeSeconds > 0 ? (edge.calls / rangeSeconds) * 60 : 0;
  const rate = perMin >= 10 ? Math.round(perMin).toString() : perMin.toFixed(1);
  const latency = edge.latencyMs === null ? '' : ` · ${formatMs(edge.latencyMs)}`;
  return `${rate}/min${latency}`;
}

function formatMs(ms: number): string {
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(1)} s`;
  }
  return `${ms >= 10 ? Math.round(ms) : ms.toFixed(1)} ms`;
}
