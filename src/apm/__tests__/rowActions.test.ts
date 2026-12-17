import { dateTime } from '@grafana/data';
import { buildRowActions, nameOf, RowActionContext, RowTarget } from '../rowActions';

const range = { from: dateTime(0), to: dateTime(1000), raw: { from: 'now-1h', to: 'now' } };
const tracesView = { id: 'traces', columns: { timestamp: 'Timestamp', serviceName: 'ServiceName', body: 'Body' } };
const logsView = { id: 'logs', columns: { timestamp: 'Timestamp', serviceName: 'ServiceName', body: 'Body' } };

const ctx = (over: Partial<RowActionContext> = {}): RowActionContext => ({
  locationSearch: 'ds=x&from=now-1h&to=now&sample=3&trace=t1',
  scope: { view: tracesView as never, search: '', filters: [], timeRange: range },
  search: { search: '', filters: [], timeRange: range } as never,
  environment: 'ENVIRONMENT_ALL',
  logsView: logsView as never,
  ...over,
});

const service: RowTarget = { kind: 'service', service: 'checkout', transactionType: 'request' };
const txn: RowTarget = {
  kind: 'transaction',
  service: 'checkout',
  name: 'POST /api/checkout',
  transactionType: 'request',
};
const dep: RowTarget = { kind: 'dependency', name: 'postgresql' };
const ids = (t: RowTarget, c = ctx()) => buildRowActions(t, c).map((i) => i.id);
const find = (t: RowTarget, id: string, c = ctx()) => buildRowActions(t, c).find((i) => i.id === id)!;

describe('row actions menu', () => {
  it('offers every item for a service and a transaction', () => {
    const all = ['open', 'discover', 'logs', 'rule-latency', 'rule-failedRate', 'rule-errorCount', 'map', 'copy'];
    expect(ids(service)).toEqual(all);
    expect(ids(txn)).toEqual(all);
  });

  it('offers only open, Discover, map and copy for a dependency', () => {
    expect(ids(dep)).toEqual(['open', 'discover', 'map', 'copy']);
  });

  it('drops the logs item without a logs data view', () => {
    expect(ids(service, ctx({ logsView: null }))).not.toContain('logs');
  });

  it('opens a service with its transaction type and a transaction without the previous selection', () => {
    const svc = find(service, 'open').run as unknown as { url: string };
    expect(svc.url).toContain('/services/checkout/overview?');
    expect(svc.url).toContain('type=request');
    const t = find(txn, 'open').run as unknown as { url: string };
    expect(t.url).toContain('/services/checkout/transactions/view?');
    expect(t.url).toContain('POST+%2Fapi%2Fcheckout');
    expect(t.url).not.toContain('trace=');
    expect(t.url).not.toContain('sample=');
    const d = find(dep, 'open').run as unknown as { url: string };
    expect(d.url).toContain('/dependencies/overview?');
    expect(d.url).toContain('dep=postgresql');
  });

  it('prefills the rule from the row: service, type and transaction name', () => {
    const run = find(txn, 'rule-latency').run as unknown as { params: Record<string, unknown> };
    expect(run.params).toMatchObject({
      kind: 'latency',
      service: 'checkout',
      transactionType: 'request',
      transactionName: 'POST /api/checkout',
    });
    const svc = find(service, 'rule-failedRate').run as unknown as { params: Record<string, unknown> };
    expect(svc.params).toMatchObject({ kind: 'failedRate', service: 'checkout', transactionName: '' });
  });

  it('error count rules are per service, not per transaction', () => {
    const run = find(txn, 'rule-errorCount').run as unknown as { params: Record<string, unknown> };
    expect(run.params).toMatchObject({
      kind: 'errorCount',
      service: 'checkout',
      transactionName: '',
      transactionType: '',
    });
  });

  it('focuses the map on the service or the dependency', () => {
    expect((find(txn, 'map').run as unknown as { url: string }).url).toContain('focus=checkout');
    expect((find(dep, 'map').run as unknown as { url: string }).url).toContain('focus=postgresql');
  });

  it('hands off to Discover on the service, the transaction and the destination', () => {
    expect(decodeURIComponent((find(txn, 'discover').run as unknown as { url: string }).url)).toContain(
      'POST+/api/checkout'
    );
    expect(decodeURIComponent((find(dep, 'discover').run as unknown as { url: string }).url)).toContain('postgresql');
  });

  it('copies the row name', () => {
    expect(find(txn, 'copy').run).toEqual({ type: 'copy', text: 'POST /api/checkout' });
    expect(nameOf(service)).toBe('checkout');
    expect(nameOf(dep)).toBe('postgresql');
  });
});
