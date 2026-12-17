/**
 * The Alerts tab's rows: firing / pending instances from the rules API plus recovered ones from the
 * state history, with the status and rule type filters. Pure: the tab loads, this maps.
 */
import { labelKey } from './history';
import { KIND_LABEL, KIND_UNIT } from './ruleModel';
import { AlertKind, ApmRule, ApmRuleState, RecoveredAlert } from './types';

export type AlertStatus = 'firing' | 'pending' | 'recovered';
export type StatusFilter = 'active' | 'recovered' | 'all';

export interface AlertRow {
  key: string;
  rule: ApmRule;
  status: AlertStatus;
  /** Epoch ms the alert started (0 when unknown). */
  start: number;
  /** Epoch ms it recovered; null while active. */
  end: number | null;
  group: string;
  labels: Record<string, string>;
  /** The metric value that crossed the threshold (null when unknown, e.g. recovered). */
  value: number | null;
  reason: string;
  /** How long it has been (or was) active, ms; 0 when the start is unknown. */
  durationMs: number;
}

const FIRING_STATES = ['firing', 'alerting'];
const GROUP_LABELS = ['environment', 'type', 'transaction'];

export function buildAlertRows(
  rules: ApmRule[],
  states: Map<string, ApmRuleState>,
  recovered: RecoveredAlert[],
  now: number
): AlertRow[] {
  const byUid = new Map(rules.map((r) => [r.uid, r]));
  const rows: AlertRow[] = [];
  const activeKeys = new Set<string>();
  for (const rule of rules) {
    for (const a of states.get(rule.uid)?.alerts ?? []) {
      const status: AlertStatus = FIRING_STATES.includes(a.state) ? 'firing' : 'pending';
      const value = Number(a.value);
      const key = `${rule.uid}/${labelKey(a.labels)}`;
      activeKeys.add(key);
      rows.push({
        key,
        rule,
        status,
        start: Date.parse(a.activeAt) || 0,
        end: null,
        group: groupOf(a.labels, rule),
        labels: a.labels,
        value: a.value !== '' && Number.isFinite(value) ? value : null,
        reason: reason(rule, a.value),
        durationMs: duration(Date.parse(a.activeAt) || 0, now),
      });
    }
  }
  for (const r of recovered) {
    const rule = byUid.get(r.ruleUid);
    const key = `${r.ruleUid}/${labelKey(r.labels)}`;
    if (!rule || activeKeys.has(key)) {
      continue;
    }
    rows.push({
      key: `${key}/recovered`,
      rule,
      status: 'recovered',
      start: r.start,
      end: r.end,
      group: groupOf(r.labels, rule),
      labels: r.labels,
      value: null,
      durationMs: duration(r.start, r.end),
      reason: `${KIND_LABEL[rule.params.kind]} is back below ${rule.params.threshold} ${KIND_UNIT[rule.params.kind]}`,
    });
  }
  return rows;
}

function duration(start: number, end: number): number {
  return start > 0 ? Math.max(0, end - start) : 0;
}

export function filterRows(rows: AlertRow[], status: StatusFilter, kind: AlertKind | 'all'): AlertRow[] {
  return rows.filter((r) => matchesStatus(r.status, status) && (kind === 'all' || r.rule.params.kind === kind));
}

function matchesStatus(s: AlertStatus, filter: StatusFilter): boolean {
  if (filter === 'all') {
    return true;
  }
  return filter === 'recovered' ? s === 'recovered' : s !== 'recovered';
}

/** The group an alert belongs to: its non-service labels joined, the service when it is not split further. */
export function groupOf(labels: Record<string, string>, rule: ApmRule): string {
  const parts = GROUP_LABELS.map((l) => labels[l]).filter(Boolean);
  return parts.length > 0 ? parts.join(' / ') : labels.service || rule.params.service;
}

export function reason(rule: ApmRule, rawValue: string): string {
  const value = Number(rawValue);
  const shown = rawValue !== '' && Number.isFinite(value) ? `${Math.round(value * 100) / 100}` : rawValue;
  return `${KIND_LABEL[rule.params.kind]}: ${shown} ${KIND_UNIT[rule.params.kind]} is above ${rule.params.threshold}`;
}
