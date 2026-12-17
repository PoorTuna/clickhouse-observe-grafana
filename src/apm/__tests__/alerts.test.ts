import { executorSource, executorSql } from '../alerts/executors';
import { buildRule, defaultParams, parseRule } from '../alerts/ruleModel';
import { RuleParams } from '../alerts/types';
import { windowSeconds } from '../alerts/window';

const ctx = { service: 'checkout', environment: 'ENVIRONMENT_ALL', transactionType: 'request' };
const params = (over: Partial<RuleParams> = {}): RuleParams => ({ ...defaultParams('latency', ctx), ...over });

describe('alert defaults', () => {
  it('prefills from the page and uses the Kibana defaults', () => {
    const l = defaultParams('latency', ctx);
    expect([l.threshold, l.windowSize, l.windowUnit, l.intervalMinutes, l.alertDelay]).toEqual([1500, 5, 'm', 1, 1]);
    expect(l.name).toBe('Latency threshold | checkout');
    expect(defaultParams('failedRate', ctx).threshold).toBe(30);
    const e = defaultParams('errorCount', ctx);
    expect([e.threshold, e.transactionType]).toEqual([25, '']);
  });
  it('converts windows', () => {
    expect(windowSeconds({ windowSize: 5, windowUnit: 'm' })).toBe(300);
    expect(windowSeconds({ windowSize: 2, windowUnit: 'h' })).toBe(7200);
  });
});

describe('executors', () => {
  it('uses spanmetrics for latency and failed rate, raw for short windows and errors', () => {
    expect(executorSource(params())).toBe('sm');
    expect(executorSource(params({ windowSize: 60, windowUnit: 's' }))).toBe('raw');
    expect(executorSource(defaultParams('errorCount', ctx))).toBe('raw');
  });
  it('latency SM: window delta with the baseline tolerance and the service filter', () => {
    const sql = executorSql('otel', params());
    expect(sql).toContain('traces.span.metrics.duration');
    expect(sql).toContain('t1 - toIntervalSecond(300) + toIntervalSecond(5)');
    expect(sql).toContain("ServiceName = 'checkout'");
    expect(sql).toContain("IN ('SPAN_KIND_SERVER')");
    expect(sql).toContain('round(tot / cnt, 2) AS value');
  });
  it('latency SM p99 interpolates the bucket', () => {
    const sql = executorSql('otel', params({ aggregation: 'p99' }));
    expect(sql).toContain('cnt * 0.99');
    expect(sql).not.toContain('tot / cnt');
  });
  it('failed rate SM splits calls by status code', () => {
    const sql = executorSql('otel', { ...params(), kind: 'failedRate' });
    expect(sql).toContain('traces.span.metrics.calls');
    expect(sql).toContain("sc = 'STATUS_CODE_ERROR'");
    expect(sql).toContain('HAVING failed + ok > 0');
  });
  it('raw latency / failed rate read otel_traces over now() - window', () => {
    const lat = executorSql('otel', params({ windowSize: 1, windowUnit: 'm', aggregation: 'p95', transactionName: 'GET /x' }));
    expect(lat).toContain('quantile(0.95)(Duration)');
    expect(lat).toContain('now64(9) - toIntervalSecond(60)');
    expect(lat).toContain("SpanName = 'GET /x'");
    const fr = executorSql('otel', { ...params({ windowSize: 1, windowUnit: 'm' }), kind: 'failedRate' });
    expect(fr).toContain("countIf(StatusCode = 'Error')");
  });
  it('error count reads exception events, raw', () => {
    const sql = executorSql('otel', defaultParams('errorCount', ctx));
    expect(sql).toContain("has(Events.Name, 'exception')");
    expect(sql).toContain("countEqual(Events.Name, 'exception')");
  });
  it('escapes names and applies the environment', () => {
    const sql = executorSql('otel', params({ service: "o'brien", environment: 'ENVIRONMENT_NOT_DEFINED' }));
    expect(sql).toContain("o\\'brien");
    expect(sql).toContain("= ''");
  });
});

describe('rule model', () => {
  it('builds a three stage Grafana rule and parses it back', () => {
    const p = params({ threshold: 900, alertDelay: 3, intervalMinutes: 2, contactPoint: 'ops-mail' });
    const rule = buildRule(p, { datasourceUid: 'ds1', database: 'otel' }) as Record<string, any>;
    expect(rule.ruleGroup).toBe('apm-2m');
    expect(rule.for).toBe('240s');
    expect(rule.condition).toBe('C');
    expect(rule.notification_settings).toEqual({ receiver: 'ops-mail' });
    expect(rule.data.map((d: { refId: string }) => d.refId)).toEqual(['A', 'B', 'C']);
    expect(rule.data[2].model.conditions[0].evaluator).toEqual({ type: 'gt', params: [900] });
    expect(rule.labels).toMatchObject({ apm: 'true', apm_service: 'checkout', apm_kind: 'apm.transaction_duration' });
    const parsed = parseRule({ ...rule, uid: 'u1' });
    expect(parsed?.params).toEqual(p);
    expect(parsed?.uid).toBe('u1');
  });
  it('ignores rules that are not APM rules', () => {
    expect(parseRule({ uid: 'x', labels: {}, annotations: {} })).toBeNull();
    expect(parseRule({ uid: 'x', labels: { apm: 'true' }, annotations: { apm_params: '{bad' } })).toBeNull();
  });
  it('omits the receiver when no contact point is chosen', () => {
    expect(buildRule(params(), { datasourceUid: 'd', database: 'otel' })).not.toHaveProperty('notification_settings');
  });
});
