import { ServiceGraph } from './graph';
import { dependencyIdsOf, hiddenFromUrl, hiddenLabel, hiddenToUrl, hideNodes, toggleHidden } from './hidden';

const node = (id: string, kind: 'service' | 'db' | 'external', name = id.replace(/^>/, '')) => ({
  id,
  name,
  kind,
  calls: 1,
  failed: 0,
  latencyMs: 1,
});
const edge = (source: string, target: string) => ({
  id: `${source}->${target}`,
  source,
  target,
  calls: 1,
  failed: 0,
  latencyMs: 1,
});
const graph: ServiceGraph = {
  nodes: [node('a', 'service'), node('b', 'service'), node('>pg', 'db', 'postgresql'), node('>x', 'external', 'x.com')],
  edges: [edge('a', 'b'), edge('a', '>pg'), edge('b', '>pg'), edge('b', '>x')],
};

describe('hidden nodes in the URL', () => {
  it('round-trips ids, including commas and a dependency prefix', () => {
    const ids = ['a,b', '>pg', 'c'];
    expect(hiddenFromUrl(hiddenToUrl(ids))).toEqual(ids);
  });
  it('no ids removes the key', () => {
    expect(hiddenToUrl([])).toBeUndefined();
    expect(hiddenFromUrl(undefined)).toEqual([]);
    expect(hiddenFromUrl('')).toEqual([]);
  });
  it('drops repeats and survives a malformed escape', () => {
    expect(hiddenFromUrl('a,a,%E0%A4%A')).toEqual(['a', '%E0%A4%A']);
  });
});

describe('hideNodes', () => {
  it('removes the nodes and the edges that touch them', () => {
    const out = hideNodes(graph, ['>pg']);
    expect(out.nodes.map((n) => n.id)).toEqual(['a', 'b', '>x']);
    expect(out.edges.map((e) => e.id)).toEqual(['a->b', 'b->>x']);
  });
  it('returns the same graph when nothing is hidden', () => {
    expect(hideNodes(graph, [])).toBe(graph);
  });
});

describe('dependencyIdsOf', () => {
  it('lists the non-service targets of the service only', () => {
    expect(dependencyIdsOf(graph, 'a')).toEqual(['>pg']);
    expect(dependencyIdsOf(graph, 'b')).toEqual(['>pg', '>x']);
  });
});

describe('toggleHidden and hiddenLabel', () => {
  it('adds once and removes', () => {
    expect(toggleHidden(['a'], 'b', true)).toEqual(['a', 'b']);
    expect(toggleHidden(['a', 'b'], 'a', false)).toEqual(['b']);
    expect(toggleHidden(['a'], 'a', true)).toEqual(['a']);
  });
  it('names a hidden id from the graph or the id', () => {
    expect(hiddenLabel(graph, '>pg')).toBe('postgresql');
    expect(hiddenLabel(graph, '>gone')).toBe('gone');
  });
});
