import { EdgeStat } from '../contracts/serviceMap';
import {
  applyMapFilters,
  DEFAULT_MAX_VISIBLE,
  filtersFromUrl,
  filtersToUrl,
  MapFilters,
  MORE_DEPENDENCIES_ID,
  nodeSetChangedALot,
} from './filters';
import { buildServiceGraph } from './graph';

const NONE: MapFilters = { kinds: [], health: [], alertsOnly: false, services: [], text: '', maxVisible: null };
const NO_ALERTS = new Map<string, number>();

function edge(source: string, target: string, calls: number, failed = 0, extra: Partial<EdgeStat> = {}): EdgeStat {
  return {
    source,
    target,
    calls,
    failed,
    latencyMs: 10,
    dependency: false,
    depType: 'external',
    ...extra,
  } as EdgeStat;
}

// ingress -> web -> api (failing 10 %) -> pg (db) and api -> kafka (messaging); web -> stripe (external); other -> cache (db)
const GRAPH = buildServiceGraph(
  [
    edge('ingress', 'web', 200),
    edge('web', 'api', 100, 10),
    edge('api', 'pg', 80, 0, { dependency: true, depType: 'db', subtype: 'postgresql' }),
    edge('api', 'kafka', 40, 1, { dependency: true, depType: 'messaging', subtype: 'kafka' }),
    edge('web', 'stripe', 20, 0, { dependency: true, depType: 'external' }),
    edge('other', 'cache', 5, 0, { dependency: true, depType: 'db', subtype: 'redis' }),
  ],
  { group: false }
);

const names = (f: Partial<MapFilters>, alerts: ReadonlyMap<string, number> = NO_ALERTS) =>
  applyMapFilters(GRAPH, { ...NONE, ...f }, { alertCounts: alerts })
    .graph.nodes.map((n) => n.name)
    .sort();

describe('applyMapFilters', () => {
  it('keeps everything without filters', () => {
    const r = applyMapFilters(GRAPH, NONE, { alertCounts: NO_ALERTS });
    expect(r.shown).toBe(r.total);
    expect(r.graph.edges).toHaveLength(GRAPH.edges.length);
  });

  it('hides a kind and the edges to it', () => {
    const r = applyMapFilters(
      GRAPH,
      { ...NONE, kinds: ['service', 'messaging', 'external'] },
      { alertCounts: NO_ALERTS }
    );
    expect(r.graph.nodes.map((n) => n.name)).not.toContain('pg');
    expect(r.graph.nodes.map((n) => n.name)).not.toContain('cache');
    expect(r.graph.edges.every((e) => e.target !== 'pg' && e.target !== 'cache' && !e.target.includes('pg'))).toBe(
      true
    );
    expect(r.shown).toBe(r.total - 2);
  });

  it('filters by health group', () => {
    expect(names({ health: ['critical'] })).toEqual(['api']);
    expect(names({ health: ['warning'] })).toEqual(['kafka']);
    expect(names({ health: ['warning', 'critical'] })).toEqual(['api', 'kafka']);
  });

  it('keeps only services with firing alerts', () => {
    expect(names({ alertsOnly: true }, new Map([['api', 2]]))).toEqual(['api']);
  });

  it('selected services keep the dependencies they call', () => {
    expect(names({ services: ['api'] })).toEqual(['api', 'kafka', 'pg']);
  });

  it('matches names case-insensitively', () => {
    expect(names({ text: ' STR' })).toEqual(['stripe']);
  });

  it('keeps the busiest nodes (calls in or out) under a cap and groups the cut dependencies', () => {
    const r = applyMapFilters(GRAPH, { ...NONE, maxVisible: 3 }, { alertCounts: NO_ALERTS });
    const kept = r.graph.nodes.map((n) => n.name);
    // ingress receives nothing but sends 200: an entry service is never the first one cut
    expect(kept).toEqual(expect.arrayContaining(['ingress', 'web', 'api']));
    const group = r.graph.nodes.find((n) => n.id === MORE_DEPENDENCIES_ID);
    expect(group?.name).toBe('4 more dependencies');
    expect(group?.members).toEqual(['cache', 'kafka', 'pg', 'stripe']);
    expect(r.groupedDependencies).toBe(4);
    // callers keep one edge each into the group, summed
    const into = r.graph.edges.filter((e) => e.target === MORE_DEPENDENCIES_ID);
    expect(into.map((e) => [e.source, e.calls]).sort()).toEqual([
      ['api', 120],
      ['web', 20],
    ]);
    expect(r.shown).toBe(3);
  });

  it('draws the cut dependencies once revealed', () => {
    const r = applyMapFilters(
      GRAPH,
      { ...NONE, maxVisible: 3 },
      { alertCounts: NO_ALERTS, showHiddenDependencies: true }
    );
    expect(r.graph.nodes.find((n) => n.id === MORE_DEPENDENCIES_ID)).toBeUndefined();
    expect(r.graph.nodes.map((n) => n.name)).toEqual(expect.arrayContaining(['kafka', 'stripe']));
  });

  it('drops a service beyond the cap instead of grouping it', () => {
    const r = applyMapFilters(GRAPH, { ...NONE, kinds: ['service'], maxVisible: 2 }, { alertCounts: NO_ALERTS });
    expect(r.graph.nodes.map((n) => n.name).sort()).toEqual(['ingress', 'web']);
    expect(r.graph.nodes.some((n) => n.id === MORE_DEPENDENCIES_ID)).toBe(false);
    expect(r.cut).toBe(2);
  });
});

describe('filters in the URL', () => {
  it('round-trips and drops defaults', () => {
    const f: MapFilters = {
      ...NONE,
      kinds: ['service', 'external'],
      health: ['critical'],
      services: ['a', 'b'],
      text: 'x',
      maxVisible: 10,
    };
    const url = filtersToUrl(f);
    expect(filtersFromUrl((k) => url[k])).toEqual(f);
    expect(
      Object.values(filtersToUrl({ ...NONE, maxVisible: DEFAULT_MAX_VISIBLE })).every((v) => v === undefined)
    ).toBe(true);
  });

  it('ignores unknown values and reads all as no cap', () => {
    const f = filtersFromUrl((k) => ({ mkinds: 'service,nope', mmax: 'all' })[k as string]);
    expect(f.kinds).toEqual(['service']);
    expect(f.maxVisible).toBeNull();
  });
});

describe('nodeSetChangedALot', () => {
  it('refits only when more than half the larger set is not shared', () => {
    const a = new Set(['1', '2', '3', '4']);
    expect(nodeSetChangedALot(a, new Set(['1', '2', '3']))).toBe(false);
    expect(nodeSetChangedALot(a, new Set(['1', '2']))).toBe(false);
    expect(nodeSetChangedALot(a, new Set(['1']))).toBe(true);
    expect(nodeSetChangedALot(a, new Set(['1', '2', '9', '10', '11']))).toBe(true);
  });
});
