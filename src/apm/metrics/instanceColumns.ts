/** Columns of the per-runtime Instances table (J01, N01, G01, Y01, P01): latest value per instance. */
import { InstanceColumn } from '../contracts/metrics';
import { Runtime } from './panels';

const heap = (type: string) => `Attributes['jvm.memory.type'] = '${type}'`;

export const INSTANCE_COLUMNS: Record<Runtime, InstanceColumn[]> = {
  java: [
    { id: 'cpu', label: 'CPU', metric: 'jvm.cpu.recent_utilization', agg: 'avg', format: 'percent' },
    { id: 'heap', label: 'Heap used', metric: 'jvm.memory.used', agg: 'sum', where: heap('heap'), format: 'bytes' },
    { id: 'nonheap', label: 'Non-heap used', metric: 'jvm.memory.used', agg: 'sum', where: heap('non_heap'), format: 'bytes' },
    { id: 'threads', label: 'Threads', metric: 'jvm.thread.count', agg: 'sum', format: 'number' },
  ],
  dotnet: [
    { id: 'ws', label: 'Working set', metric: 'dotnet.process.memory.working_set', agg: 'sum', format: 'bytes' },
    { id: 'virt', label: 'Virtual memory', metric: 'process.memory.virtual', agg: 'sum', format: 'bytes' },
    { id: 'threads', label: 'Threads', metric: 'process.thread.count', agg: 'sum', format: 'number' },
    { id: 'queue', label: 'Queue length', metric: 'dotnet.thread_pool.queue.length', agg: 'sum', format: 'number' },
  ],
  go: [
    { id: 'gor', label: 'Goroutines', metric: 'go.goroutine.count', agg: 'sum', format: 'number' },
    { id: 'mem', label: 'Memory used', metric: 'go.memory.used', agg: 'sum', format: 'bytes' },
    { id: 'goal', label: 'GC goal', metric: 'go.memory.gc.goal', agg: 'sum', format: 'bytes' },
    { id: 'procs', label: 'GOMAXPROCS', metric: 'go.processor.limit', agg: 'max', format: 'number' },
  ],
  nodejs: [
    { id: 'elu', label: 'Event loop utilization', metric: 'nodejs.eventloop.utilization', agg: 'avg', format: 'percent' },
    { id: 'delay', label: 'Event loop delay p99', metric: 'nodejs.eventloop.delay.p99', agg: 'max', format: 'number' },
    { id: 'heap', label: 'Heap used', metric: 'v8js.memory.heap.used', agg: 'sum', format: 'bytes' },
  ],
  python: [
    { id: 'cpu', label: 'CPU', metric: 'process.cpu.utilization', agg: 'avg', format: 'percent' },
    { id: 'rss', label: 'RSS', metric: 'process.memory.usage', agg: 'sum', format: 'bytes' },
    { id: 'threads', label: 'Threads', metric: 'process.thread.count', agg: 'sum', format: 'number' },
    { id: 'fds', label: 'File descriptors', metric: 'process.open_file_descriptor.count', agg: 'sum', format: 'number' },
  ],
  generic: [],
};
