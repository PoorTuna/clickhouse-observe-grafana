import { GraphNode } from '../../graph';
import { edgeSparkScope, nodeSparkScope, seriesOf } from './sparkScope';

const n = (kind: GraphNode['kind'], name: string, members?: string[]): GraphNode => ({
  id: name,
  name,
  kind,
  calls: 1,
  failed: 0,
  latencyMs: 1,
  members,
});

describe('spark scope', () => {
  it('a service is charted, a dependency is not', () => {
    expect(nodeSparkScope(n('service', 'a'))).toEqual({ kind: 'service', service: 'a' });
    expect(nodeSparkScope(n('db', 'pg'))).toBeUndefined();
  });
  it('edges to a service, a dependency and a group', () => {
    expect(edgeSparkScope(n('service', 'a'), n('service', 'b'))).toEqual({
      kind: 'edgeToService',
      source: 'a',
      target: 'b',
    });
    expect(edgeSparkScope(n('service', 'a'), n('db', 'pg'))).toEqual({
      kind: 'edgeToDependency',
      source: 'a',
      destinations: ['pg'],
    });
    expect(edgeSparkScope(n('service', 'a'), n('group', 'g', ['x', 'y']))).toEqual({
      kind: 'edgeToDependency',
      source: 'a',
      destinations: ['x', 'y'],
    });
  });
  it('a topic -> consumer edge has no caller', () => {
    expect(edgeSparkScope(n('messaging', 'kafka'), n('service', 'c'))).toBeUndefined();
  });
});

describe('seriesOf', () => {
  it('draws the three series with call-weighted totals', () => {
    const [latency, throughput, failed] = seriesOf([
      { time: 0, latencyMs: 10, throughput: 30, failureRate: 0 },
      { time: 1, latencyMs: 30, throughput: 10, failureRate: 0.4 },
    ]);
    expect(latency.values).toEqual([10, 30]);
    expect(throughput.values).toEqual([30, 10]);
    expect(failed.values).toEqual([0, 0.4]);
    expect(latency.total).toBe('15 ms');
    expect(failed.total).toBe('10 %');
  });
  it('no points: totals read as empty', () => {
    expect(seriesOf([]).map((s) => s.values)).toEqual([[], [], []]);
  });
});
