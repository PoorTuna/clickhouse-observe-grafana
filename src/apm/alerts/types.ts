import { WindowUnit } from './constants';

export type AlertKind = 'latency' | 'failedRate' | 'errorCount' | 'baseline';
export type LatencyAggregation = 'avg' | 'p95' | 'p99';
/** Kibana's "Group alerts by" fields. */
export type GroupByField = 'service.name' | 'service.environment' | 'transaction.type' | 'transaction.name';

/** What a rule stores (Kibana: serviceName, environment, transactionType, transactionName, aggregationType, threshold, window). */
export interface RuleParams {
  kind: AlertKind;
  name: string;
  service: string;
  /** ENVIRONMENT_ALL / ENVIRONMENT_NOT_DEFINED / a name. */
  environment: string;
  /** '' = every type. Not used by error count rules. */
  transactionType: string;
  /** '' = every transaction. Not used by error count rules. */
  transactionName: string;
  aggregation: LatencyAggregation;
  threshold: number;
  windowSize: number;
  windowUnit: WindowUnit;
  intervalMinutes: number;
  alertDelay: number;
  /** Grafana contact point; '' = the notification policy tree decides. */
  contactPoint: string;
  /** Fields that split the rule into one alert per value (Kibana groupBy). Missing in rules saved before. */
  groupBy?: GroupByField[];
  /** KQL filter as typed ('' = none) and its SQL condition on the raw spans, compiled when the rule is saved. */
  kql?: string;
  kqlCondition?: string;
  /** Rule tags (Kibana: `apm`, `service.name:<service>` by default). */
  tags?: string[];
  /** Markdown runbook shown with the alert (Kibana: investigation guide); kept in the rule's description annotation. */
  guide?: string;
  /** Dashboards related to the rule (Kibana: related dashboards). */
  dashboards?: Array<{ uid: string; title: string }>;
}

/** A rule as the Alerts tab shows it. */
export interface ApmRule {
  uid: string;
  title: string;
  params: RuleParams;
  paused: boolean;
  group: string;
}

/** An evaluated rule: the Grafana state plus its firing / pending alert instances. */
export interface ApmRuleState {
  uid: string;
  /** Grafana rule health / state: inactive, pending, firing. */
  state: string;
  health: string;
  lastError: string;
  lastEvaluation: string;
  alerts: ApmAlertInstance[];
}

/** One state transition of an alert instance, from Grafana's alert state history. */
export interface AlertHistoryEvent {
  ruleUid: string;
  /** Epoch ms of the transition. */
  time: number;
  prevState: string;
  newState: string;
  labels: Record<string, string>;
  /** Annotation text (carries the values at the transition). */
  text: string;
}

/** An alert instance that fired and went back to normal. */
export interface RecoveredAlert {
  ruleUid: string;
  labels: Record<string, string>;
  /** Epoch ms the alert started firing (0 when the history does not reach back to it) and recovered. */
  start: number;
  end: number;
}

export interface ApmAlertInstance {
  state: string;
  activeAt: string;
  /** The metric value that crossed the threshold. */
  value: string;
  labels: Record<string, string>;
}
