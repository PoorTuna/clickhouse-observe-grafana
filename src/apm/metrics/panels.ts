/**
 * Runtime dashboards of the Metrics tab as data (APM-MET-07..11): which series each panel draws
 * and how. A panel whose metrics the service never emitted is not drawn; its names go to the
 * "Not emitted" list (APM-MET-06).
 */
import { ApmValueFormat } from '../components/ApmChart';
import { MetricTable, SeriesSpec } from '../sql/metrics';

export type Runtime = 'java' | 'dotnet' | 'go' | 'nodejs' | 'python' | 'generic';
export const RUNTIMES: Array<Exclude<Runtime, 'generic'>> = ['java', 'dotnet', 'go', 'nodejs', 'python'];
export const RUNTIME_LABEL: Record<Runtime, string> = {
  java: 'Java (JVM)',
  dotnet: '.NET',
  go: 'Go',
  nodejs: 'Node.js',
  python: 'Python',
  generic: 'Generic',
};

export interface PanelDef {
  id: string;
  title: string;
  /** Info text: what is computed and from which metrics. */
  note: string;
  format: ApmValueFormat;
  chartType?: 'line' | 'bar' | 'area';
  series: SeriesSpec[];
}

type Agg = 'sum' | 'avg' | 'max';

interface LevelOpts {
  label: string;
  metric: string;
  where?: string;
  keyExpr?: string;
  within?: Agg;
  across?: Agg;
}

const attr = (k: string) => `Attributes['${k}']`;

function level(table: MetricTable, o: LevelOpts): SeriesSpec {
  return { kind: 'level', table, metrics: [o.metric], label: o.label, where: o.where, keyExpr: o.keyExpr, within: o.within, across: o.across };
}

/** `across: 'avg'` for per-instance fractions (seconds per second): summing instances would pass 100 %. */
function rate(o: { label: string; metric: string; where?: string; keyExpr?: string; scale?: number; across?: 'avg' }): SeriesSpec {
  return { kind: 'rate', table: 'sum', metrics: [o.metric], label: o.label, where: o.where, keyExpr: o.keyExpr, scale: o.scale, across: o.across };
}

function hist(o: { label: string; metric: string; stat: SeriesSpec['stat']; keyExpr?: string; scale?: number; across?: 'avg' }): SeriesSpec {
  return { kind: 'hist', table: 'histogram', metrics: [o.metric], label: o.label, keyExpr: o.keyExpr, stat: o.stat, scale: o.scale, across: o.across };
}

const PER_MIN = 60;
const LEGACY_SUFFIX = ' (legacy)';
const rateNote = 'Rate of a cumulative counter, computed between the last points of consecutive buckets.';
const levelNote = 'Level: average of the points in a bucket; summed over the series of an instance, averaged over instances.';

export const JAVA_PANELS: PanelDef[] = [
  {
    id: 'J02',
    title: 'CPU utilization (process)',
    note: `jvm.cpu.recent_utilization (gauge). ${levelNote}`,
    format: 'percent',
    series: [level('gauge', { label: 'CPU utilization', metric: 'jvm.cpu.recent_utilization' })],
  },
  {
    id: 'J11',
    title: 'CPU time (cores used)',
    note: `jvm.cpu.time (counter, s). ${rateNote}`,
    format: 'number',
    series: [rate({ label: 'cores used', metric: 'jvm.cpu.time' })],
  },
  heapPanel('J03', 'Heap memory', 'heap'),
  heapPanel('J04', 'Non-heap memory', 'non_heap'),
  {
    id: 'J05',
    title: 'Memory used by pool',
    note: `jvm.memory.used by jvm.memory.pool.name (heap and non-heap pools; the pool list is data-driven). ${levelNote}`,
    format: 'bytes',
    series: [level('sum', { label: 'pool', metric: 'jvm.memory.used', keyExpr: attr('jvm.memory.pool.name') })],
  },
  {
    id: 'J07',
    title: 'Threads by state',
    note: `jvm.thread.count (up-down counter). ${levelNote}`,
    format: 'number',
    chartType: 'area',
    series: [level('sum', { label: 'threads', metric: 'jvm.thread.count', keyExpr: attr('jvm.thread.state') })],
  },
  {
    id: 'J08',
    title: 'Loaded classes',
    note: `jvm.class.count (up-down counter). ${levelNote}`,
    format: 'number',
    series: [level('sum', { label: 'loaded classes', metric: 'jvm.class.count' })],
  },
  {
    id: 'J09',
    title: 'Garbage collections / min',
    note: 'jvm.gc.duration histogram count, per minute, by collector.',
    format: 'number',
    series: [hist({ label: 'collections', metric: 'jvm.gc.duration', stat: 'per_s', keyExpr: attr('jvm.gc.name'), scale: PER_MIN })],
  },
  {
    id: 'J12',
    title: 'Time in GC',
    note: 'jvm.gc.duration histogram sum (seconds spent per second), by collector, averaged over instances.',
    format: 'percent',
    series: [hist({ label: 'GC time', metric: 'jvm.gc.duration', stat: 'sum_per_s', keyExpr: attr('jvm.gc.name'), across: 'avg' })],
  },
  {
    id: 'J10',
    title: 'Heap after last GC',
    note: `jvm.memory.used_after_last_gc, heap (a leak signal). ${levelNote}`,
    format: 'bytes',
    series: [level('sum', { label: 'heap after GC', metric: 'jvm.memory.used_after_last_gc', where: `${attr('jvm.memory.type')} = 'heap'` })],
  },
];

function heapPanel(id: string, title: string, type: 'heap' | 'non_heap'): PanelDef {
  const where = `${attr('jvm.memory.type')} = '${type}'`;
  return {
    id,
    title,
    note: `jvm.memory.used / committed / limit, ${type} (up-down counters). ${levelNote}`,
    format: 'bytes',
    series: [
      level('sum', { label: 'used', metric: 'jvm.memory.used', where }),
      level('sum', { label: 'committed', metric: 'jvm.memory.committed', where }),
      level('sum', { label: 'limit', metric: 'jvm.memory.limit', where }),
    ],
  };
}

export const DOTNET_PANELS: PanelDef[] = [
  {
    id: 'N02',
    title: 'Memory',
    note: `Working set, virtual memory and GC committed memory. ${levelNote}`,
    format: 'bytes',
    series: [
      level('sum', { label: 'working set', metric: 'dotnet.process.memory.working_set' }),
      level('sum', { label: 'virtual', metric: 'process.memory.virtual' }),
      level('sum', { label: 'GC committed', metric: 'dotnet.gc.last_collection.memory.committed_size' }),
    ],
  },
  {
    id: 'N03',
    title: 'CPU (cores used)',
    note: `dotnet.process.cpu.time by cpu.mode. ${rateNote}`,
    format: 'number',
    series: [rate({ label: 'cores', metric: 'dotnet.process.cpu.time', keyExpr: attr('cpu.mode') })],
  },
  {
    id: 'N04',
    title: 'GC collections / min',
    note: `dotnet.gc.collections by generation. ${rateNote}`,
    format: 'number',
    chartType: 'bar',
    series: [rate({ label: 'collections', metric: 'dotnet.gc.collections', keyExpr: attr('gc.heap.generation'), scale: PER_MIN })],
  },
  {
    id: 'N05',
    title: 'Heap size after last GC',
    note: `dotnet.gc.last_collection.heap.size by generation (size at the last collection, not the live heap). ${levelNote}`,
    format: 'bytes',
    chartType: 'area',
    series: [level('sum', { label: 'heap', metric: 'dotnet.gc.last_collection.heap.size', keyExpr: attr('gc.heap.generation') })],
  },
  {
    id: 'N06',
    title: 'Time paused by GC',
    note: `dotnet.gc.pause.time (seconds paused per second), averaged over instances. ${rateNote}`,
    format: 'percent',
    series: [rate({ label: 'GC pause', metric: 'dotnet.gc.pause.time', across: 'avg' })],
  },
  {
    id: 'N07',
    title: 'Allocation rate (bytes / s)',
    note: `dotnet.gc.heap.total_allocated. ${rateNote}`,
    format: 'bytes',
    series: [rate({ label: 'allocated', metric: 'dotnet.gc.heap.total_allocated' })],
  },
  {
    id: 'N08',
    title: 'Threads and queue',
    note: `Thread pool threads, process threads, queue length. ${levelNote}`,
    format: 'number',
    series: [
      level('sum', { label: 'pool threads', metric: 'dotnet.thread_pool.thread.count' }),
      level('sum', { label: 'process threads', metric: 'process.thread.count' }),
      level('sum', { label: 'queue length', metric: 'dotnet.thread_pool.queue.length' }),
    ],
  },
  {
    id: 'N09',
    title: 'Exceptions / s',
    note: `dotnet.exceptions by error.type. ${rateNote}`,
    format: 'number',
    chartType: 'area',
    series: [rate({ label: 'exceptions', metric: 'dotnet.exceptions', keyExpr: attr('error.type') })],
  },
  {
    id: 'N10',
    title: 'Runtime activity / s',
    note: `Work items, lock contentions, JIT-compiled methods. ${rateNote}`,
    format: 'number',
    series: [
      rate({ label: 'work items', metric: 'dotnet.thread_pool.work_item.count' }),
      rate({ label: 'lock contentions', metric: 'dotnet.monitor.lock_contentions' }),
      rate({ label: 'JIT methods', metric: 'dotnet.jit.compiled_methods' }),
    ],
  },
  {
    id: 'N11',
    title: 'Kestrel',
    note: `Connections and requests. ${levelNote}`,
    format: 'number',
    series: [
      level('sum', { label: 'active connections', metric: 'kestrel.active_connections' }),
      level('sum', { label: 'queued connections', metric: 'kestrel.queued_connections' }),
      level('sum', { label: 'queued requests', metric: 'kestrel.queued_requests' }),
      level('sum', { label: 'active requests', metric: 'http.server.active_requests' }),
    ],
  },
];

export const GO_PANELS: PanelDef[] = [
  {
    id: 'G02',
    title: 'Memory in use',
    note: `go.memory.used by type, go.memory.limit. ${levelNote}`,
    format: 'bytes',
    series: [
      level('sum', { label: 'used', metric: 'go.memory.used', keyExpr: attr('go.memory.type') }),
      level('sum', { label: 'limit', metric: 'go.memory.limit' }),
    ],
  },
  {
    id: 'G03',
    title: 'Allocation rate (bytes / s)',
    note: `go.memory.allocated. ${rateNote}`,
    format: 'bytes',
    series: [rate({ label: 'allocated', metric: 'go.memory.allocated' })],
  },
  {
    id: 'G05',
    title: 'Goroutines',
    note: `go.goroutine.count. ${levelNote}`,
    format: 'number',
    series: [level('sum', { label: 'goroutines', metric: 'go.goroutine.count' })],
  },
  {
    id: 'G06',
    title: 'GC goal',
    note: `go.memory.gc.goal. ${levelNote}`,
    format: 'bytes',
    series: [level('sum', { label: 'GC goal', metric: 'go.memory.gc.goal' })],
  },
  {
    id: 'G04',
    title: 'Allocations / s',
    note: `go.memory.allocations. ${rateNote}`,
    format: 'number',
    series: [rate({ label: 'allocations', metric: 'go.memory.allocations' })],
  },
];

/** Stat tiles at the top of the Go section: the last value of one series each; a tile whose metric is not emitted is not drawn. */
export const GO_TILES: PanelDef[] = [
  {
    id: 'GT1',
    title: 'Goroutines',
    note: `go.goroutine.count, last value. ${levelNote}`,
    format: 'number',
    series: [level('sum', { label: 'goroutines', metric: 'go.goroutine.count' })],
  },
  {
    id: 'GT2',
    title: 'Heap in use',
    note: `go.memory.used of type other (the heap), last value. ${levelNote}`,
    format: 'bytes',
    series: [level('sum', { label: 'heap', metric: 'go.memory.used', where: `${attr('go.memory.type')} = 'other'` })],
  },
  {
    id: 'GT3',
    title: 'GC pause p99',
    note: 'process.runtime.go.gc.pause_ns (runtime instrumentation histogram, ns), 99th percentile.',
    format: 'seconds',
    series: [hist({ label: 'GC pause p99', metric: 'process.runtime.go.gc.pause_ns', stat: 'p99', scale: 1e-9 })],
  },
];

/** Tiles by runtime (only Go has them so far). */
export const RUNTIME_TILES: Partial<Record<Runtime, PanelDef[]>> = { go: GO_TILES };

/** Histogram percentiles are interpolated from bucket counts: such a panel is marked estimated (MET-13). */
export function isEstimated(p: PanelDef): boolean {
  return p.series.some((s) => s.kind === 'hist' && (s.stat === 'p50' || s.stat === 'p95' || s.stat === 'p99'));
}

export const ESTIMATED_NOTE =
  'Estimated: percentiles are interpolated from histogram buckets, so a value in the first or last bucket is only a bound (<= first bound, >= last bound).';

export const NODE_PANELS: PanelDef[] = [
  {
    id: 'Y02',
    title: 'Event loop utilization',
    note: `nodejs.eventloop.utilization (gauge). ${levelNote}`,
    format: 'percent',
    series: [level('gauge', { label: 'event loop utilization', metric: 'nodejs.eventloop.utilization' })],
  },
  {
    id: 'Y03',
    title: 'Event loop delay',
    note: `nodejs.eventloop.delay.* (gauges, seconds). ${levelNote}`,
    format: 'seconds',
    series: ['p50', 'p90', 'p99', 'max'].map((q) => level('gauge', { label: q, metric: `nodejs.eventloop.delay.${q}` })),
  },
  {
    id: 'Y04',
    title: 'V8 heap used by space',
    note: `v8js.memory.heap.used by v8js.heap.space.name. ${levelNote}`,
    format: 'bytes',
    chartType: 'area',
    series: [level('gauge', { label: 'heap', metric: 'v8js.memory.heap.used', keyExpr: attr('v8js.heap.space.name') })],
  },
  {
    id: 'Y05',
    title: 'Heap: used / physical / available',
    note: `v8js.memory.heap.* summed over the heap spaces. ${levelNote}`,
    format: 'bytes',
    series: [
      level('gauge', { label: 'used', metric: 'v8js.memory.heap.used' }),
      level('gauge', { label: 'physical size', metric: 'v8js.memory.heap.space.physical_size' }),
      level('gauge', { label: 'available', metric: 'v8js.memory.heap.space.available_size' }),
    ],
  },
  {
    id: 'Y06',
    title: 'Garbage collections / min',
    note: 'v8js.gc.duration histogram count, per minute, by GC type.',
    format: 'number',
    series: [hist({ label: 'collections', metric: 'v8js.gc.duration', stat: 'per_s', keyExpr: attr('v8js.gc.type'), scale: PER_MIN })],
  },
  {
    id: 'Y07',
    title: 'Event loop active vs idle',
    note: `nodejs.eventloop.time by state (seconds per second), averaged over instances. ${rateNote}`,
    format: 'percent',
    chartType: 'area',
    series: [rate({ label: 'time', metric: 'nodejs.eventloop.time', keyExpr: attr('nodejs.eventloop.state'), across: 'avg' })],
  },
];

export const PYTHON_PANELS: PanelDef[] = [
  {
    id: 'P02',
    title: 'Process memory',
    note: `process.memory.usage (RSS), process.memory.virtual; legacy process.runtime.cpython.memory when the new names are absent. ${levelNote}`,
    format: 'bytes',
    series: [
      level('sum', { label: 'RSS', metric: 'process.memory.usage' }),
      level('sum', { label: 'virtual', metric: 'process.memory.virtual' }),
      level('sum', { label: 'RSS (legacy)', metric: 'process.runtime.cpython.memory', where: `${attr('type')} = 'rss'` }),
    ],
  },
  {
    id: 'P03',
    title: 'Process CPU utilization',
    note: `process.cpu.utilization (gauge). ${levelNote}`,
    format: 'percent',
    series: [level('gauge', { label: 'CPU utilization', metric: 'process.cpu.utilization' })],
  },
  {
    id: 'P04',
    title: 'CPU time (cores used)',
    note: `process.cpu.time by type. ${rateNote}`,
    format: 'number',
    series: [rate({ label: 'cores', metric: 'process.cpu.time', keyExpr: attr('type') })],
  },
  {
    id: 'P05',
    title: 'GC activity / s',
    note: `cpython.gc.collections, collected_objects, uncollectable_objects by generation. ${rateNote}`,
    format: 'number',
    series: ['collections', 'collected_objects', 'uncollectable_objects'].map((m) =>
      rate({ label: m, metric: `cpython.gc.${m}`, keyExpr: `concat('${m} gen ', ${attr('cpython.gc.generation')})` })
    ),
  },
  {
    id: 'P06',
    title: 'Threads and file descriptors',
    note: `process.thread.count, process.open_file_descriptor.count. ${levelNote}`,
    format: 'number',
    series: [
      level('sum', { label: 'threads', metric: 'process.thread.count' }),
      level('sum', { label: 'file descriptors', metric: 'process.open_file_descriptor.count' }),
    ],
  },
  {
    id: 'P07',
    title: 'Context switches / s',
    note: `process.context_switches by type. ${rateNote}`,
    format: 'number',
    series: [rate({ label: 'switches', metric: 'process.context_switches', keyExpr: attr('type') })],
  },
];

export const RUNTIME_PANELS: Record<Runtime, PanelDef[]> = {
  java: JAVA_PANELS,
  dotnet: DOTNET_PANELS,
  go: GO_PANELS,
  nodejs: NODE_PANELS,
  python: PYTHON_PANELS,
  generic: [],
};

/** Metric names a panel reads. */
export function panelMetrics(p: PanelDef): string[] {
  return [...new Set(p.series.flatMap((s) => s.metrics))];
}

/**
 * Splits a dashboard into drawn panels (each series kept only when its metric is emitted) and the
 * metric names it expected but the service never sent.
 */
export function resolvePanels(panels: PanelDef[], emitted: Set<string>): { drawn: PanelDef[]; missing: string[] } {
  const drawn: PanelDef[] = [];
  const missing = new Set<string>();
  for (const p of panels) {
    const series = p.series.filter((s) => s.metrics.some((m) => emitted.has(m)) && !supersededLegacy(s, p.series, emitted));
    p.series.filter((s) => !s.metrics.some((m) => emitted.has(m)) && !s.label.endsWith(LEGACY_SUFFIX)).forEach((s) => s.metrics.forEach((m) => missing.add(m)));
    if (series.length > 0) {
      drawn.push({ ...p, series });
    }
  }
  return { drawn, missing: [...missing].sort() };
}

/** A `(legacy)` series is dropped when its current-name sibling is emitted (never both: values would double). */
function supersededLegacy(s: SeriesSpec, all: SeriesSpec[], emitted: Set<string>): boolean {
  if (!s.label.endsWith(LEGACY_SUFFIX)) {
    return false;
  }
  const base = s.label.slice(0, -LEGACY_SUFFIX.length);
  return all.some((o) => o.label === base && o.metrics.some((m) => emitted.has(m)));
}
