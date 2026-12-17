import { diagnosePair, diagnoseService, FINDING_TEXT, missingConnectionsHint } from './diagnose';
import { ServiceGraph } from './graph';

const svc = (id: string) => ({ id, name: id, kind: 'service' as const, calls: 1, failed: 0, latencyMs: 1 });
const edge = (source: string, target: string) => ({
  id: `${source}-${target}`,
  source,
  target,
  calls: 1,
  failed: 0,
  latencyMs: 1,
});
const graph: ServiceGraph = {
  nodes: [svc('a'), svc('b'), svc('c'), svc('lonely')],
  edges: [edge('a', 'b'), edge('b', 'c')],
};
const input = { graph, rum: new Set(['web']), hidden: [] as string[] };

describe('diagnoseService', () => {
  it('a browser service is excluded', () => {
    expect(diagnoseService('web', input)[0].text).toContain(FINDING_TEXT.rum);
  });
  it('a service the map never saw is absent', () => {
    expect(diagnoseService('ghost', input)[0].text).toContain(FINDING_TEXT.absent);
  });
  it('a service without edges explains exit and parent spans', () => {
    const [f] = diagnoseService('lonely', input);
    expect(f.level).toBe('problem');
    expect(f.text).toContain('CLIENT');
  });
  it('tells entry points from leaves', () => {
    expect(diagnoseService('a', input)[0].text).toContain(FINDING_TEXT.noIncoming);
    expect(diagnoseService('c', input)[0].text).toContain(FINDING_TEXT.noOutgoing);
    expect(diagnoseService('b', input)[0].text).toContain(FINDING_TEXT.connected);
  });
  it('notes a hidden node first', () => {
    expect(diagnoseService('a', { ...input, hidden: ['a'] })[0].text).toContain(FINDING_TEXT.hidden);
  });
});

describe('diagnosePair', () => {
  it('finds an edge in either direction', () => {
    expect(diagnosePair('b', 'a', input)[0].text).toBe(FINDING_TEXT.pairFound);
  });
  it('reports a missing pair with both sides', () => {
    const out = diagnosePair('a', 'c', input);
    expect(out[0].text).toBe(FINDING_TEXT.pairMissing);
    expect(out).toHaveLength(3);
  });
  it('rejects the same service twice', () => {
    expect(diagnosePair('a', 'a', input)[0].text).toBe(FINDING_TEXT.same);
  });
});

describe('missingConnectionsHint', () => {
  it('only a problem becomes a hint', () => {
    expect(missingConnectionsHint('lonely', input)).toContain('no connections');
    expect(missingConnectionsHint('b', input)).toBeUndefined();
  });
});
