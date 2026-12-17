import { serviceDashboardTag, toDashboardRefs } from '../dashboards';
import { serviceNamesQuery } from '../alerts/serviceNames';
import { buildAlertRows, filterRows } from '../alerts/alertRows';
import { labelsOfTags, toHistoryEvent } from '../alerts/api';
import { executorSource, executorSql, rawGroup } from '../alerts/executors';
import { effectiveGroupBy, tagsLabel } from '../alerts/groupBy';
import { recoveredAlerts } from '../alerts/history';
import { buildRule, defaultParams, ruleName, summary } from '../alerts/ruleModel';
import { AlertHistoryEvent, ApmRule, ApmRuleState, RuleParams } from '../alerts/types';

const ctx = { service: 'checkout', environment: 'ENVIRONMENT_ALL', transactionType: 'request' };
const params = (kind: 'latency' | 'failedRate' | 'errorCount', over: Partial<RuleParams> = {}): RuleParams => ({
  ...defaultParams(kind, ctx),
  ...over,
});

describe('rule form defaults', () => {
  it('groups by every field the type offers and tags like Kibana', () => {
    expect(defaultParams('latency', ctx).groupBy).toEqual([
      'service.name',
      'service.environment',
      'transaction.type',
      'transaction.name',
    ]);
    expect(defaultParams('errorCount', ctx).groupBy).toEqual([
      'service.name',
      'service.environment',
      'transaction.name',
    ]);
    expect(defaultParams('latency', ctx).tags).toEqual(['apm', 'service.name:checkout']);
  });
  it('rules saved before the form fields existed group by everything and have no tags label', () => {
    const old = { ...params('latency'), groupBy: undefined, tags: undefined };
    expect(effectiveGroupBy(old)).toHaveLength(4);
    expect(tagsLabel(old.tags)).toBe('');
  });
  it('drops fields the type does not offer', () => {
    expect(effectiveGroupBy({ kind: 'errorCount', groupBy: ['transaction.type', 'service.name'] })).toEqual([
      'service.name',
    ]);
  });
});

describe('rule labels (the badges map alerts to services through these)', () => {
  it('keeps the service, kind and environment labels and adds the tags', () => {
    const rule = buildRule(params('latency', { tags: ['apm', ' team:a ', ''] }), {
      datasourceUid: 'ds',
      database: 'otel',
    }) as Record<string, any>;
    expect(rule.labels).toMatchObject({
      apm: 'true',
      apm_service: 'checkout',
      apm_env: 'ENVIRONMENT_ALL',
      apm_txn_type: 'request',
      apm_tags: 'apm,team:a',
    });
    expect(JSON.parse(rule.annotations.apm_params).groupBy).toHaveLength(4);
  });
  it('mentions the KQL filter in the summary', () => {
    expect(summary(params('failedRate', { kql: 'SpanName:"GET /x"' }))).toContain('(filter: SpanName:"GET /x")');
  });
});

describe('executors with group-by and KQL', () => {
  it('raw: grouped fields are selected and grouped, the others are empty labels', () => {
    const g = rawGroup(params('latency', { groupBy: ['service.name', 'transaction.name'] }));
    expect(g.select).toContain('ServiceName AS service');
    expect(g.select).toContain('SpanName AS transaction');
    expect(g.select).toContain("'' AS environment");
    expect(g.select).toContain("'' AS type");
    expect(g.groupBy).toBe('GROUP BY service, transaction');
  });
  it('raw: every field groups by its own expression', () => {
    const g = rawGroup(params('failedRate'));
    expect(g.select).toContain('deployment.environment.name');
    expect(g.select).toContain("'messaging'");
    expect(g.groupBy).toBe('GROUP BY service, environment, type, transaction');
  });
  it('no group-by gives one row and no GROUP BY, only when something matched', () => {
    const sql = executorSql('otel', params('latency', { windowSize: 1, groupBy: [] }));
    expect(sql).not.toContain('GROUP BY');
    expect(sql).toContain('HAVING count() > 0');
  });
  it('a KQL condition forces raw spans and is ANDed in parentheses, for every type', () => {
    const kql = { kqlCondition: "SpanName = 'GET /x' OR StatusCode = 'Error'" };
    for (const kind of ['latency', 'failedRate', 'errorCount'] as const) {
      const p = params(kind, kql);
      expect(executorSource(p)).toBe('raw');
      expect(executorSql('otel', p)).toContain("AND (SpanName = 'GET /x' OR StatusCode = 'Error')");
    }
  });
  it('spanmetrics: groups through the g CTE with environment, type and name labels', () => {
    const sql = executorSql('otel', params('latency', { groupBy: ['service.name', 'transaction.type'] }));
    expect(sql).toContain('svc AS gsvc');
    expect(sql).toContain("'' AS gname");
    expect(sql).toContain('AS gtype');
    expect(sql).toContain('gtype AS type');
    expect(sql).toContain('GROUP BY svc, multiIf(');
    const fr = executorSql('otel', params('failedRate', { groupBy: ['transaction.name'] }));
    expect(fr).toContain('name AS gname');
    expect(fr).toContain('GROUP BY name');
  });
  it('error count groups by environment and transaction name', () => {
    const sql = executorSql('otel', params('errorCount', { groupBy: ['service.name', 'transaction.name'] }));
    expect(sql).toContain('SpanName AS transaction');
    expect(sql).toContain('HAVING value > 0');
  });
});

const event = (time: number, prev: string, next: string, over: Partial<AlertHistoryEvent> = {}): AlertHistoryEvent => ({
  ruleUid: 'r1',
  time,
  prevState: prev,
  newState: next,
  labels: { service: 'checkout', transaction: 'GET /a' },
  text: '',
  ...over,
});

describe('recovered alerts from the state history', () => {
  it('an instance whose last transition is Alerting -> Normal has recovered, from its Alerting start', () => {
    const out = recoveredAlerts([
      event(300, 'Alerting', 'Normal'),
      event(100, 'Normal', 'Pending'),
      event(200, 'Pending', 'Alerting'),
    ]);
    expect(out).toEqual([
      { ruleUid: 'r1', labels: { service: 'checkout', transaction: 'GET /a' }, start: 200, end: 300 },
    ]);
  });
  it('is not recovered while it fires again, or when it never fired', () => {
    expect(recoveredAlerts([event(100, 'Alerting', 'Normal'), event(200, 'Normal', 'Alerting')])).toEqual([]);
    expect(recoveredAlerts([event(100, 'Normal', 'Normal (NoData)')])).toEqual([]);
  });
  it('keeps instances apart by labels and sorts newest recovery first', () => {
    const out = recoveredAlerts([
      event(100, 'Alerting', 'Normal'),
      event(300, 'Alerting', 'Normal (NoData)', { labels: { transaction: 'GET /b' } }),
    ]);
    expect(out.map((r) => r.end)).toEqual([300, 100]);
  });
});

const rule = { uid: 'r1', title: 'Latency', params: params('latency'), paused: false, group: 'apm-1m' } as ApmRule;
const states = new Map<string, ApmRuleState>([
  [
    'r1',
    {
      uid: 'r1',
      state: 'firing',
      health: 'ok',
      lastError: '',
      lastEvaluation: '',
      alerts: [
        {
          state: 'alerting',
          activeAt: '2026-01-01T00:00:00Z',
          value: '2100.5',
          labels: { service: 'checkout', transaction: 'GET /a' },
        },
      ],
    },
  ],
]);

describe('Alerts tab rows', () => {
  const recovered = [
    { ruleUid: 'r1', labels: { service: 'checkout', transaction: 'GET /b' }, start: 1000, end: 61_000 },
  ];
  const rows = buildAlertRows([rule], states, recovered, Date.parse('2026-01-01T00:01:00Z'));
  it('maps firing instances with value, group and duration', () => {
    const firing = rows.find((r) => r.status === 'firing')!;
    expect([firing.value, firing.group, firing.durationMs]).toEqual([2100.5, 'GET /a', 60_000]);
    expect(firing.reason).toBe('Latency threshold: 2100.5 ms is above 1500');
  });
  it('adds recovered rows, except for an instance that is active again', () => {
    expect(rows.filter((r) => r.status === 'recovered')).toHaveLength(1);
    const again = buildAlertRows(
      [rule],
      states,
      [{ ...recovered[0], labels: { service: 'checkout', transaction: 'GET /a' } }],
      0
    );
    expect(again.filter((r) => r.status === 'recovered')).toHaveLength(0);
  });
  it('filters by status and rule type', () => {
    expect(filterRows(rows, 'active', 'all').map((r) => r.status)).toEqual(['firing']);
    expect(filterRows(rows, 'recovered', 'all').map((r) => r.status)).toEqual(['recovered']);
    expect(filterRows(rows, 'all', 'all')).toHaveLength(2);
    expect(filterRows(rows, 'all', 'errorCount')).toHaveLength(0);
  });
});

describe('alert history from Grafana 13 annotations', () => {
  // Shape captured from /api/annotations?type=alert on the lab Grafana (a probe rule fired, then recovered).
  const fired = {
    alertId: 6,
    alertName: 'zz history probe',
    newState: 'Alerting',
    prevState: 'Normal',
    time: 1797477030000,
    tags: ['alertname:zz history probe', 'apm_service:probe', 'url:http://x:1/a'],
  };
  const recovered = { ...fired, newState: 'Normal (Updated)', prevState: 'Alerting', time: 1797477100018 };

  it('reads labels from tags (values keep their colons)', () => {
    expect(labelsOfTags(fired.tags)).toEqual({ alertname: 'zz history probe', apm_service: 'probe', url: 'http://x:1/a' });
  });

  it('a fired then "Normal (Updated)" pair is one recovered alert', () => {
    const out = recoveredAlerts([toHistoryEvent(fired, 'uid-1'), toHistoryEvent(recovered, 'uid-1')]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ ruleUid: 'uid-1', start: fired.time, end: recovered.time });
  });
});

describe('rules from the global header menu (no service on screen)', () => {
  it('names the rule after its kind only until a service is picked', () => {
    const blank = defaultParams('latency', { ...ctx, service: '' });
    expect(blank.service).toBe('');
    expect(blank.name).toBe('Latency threshold');
    expect(ruleName('errorCount', 'checkout')).toBe('Error count threshold | checkout');
  });
});

describe('service names for the rule form picker', () => {
  it('reads distinct spanmetrics services and drops blanks', () => {
    const q = serviceNamesQuery('otel');
    expect(q.sql).toContain('SELECT DISTINCT ServiceName');
    expect(q.map([{ service: 'b' }, { service: '' }, { service: 'a' }])).toEqual(['b', 'a']);
  });
});

describe('investigation guide and related dashboards', () => {
  const buildCtx = { datasourceUid: 'ds', database: 'otel' };
  it('stores the guide in the description annotation and omits it when blank', () => {
    const withGuide = buildRule(params('latency', { guide: '# Runbook\nCheck the DB' }), buildCtx) as { annotations: Record<string, string> };
    expect(withGuide.annotations.description).toBe('# Runbook\nCheck the DB');
    const blank = buildRule(params('latency', { guide: '  ' }), buildCtx) as { annotations: Record<string, string> };
    expect(blank.annotations.description).toBeUndefined();
  });
  it('maps dashboard search rows and the service tag', () => {
    expect(serviceDashboardTag('checkout')).toBe('service.name:checkout');
    expect(toDashboardRefs([{ uid: 'a', title: 'A', url: '/d/a/a', tags: ['x'], folderTitle: 'F' }, { title: 'no uid' }])).toEqual([
      { uid: 'a', title: 'A', url: '/d/a/a', tags: ['x'], folder: 'F' },
    ]);
  });
});
