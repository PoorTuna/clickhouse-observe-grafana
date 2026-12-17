import { investigateItems } from '../investigate';

const ids = (resource: Record<string, string>, service: string | undefined, hasLogsView = true) =>
  investigateItems({ resource, service, hasLogsView }).map((i) => i.id);

describe('investigateItems', () => {
  it('offers only the trace items when the resource has no host or container', () => {
    expect(ids({}, 'cart')).toEqual(['trace-logs', 'trace-discover', 'service-map']);
  });

  it('adds host, container and pod items for the attributes present', () => {
    expect(ids({ 'host.name': 'h1', 'container.id': 'c1', 'k8s.pod.name': 'p1' }, 'cart')).toEqual([
      'container-logs',
      'container-metrics',
      'pod-logs',
      'host-logs',
      'host-metrics',
      'trace-logs',
      'trace-discover',
      'service-map',
    ]);
  });

  it('drops log items without a logs view and map / metrics items without a service', () => {
    expect(ids({ 'host.name': 'h1' }, undefined, false)).toEqual(['trace-discover']);
  });

  it('points metrics at the first instance attribute', () => {
    const items = investigateItems({
      resource: { 'host.name': 'h1', 'service.instance.id': 'i1' },
      service: 'cart',
      hasLogsView: false,
    });
    expect(items.find((i) => i.id === 'host-metrics')?.target).toEqual({ kind: 'metrics', node: 'i1' });
  });
});
