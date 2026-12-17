import { callStats, edgeAriaLabel, nodeNotes, nodeSubtitle, resourceStats } from '../serviceMap/flow/popover/stats';
import { GraphNode, ServiceGraph } from '../serviceMap/graph';
import { edgeDiscoverUrl, focusUrl, nodeUrls } from '../serviceMap/urls';

const node = (o: Partial<GraphNode>): GraphNode => ({ id: 'a', name: 'a', kind: 'service', calls: 0, failed: 0, latencyMs: null, ...o });

describe('popover stats', () => {
  it('formats latency, throughput per minute and failed rate', () => {
    const s = callStats(600, 6, 120, { rangeSeconds: 600 });
    expect(s.map((l) => l.value)).toEqual(['120 ms', '60 tpm', '1 %']);
  });
  it('prints dashes without data', () => {
    expect(callStats(0, 0, null, { rangeSeconds: 60 })[2].value).toBe('–');
  });
  it('names kind and subtype or language', () => {
    expect(nodeSubtitle(node({ kind: 'db', subtype: 'postgresql' }))).toBe('Database · postgresql');
    expect(nodeSubtitle(node({ language: 'go' }))).toBe('Service · go');
    expect(nodeNotes(node({}))).toEqual([]);
    expect(nodeNotes(node({ kind: 'db' }))).toHaveLength(1);
    expect(edgeAriaLabel('a', 'b')).toContain('from a to b');
  });
});

describe('popover urls', () => {
  const graph: ServiceGraph = {
    nodes: [node({ id: 'cart', name: 'cart' }), node({ id: '>pg', name: 'pg', kind: 'db' }), node({ id: 'g', name: '4 resources', kind: 'group' })],
    edges: [{ id: 'e', source: 'cart', target: '>pg', calls: 1, failed: 0, latencyMs: 1 }],
  };
  const ctx: any = { search: 'focus=x&hops=2&q=1', view: { columns: {} }, query: '', filters: [], timeRange: { from: 0, to: 1, raw: { from: 'now-1h', to: 'now' } } };
  it('keeps the search context but drops focus on detail links', () => {
    const links = nodeUrls(graph, ctx)(graph.nodes[1]);
    expect(links.details).toContain('dependencies/overview');
    expect(links.details).not.toContain('hops');
    expect(focusUrl('cart', ctx.search)).toContain('focus=cart');
  });
  it('has no details link for a group and filters Discover to client spans of callers', () => {
    expect(nodeUrls(graph, ctx)(graph.nodes[2]).details).toBe('');
    const url = decodeURIComponent(edgeDiscoverUrl(graph.edges[0], graph, ctx));
    expect(url).toContain('ServiceName:("cart")');
  });
  it('filters an edge to the exit spans that name its target', () => {
    const calls = {
      nodes: [node({ id: 'frontend', name: 'frontend' }), node({ id: 'cart', name: 'cart' })],
      edges: [{ id: 'frontend~cart', source: 'frontend', target: 'cart', calls: 1, failed: 0, latencyMs: 1 }],
    };
    const url = decodeURIComponent(edgeDiscoverUrl(calls.edges[0], calls, ctx));
    expect(url).toContain('ServiceName:("frontend")');
    expect(url).toContain('SpanAttributes.server.address:"cart"');
    expect(url).toContain('SpanAttributes.peer.service:"cart"');
  });
  it('covers every member of a group target and both directions of a two-way edge', () => {
    const grouped = {
      nodes: [node({ id: 'a', name: 'a' }), node({ id: 'g', name: '2 resources', kind: 'group', members: ['x', 'y'] })],
      edges: [{ id: 'a~g', source: 'a', target: 'g', calls: 1, failed: 0, latencyMs: 1 }],
    };
    const url = decodeURIComponent(edgeDiscoverUrl(grouped.edges[0], grouped, ctx));
    expect(url).toContain('SpanAttributes.server.address:"x"');
    expect(url).toContain('SpanAttributes.server.address:"y"');
    const two = {
      nodes: [node({ id: 'a', name: 'a' }), node({ id: 'b', name: 'b' })],
      edges: [{ id: 'a~b', source: 'a', target: 'b', calls: 1, failed: 0, latencyMs: 1, bidirectional: true }],
    };
    const both = decodeURIComponent(edgeDiscoverUrl(two.edges[0], two, ctx));
    expect(both).toContain('ServiceName:("a")');
    expect(both).toContain('ServiceName:("b")');
  });
});

describe('resourceStats', () => {
  it('formats cores and memory with its source, and skips what is not reported', () => {
    const lines = resourceStats({ cpuCores: 0.25, memoryBytes: 1048576, memorySource: 'RSS' });
    expect(lines.map((l) => l.label)).toEqual(['CPU usage (avg.)', 'Memory usage (avg.)']);
    expect(lines[0].value).toBe('0.250 cores');
    expect(lines[1].value).toContain('(RSS)');
    expect(resourceStats({ cpuCores: null, memoryBytes: null, memorySource: '' })).toEqual([]);
    expect(resourceStats(undefined)).toEqual([]);
  });
});
