import { isTabShown } from '../pages/ServicePage';
import { serviceTabsQuery, toServiceTabs } from '../contracts/serviceTabs';

describe('serviceTabsQuery', () => {
  it('scans the three metric tables of the service without derived rows', () => {
    const sql = serviceTabsQuery({ database: 'otel', service: "it's" }).sql;
    expect(sql.match(/UNION ALL/g)).toHaveLength(2);
    expect(sql).toContain(`ScopeName != 'spanmetricsconnector'`);
    expect(sql).toContain(`ResourceAttributes['container.id'] != ''`);
    expect(sql).toContain(`startsWith(MetricName, 'system.')`);
  });

  it('maps no row and flags', () => {
    expect(toServiceTabs(undefined)).toEqual({ metrics: false, infrastructure: false });
    expect(toServiceTabs({ metrics: 1, infra: 0 })).toEqual({ metrics: true, infrastructure: false });
    expect(toServiceTabs({ metrics: '1', infra: '1' })).toEqual({ metrics: true, infrastructure: true });
  });
});

describe('isTabShown', () => {
  const none = { metrics: false, infrastructure: false };
  it('hides Metrics and Infrastructure without data, keeps the open one and shows while unknown', () => {
    expect(isTabShown('metrics', 'overview', {}, none)).toBe(false);
    expect(isTabShown('infrastructure', 'overview', {}, none)).toBe(false);
    expect(isTabShown('metrics', 'metrics', {}, none)).toBe(true);
    expect(isTabShown('metrics', 'overview', {}, undefined)).toBe(true);
    expect(isTabShown('metrics', 'overview', {}, { metrics: true, infrastructure: false })).toBe(true);
    expect(isTabShown('errors', 'overview', {}, none)).toBe(true);
  });
  it('hides Logs without a logs view', () => {
    expect(isTabShown('logs', 'logs', null, undefined)).toBe(false);
  });
});
