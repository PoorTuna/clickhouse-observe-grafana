/**
 * RuleParams <-> Grafana alert rule. Three stages: A = the executor SQL (ClickHouse datasource,
 * one series per group), B = Reduce (last), C = Threshold (strictly above). No-data is OK (a
 * service that stops sending is not a latency alert); an execution error raises the Error state.
 */
import {
  ALERT_DEFAULTS,
  ALERT_FOLDER_UID,
  ALERT_GUIDE_ANNOTATION,
  ALERT_GROUP_PREFIX,
  ALERT_LABEL,
  ALERT_PARAMS_ANNOTATION,
  ALERT_REF,
  ALERT_RULE_TYPE_ID,
  ALERT_SUMMARY_ANNOTATION,
  ALERT_VALUE_ANNOTATION,
  WINDOW_UNITS,
} from './constants';
import { executorSql } from './executors';
import { defaultTags, groupByOptions, tagsLabel } from './groupBy';
import { AlertKind, ApmRule, RuleParams } from './types';
import { windowSeconds } from './window';

/** Datasource type id of the ClickHouse plugin and the expression pseudo datasource. */
const CLICKHOUSE_DS_TYPE = 'grafana-clickhouse-datasource';
const EXPRESSION_DS = '__expr__';
/** The query reads its own window in SQL; Grafana only needs some range to send. */
const QUERY_RANGE_SECONDS = 600;
/** ClickHouse plugin format enum: 0 = time series. */
const FORMAT_TIME_SERIES = 0;
const NO_DATA_STATE = 'OK';
const EXEC_ERROR_STATE = 'Error';

export const KIND_LABEL: Record<AlertKind, string> = {
  latency: 'Latency threshold',
  failedRate: 'Failed transaction rate threshold',
  errorCount: 'Error count threshold',
  baseline: 'Baseline deviation',
};

export const KIND_UNIT: Record<AlertKind, string> = {
  latency: ALERT_DEFAULTS.latency.unit,
  failedRate: ALERT_DEFAULTS.failedRate.unit,
  errorCount: ALERT_DEFAULTS.errorCount.unit,
  baseline: ALERT_DEFAULTS.baseline.unit,
};

export function defaultParams(kind: AlertKind, ctx: { service: string; environment: string; transactionType: string }): RuleParams {
  return {
    kind,
    name: ruleName(kind, ctx.service),
    service: ctx.service,
    environment: ctx.environment,
    transactionType: kind === 'errorCount' || kind === 'baseline' ? '' : ctx.transactionType,
    transactionName: '',
    aggregation: 'avg',
    threshold: ALERT_DEFAULTS[kind].threshold,
    windowSize: ALERT_DEFAULTS.windowSize,
    windowUnit: ALERT_DEFAULTS.windowUnit,
    intervalMinutes: ALERT_DEFAULTS.intervalMinutes,
    alertDelay: ALERT_DEFAULTS.alertDelay,
    contactPoint: '',
    groupBy: [...groupByOptions(kind)],
    kql: '',
    kqlCondition: '',
    tags: defaultTags(ctx.service),
  };
}

/** Kibana's default rule name; without a service (the global header menu) just the kind. */
export function ruleName(kind: AlertKind, service: string): string {
  return service ? `${KIND_LABEL[kind]} | ${service}` : KIND_LABEL[kind];
}

export function groupName(intervalMinutes: number): string {
  return `${ALERT_GROUP_PREFIX}${intervalMinutes}m`;
}

/** Body of POST/PUT /api/v1/provisioning/alert-rules. */
export function buildRule(params: RuleParams, ctx: { datasourceUid: string; database: string; orgId?: number }): Record<string, unknown> {
  const intervalSeconds = params.intervalMinutes * WINDOW_UNITS.m;
  const range = { from: QUERY_RANGE_SECONDS, to: 0 };
  return {
    orgID: ctx.orgId ?? 1,
    title: params.name,
    folderUID: ALERT_FOLDER_UID,
    ruleGroup: groupName(params.intervalMinutes),
    condition: ALERT_REF.threshold,
    noDataState: NO_DATA_STATE,
    execErrState: EXEC_ERROR_STATE,
    // "Alert after N consecutive matches": pending for (N - 1) evaluations.
    for: `${Math.max(0, params.alertDelay - 1) * intervalSeconds}s`,
    labels: {
      [ALERT_LABEL.apm]: 'true',
      [ALERT_LABEL.kind]: ALERT_RULE_TYPE_ID[params.kind],
      [ALERT_LABEL.service]: params.service,
      ...(params.transactionType ? { [ALERT_LABEL.type]: params.transactionType } : {}),
      [ALERT_LABEL.environment]: params.environment,
      ...(tagsLabel(params.tags) ? { [ALERT_LABEL.tags]: tagsLabel(params.tags) } : {}),
    },
    annotations: {
      [ALERT_PARAMS_ANNOTATION]: JSON.stringify(params),
      [ALERT_SUMMARY_ANNOTATION]: summary(params),
      ...(params.guide?.trim() ? { [ALERT_GUIDE_ANNOTATION]: params.guide } : {}),
      [ALERT_VALUE_ANNOTATION]: `{{ printf "%.2f" $values.${ALERT_REF.reduce}.Value }}`,
    },
    ...(params.contactPoint ? { notification_settings: { receiver: params.contactPoint } } : {}),
    data: [
      {
        refId: ALERT_REF.query,
        relativeTimeRange: range,
        datasourceUid: ctx.datasourceUid,
        model: {
          refId: ALERT_REF.query,
          datasource: { type: CLICKHOUSE_DS_TYPE, uid: ctx.datasourceUid },
          editorType: 'sql',
          format: FORMAT_TIME_SERIES,
          queryType: 'timeseries',
          rawSql: executorSql(ctx.database, params),
          intervalMs: 1000,
          maxDataPoints: 43200,
        },
      },
      {
        refId: ALERT_REF.reduce,
        relativeTimeRange: range,
        datasourceUid: EXPRESSION_DS,
        model: {
          refId: ALERT_REF.reduce,
          datasource: { type: EXPRESSION_DS, uid: EXPRESSION_DS },
          type: 'reduce',
          expression: ALERT_REF.query,
          reducer: 'last',
          settings: { mode: 'dropNN' },
        },
      },
      {
        refId: ALERT_REF.threshold,
        relativeTimeRange: range,
        datasourceUid: EXPRESSION_DS,
        model: {
          refId: ALERT_REF.threshold,
          datasource: { type: EXPRESSION_DS, uid: EXPRESSION_DS },
          type: 'threshold',
          expression: ALERT_REF.reduce,
          conditions: [{ evaluator: { type: 'gt', params: [params.threshold] }, type: 'query' }],
        },
      },
    ],
  };
}

/** One-line description kept in the rule's summary annotation (and so in notifications). */
export function summary(p: RuleParams): string {
  if (p.kind === 'baseline') {
    return `Baseline deviation of ${p.service} is above score ${p.threshold} (same hour of the previous days)`;
  }
  const what =
    p.kind === 'latency' ? `Transaction latency (${p.aggregation})` : p.kind === 'failedRate' ? 'Failed transaction rate' : 'Error count';
  const filtered = p.kql ? ` (filter: ${p.kql})` : '';
  return `${what} of ${p.service}${filtered} is above ${p.threshold} ${KIND_UNIT[p.kind]} over the last ${windowSeconds(p)} s`;
}

/** The APM rule behind a Grafana rule; null for rules that are not ours or whose parameters do not parse. */
export function parseRule(raw: Record<string, unknown>): ApmRule | null {
  const labels = (raw.labels ?? {}) as Record<string, string>;
  const annotations = (raw.annotations ?? {}) as Record<string, string>;
  if (labels[ALERT_LABEL.apm] !== 'true' || !annotations[ALERT_PARAMS_ANNOTATION]) {
    return null;
  }
  try {
    const params = JSON.parse(annotations[ALERT_PARAMS_ANNOTATION]) as RuleParams;
    if (!params.kind || !params.service) {
      return null;
    }
    return { uid: String(raw.uid), title: String(raw.title), params, paused: Boolean(raw.isPaused), group: String(raw.ruleGroup) };
  } catch {
    return null;
  }
}
