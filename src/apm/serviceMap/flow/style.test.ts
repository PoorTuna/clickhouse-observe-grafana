import { GraphNode } from '../graph';
import { dependencyIcon, edgeLabelText, edgeWidth, healthOf, nodeSize, serviceBadge } from './style';

const node = (p: Partial<GraphNode>): GraphNode => ({
  id: 'a',
  name: 'cart',
  kind: 'service',
  calls: 0,
  failed: 0,
  latencyMs: null,
  ...p,
});

describe('map style', () => {
  it('healthOf uses absolute thresholds', () => {
    expect(healthOf(0, 0)).toBe('ok');
    expect(healthOf(100, 0)).toBe('ok');
    expect(healthOf(1000, 1)).toBe('warn');
    expect(healthOf(100, 1)).toBe('degraded');
    expect(healthOf(100, 5)).toBe('critical');
  });
  it('nodeSize scales by sqrt between 32 and 60', () => {
    expect(nodeSize(node({ calls: 0 }), 100)).toBe(32);
    expect(nodeSize(node({ calls: 100 }), 100)).toBe(60);
    expect(nodeSize(node({ calls: 25 }), 100)).toBe(46);
    expect(nodeSize(node({ calls: 5 }), 0)).toBe(32);
  });
  it('edgeWidth stays in 1..6', () => {
    expect(edgeWidth(0, 10)).toBe(1);
    expect(edgeWidth(10, 10)).toBe(6);
    expect(edgeWidth(1, 0)).toBe(1);
  });
  it('serviceBadge prefers the language, else the initial', () => {
    expect(serviceBadge(node({ language: 'java' }))).toBe('Jv');
    expect(serviceBadge(node({ language: 'cobol' }))).toBe('C');
  });
  it('dependencyIcon by kind and subtype', () => {
    expect(dependencyIcon(node({ kind: 'db', subtype: 'redis' }))).toBe('bolt');
    expect(dependencyIcon(node({ kind: 'db', subtype: 'postgresql' }))).toBe('database');
    expect(dependencyIcon(node({ kind: 'messaging' }))).toBe('exchange-alt');
    expect(dependencyIcon(node({ kind: 'external', subtype: 'grpc' }))).toBe('link');
    expect(dependencyIcon(node({ kind: 'external' }))).toBe('cloud');
  });
  it('edgeLabelText formats rate and latency', () => {
    const e = { id: 'e', source: 'a', target: 'b', calls: 60, failed: 0, latencyMs: 12.34 };
    expect(edgeLabelText(e, 60)).toBe('60/min · 12 ms');
    expect(edgeLabelText({ ...e, latencyMs: null }, 600)).toBe('6.0/min');
  });
});
