import { buildFlow, findMatches, stepMatch } from '../serviceMap/flow/build';
import { directionOf } from '../serviceMap/flow/controls/LayoutToggle';
import { GraphEdge, GraphNode, ServiceGraph } from '../serviceMap/graph';

const node = (id: string, calls: number, kind: GraphNode['kind'] = 'service'): GraphNode => ({
  id,
  name: id.replace('>', ''),
  kind,
  calls,
  failed: 0,
  latencyMs: null,
});
const edge = (source: string, target: string, calls: number): GraphEdge => ({
  id: `${source}~${target}`,
  source,
  target,
  calls,
  failed: 0,
  latencyMs: null,
});
const graph: ServiceGraph = {
  nodes: [node('frontend', 0), node('cart', 100), node('>valkey', 50, 'db')],
  edges: [edge('frontend', 'cart', 100), edge('cart', '>valkey', 50)],
};

describe('service map flow', () => {
  it('builds typed nodes and edges with a shared scale', () => {
    const f = buildFlow(graph, { rangeSeconds: 3600, direction: 'LR', focus: 'cart' });
    expect(f.nodes.map((n) => n.type)).toEqual(['service', 'service', 'dependency']);
    expect(f.scale).toEqual({ rangeSeconds: 3600, maxNodeCalls: 100, maxEdgeCalls: 100, sampleEvery: 1 });
    expect(f.nodes.find((n) => n.id === 'cart')!.data.focused).toBe(true);
    expect(f.edges[0].type).toBe('map');
  });

  it('lays ranks left to right, or top to bottom', () => {
    const lr = buildFlow(graph, { rangeSeconds: 60, direction: 'LR' }).nodes;
    const x = (id: string) => lr.find((n) => n.id === id)!.position.x;
    expect(x('frontend')).toBeLessThan(x('cart'));
    expect(x('cart')).toBeLessThan(x('>valkey'));
    const tb = buildFlow(graph, { rangeSeconds: 60, direction: 'TB' }).nodes;
    const y = (id: string) => tb.find((n) => n.id === id)!.position.y;
    expect(y('frontend')).toBeLessThan(y('cart'));
  });

  it('finds nodes by name and steps through the matches in a ring', () => {
    expect(findMatches(graph.nodes, ' VAL ').map((n) => n.id)).toEqual(['>valkey']);
    expect(findMatches(graph.nodes, '')).toEqual([]);
    expect(stepMatch(0, -1, 3)).toBe(2);
    expect(stepMatch(2, 1, 3)).toBe(0);
    expect(stepMatch(0, 1, 0)).toBe(-1);
  });

  it('reads the layout URL value', () => {
    expect(directionOf('vertical')).toBe('TB');
    expect(directionOf(undefined)).toBe('LR');
  });
});
