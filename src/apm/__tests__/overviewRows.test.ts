import { DependencyRow } from '../contracts/dependencies';
import { ErrorGroup } from '../contracts/errors';
import { ErrorLogGroup } from '../contracts/logs';
import {
  byImpact,
  mapNeighbours,
  nextSort,
  pageOf,
  searchErrorRows,
  sortRows,
  topDependencies,
  topErrorRows,
} from '../components/overview/overviewRows';
import { GraphEdge, GraphNode, ServiceGraph } from '../serviceMap/graph';

const group = (id: string, occurrences: number, lastSeen = 1): ErrorGroup => ({
  groupId: id,
  occurrences,
  lastSeen,
  message: `boom ${id}\nstack`,
  type: 'Err',
  handled: true,
  traceId: 't',
});
const logGroup = (type: string, count: number): ErrorLogGroup => ({
  service: 's',
  type,
  message: '',
  count,
  lastSeen: 5,
  sampleTraceId: 'tr',
  sampleSpanId: 'sp',
});

describe('topErrorRows', () => {
  it('merges span groups and log-only errors, most occurrences first, limited', () => {
    const rows = topErrorRows([group('a', 3), group('b', 9)], [logGroup('LogErr', 5)], 2);
    expect(rows.map((r) => r.key)).toEqual(['b', 'log/LogErr']);
    expect(rows[0]).toMatchObject({ title: 'boom b', groupId: 'b', source: 'span' });
    expect(rows[1]).toMatchObject({ title: 'LogErr', traceId: 'tr', source: 'log' });
  });
});

describe('topDependencies', () => {
  it('sorts by impact then total time', () => {
    const d = (name: string, impact: number, totalMs: number) => ({ name, impact, totalMs }) as DependencyRow;
    expect(topDependencies([d('a', 1, 1), d('b', 5, 1), d('c', 5, 9)], 2).map((r) => r.name)).toEqual(['c', 'b']);
  });
});

describe('mapNeighbours', () => {
  const node = (name: string, kind: GraphNode['kind'] = 'service'): GraphNode => ({
    id: name,
    name,
    kind,
    calls: 0,
    failed: 0,
    latencyMs: null,
  });
  const edge = (source: string, target: string, calls: number, failed = 0): GraphEdge => ({
    id: `${source}>${target}`,
    source,
    target,
    calls,
    failed,
    latencyMs: 10,
  });
  it('splits callers and callees and computes the failed rate', () => {
    const graph: ServiceGraph = {
      nodes: [node('me'), node('up'), node('down'), node('db', 'db')],
      edges: [edge('up', 'me', 4, 1), edge('me', 'down', 10), edge('me', 'db', 20, 2)],
    };
    const n = mapNeighbours(graph, 'me');
    expect(n.upstream.map((x) => [x.name, x.failureRate])).toEqual([['up', 0.25]]);
    expect(n.downstream.map((x) => x.name)).toEqual(['db', 'down']);
  });
  it('uses each direction of a two-way edge', () => {
    const two: GraphEdge = {
      ...edge('me', 'peer', 10),
      bidirectional: true,
      forward: { calls: 10, failed: 0, latencyMs: 1 },
      reverse: { calls: 3, failed: 0, latencyMs: 2 },
    };
    const n = mapNeighbours({ nodes: [node('me'), node('peer')], edges: [two] }, 'me');
    expect(n.downstream[0].calls).toBe(10);
    expect(n.upstream[0].calls).toBe(3);
  });
  it('is empty for an unknown service', () => {
    expect(mapNeighbours({ nodes: [], edges: [] }, 'x')).toEqual({ upstream: [], downstream: [] });
  });
});

describe('overview table helpers', () => {
  const rows = topErrorRows([group('a', 3, 10), group('b', 9, 5), group('c', 1, 20)], []);

  it('nextSort starts a new column most first, then flips', () => {
    const s = nextSort({ key: 'occurrences', direction: 'desc' }, 'lastSeen');
    expect(s).toEqual({ key: 'lastSeen', direction: 'desc' });
    expect(nextSort(s, 'lastSeen').direction).toBe('asc');
  });

  it('sortRows sorts both ways and keeps nulls last', () => {
    const items = [{ v: 2 }, { v: null }, { v: 5 }];
    expect(sortRows(items, (i) => i.v, 'desc').map((i) => i.v)).toEqual([5, 2, null]);
    expect(sortRows(items, (i) => i.v, 'asc').map((i) => i.v)).toEqual([2, 5, null]);
    expect(sortRows(rows, (r) => r.lastSeen, 'desc').map((r) => r.key)).toEqual(['c', 'a', 'b']);
  });

  it('searchErrorRows matches message or type, case-insensitively', () => {
    expect(searchErrorRows(rows, 'BOOM b').map((r) => r.key)).toEqual(['b']);
    expect(searchErrorRows(rows, 'err')).toHaveLength(3);
    expect(searchErrorRows(rows, '  ')).toHaveLength(3);
    expect(searchErrorRows(rows, 'nope')).toEqual([]);
  });

  it('pageOf pages by five and clamps the page', () => {
    const many = Array.from({ length: 12 }, (_, i) => i);
    expect(pageOf(many, 1).rows).toEqual([0, 1, 2, 3, 4]);
    expect(pageOf(many, 3)).toMatchObject({ rows: [10, 11], page: 3, pages: 3 });
    expect(pageOf(many, 9).page).toBe(3);
    expect(pageOf([], 1)).toEqual({ rows: [], page: 1, pages: 1 });
  });

  it('byImpact orders by impact, ties by time spent', () => {
    const d = (name: string, impact: number, totalMs: number) => ({ name, impact, totalMs }) as DependencyRow;
    expect(byImpact([d('a', 1, 1), d('b', 5, 1), d('c', 5, 9)]).map((r) => r.name)).toEqual(['c', 'b', 'a']);
  });
});
