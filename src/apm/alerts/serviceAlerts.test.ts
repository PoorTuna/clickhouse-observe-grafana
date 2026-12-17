import { ENVIRONMENT_ALL } from '../constants';
import { GraphNode, ServiceGraph } from '../serviceMap/graph';
import { firingAlertCounts, onlyAlerting } from './serviceAlerts';
import { ApmRule, ApmRuleState } from './types';

function rule(uid: string, service: string, environment: string, paused = false): ApmRule {
  return { uid, title: uid, paused, group: 'apm-1', params: { service, environment } as ApmRule['params'] };
}

function state(uid: string, ...instances: string[]): [string, ApmRuleState] {
  const alerts = instances.map((s) => ({ state: s, activeAt: '', value: '', labels: {} }));
  return [uid, { uid, state: 'firing', health: 'ok', lastError: '', lastEvaluation: '', alerts }];
}

describe('firingAlertCounts', () => {
  const rules = [
    rule('a', 'cart', 'prod'),
    rule('b', 'cart', ENVIRONMENT_ALL),
    rule('c', 'pay', 'dev'),
    rule('d', 'pay', 'dev', true),
  ];
  const states = new Map([
    state('a', 'alerting', 'pending'),
    state('b', 'firing'),
    state('c', 'normal'),
    state('d', 'alerting'),
  ]);

  it('counts firing instances per service, not pending, normal or paused', () => {
    expect(Object.fromEntries(firingAlertCounts(rules, states))).toEqual({ cart: 2 });
  });

  it('keeps the rules of the selected environment and of all environments', () => {
    expect(firingAlertCounts(rules, states, 'prod').get('cart')).toBe(2);
    expect(firingAlertCounts(rules, states, 'dev').get('cart')).toBe(1);
  });

  it('is empty without states', () => {
    expect(firingAlertCounts(rules, new Map()).size).toBe(0);
  });
});

describe('onlyAlerting', () => {
  const node = (name: string, kind: GraphNode['kind']): GraphNode => ({
    id: name,
    name,
    kind,
    calls: 1,
    failed: 0,
    latencyMs: null,
  });
  const graph: ServiceGraph = {
    nodes: [node('a', 'service'), node('b', 'service'), node('db', 'database' as GraphNode['kind'])],
    edges: [
      { id: 'a>b', source: 'a', target: 'b', calls: 1, failed: 0 },
      { id: 'a>db', source: 'a', target: 'db', calls: 1, failed: 0 },
    ] as ServiceGraph['edges'],
  };

  it('keeps the alerting services and the edges between them', () => {
    const out = onlyAlerting(
      graph,
      new Map([
        ['a', 1],
        ['b', 2],
      ])
    );
    expect(out.nodes.map((n) => n.name)).toEqual(['a', 'b']);
    expect(out.edges.map((e) => e.id)).toEqual(['a>b']);
  });
});
