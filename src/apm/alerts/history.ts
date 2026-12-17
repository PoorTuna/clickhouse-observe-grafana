/**
 * Recovered alerts from Grafana's alert state history. The rules API lists only instances that are
 * firing or pending now, so "Recovered" is rebuilt from the transitions: an instance whose latest
 * transition is Alerting -> Normal has recovered (its start is the transition into Alerting).
 */
import { AlertHistoryEvent, RecoveredAlert } from './types';

const ALERTING = 'alerting';
const PENDING = 'pending';
const NORMAL = 'normal';

/** One recovered episode per rule instance (the latest), newest recovery first. Instances active again are not listed. */
export function recoveredAlerts(events: AlertHistoryEvent[]): RecoveredAlert[] {
  const byInstance = new Map<string, AlertHistoryEvent[]>();
  for (const e of events) {
    const key = `${e.ruleUid}/${labelKey(e.labels)}`;
    byInstance.set(key, [...(byInstance.get(key) ?? []), e]);
  }
  const out: RecoveredAlert[] = [];
  for (const list of byInstance.values()) {
    const sorted = [...list].sort((a, b) => a.time - b.time);
    const last = sorted[sorted.length - 1];
    if (!is(last.newState, NORMAL) || !(is(last.prevState, ALERTING) || is(last.prevState, PENDING))) {
      continue;
    }
    const started = [...sorted].reverse().find((e) => is(e.newState, ALERTING));
    out.push({ ruleUid: last.ruleUid, labels: last.labels, start: started?.time ?? 0, end: last.time });
  }
  return out.sort((a, b) => b.end - a.end);
}

/** Stable key of an instance's labels. */
export function labelKey(labels: Record<string, string>): string {
  return JSON.stringify(Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)));
}

/** State names come as "Alerting", "Normal (NoData)", "Pending"...: compare the leading word. */
function is(state: string, name: string): boolean {
  return state.toLowerCase().startsWith(name);
}
