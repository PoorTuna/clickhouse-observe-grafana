/**
 * Grafana Alerting over its HTTP API (same-origin, the viewer's session). Rules are created with
 * `X-Disable-Provenance` so Grafana's own rule editor can still edit them.
 */
import { getBackendSrv } from '@grafana/runtime';
import {
  ALERT_API,
  ALERT_FOLDER_TITLE,
  ALERT_FOLDER_UID,
  ALERT_HISTORY_DAYS,
  ALERT_HISTORY_LIMIT,
  ALERT_VALUE_ANNOTATION,
  CONTACT_POINT_TYPES,
  WINDOW_UNITS,
} from './constants';
import { buildRule, groupName, parseRule } from './ruleModel';
import { AlertHistoryEvent, ApmAlertInstance, ApmRule, ApmRuleState, RuleParams } from './types';

const HEADERS = { 'X-Disable-Provenance': 'true' };
const NOT_FOUND = 404;
const QUIET = { showErrorAlert: false };

export interface RuleContext {
  datasourceUid: string;
  database: string;
}

export async function listApmRules(): Promise<ApmRule[]> {
  const all = await getBackendSrv().get<Array<Record<string, unknown>>>(ALERT_API.rules);
  return all.map(parseRule).filter((r): r is ApmRule => r !== null);
}

export async function createApmRule(params: RuleParams, ctx: RuleContext): Promise<ApmRule | null> {
  await ensureFolder();
  await ensureGroup(params.intervalMinutes);
  const created = await getBackendSrv().post<Record<string, unknown>>(ALERT_API.rules, buildRule(params, ctx), { headers: HEADERS });
  return parseRule(created);
}

export async function updateApmRule(uid: string, params: RuleParams, ctx: RuleContext): Promise<void> {
  await ensureGroup(params.intervalMinutes);
  await getBackendSrv().put(`${ALERT_API.rules}/${encodeURIComponent(uid)}`, { ...buildRule(params, ctx), uid }, { headers: HEADERS });
}

export async function deleteApmRule(uid: string): Promise<void> {
  await getBackendSrv().delete(`${ALERT_API.rules}/${encodeURIComponent(uid)}`, undefined, { headers: HEADERS });
}

/** Pause / resume: PUT the stored rule back with the flag flipped. */
export async function setRulePaused(uid: string, paused: boolean): Promise<void> {
  const url = `${ALERT_API.rules}/${encodeURIComponent(uid)}`;
  const rule = await getBackendSrv().get<Record<string, unknown>>(url);
  await getBackendSrv().put(url, { ...rule, isPaused: paused }, { headers: HEADERS });
}

/** State and firing instances of every rule Grafana evaluates (Prometheus-compatible endpoint), by rule uid. */
export async function listRuleStates(): Promise<Map<string, ApmRuleState>> {
  const res = await getBackendSrv().get<{ data?: { groups?: Array<{ rules?: Array<Record<string, unknown>> }> } }>(ALERT_API.states);
  const out = new Map<string, ApmRuleState>();
  for (const group of res.data?.groups ?? []) {
    for (const r of group.rules ?? []) {
      const uid = String(r.uid ?? '');
      if (!uid) {
        continue;
      }
      out.set(uid, {
        uid,
        state: String(r.state ?? 'inactive'),
        health: String(r.health ?? ''),
        lastError: String(r.lastError ?? ''),
        lastEvaluation: String(r.lastEvaluation ?? ''),
        alerts: ((r.alerts ?? []) as Array<Record<string, unknown>>).map(toInstance),
      });
    }
  }
  return out;
}

/** State transitions of the APM rules over the last days (Grafana's alert state history, as annotations). */
export async function listAlertHistory(rules: Array<Pick<ApmRule, 'uid' | 'title'>>): Promise<AlertHistoryEvent[]> {
  if (rules.length === 0) {
    return [];
  }
  const to = Date.now();
  const from = to - ALERT_HISTORY_DAYS * (WINDOW_UNITS.d * 1000);
  const items = await getBackendSrv().get<Array<Record<string, unknown>>>(
    ALERT_API.history,
    { type: 'alert', from, to, limit: ALERT_HISTORY_LIMIT },
    undefined,
    QUIET
  );
  // Grafana's alert annotations name the rule (alertName) and its numeric id, not its uid: join on the title.
  const uidByTitle = new Map(rules.map((r) => [r.title, r.uid]));
  return items.flatMap((a) => {
    const uid = uidByTitle.get(String(a.alertName ?? ''));
    return uid ? [toHistoryEvent(a, uid)] : [];
  });
}

export async function listContactPoints(): Promise<string[]> {
  const all = await getBackendSrv().get<Array<{ name: string }>>(ALERT_API.contactPoints);
  return Array.from(new Set(all.map((c) => c.name))).sort();
}

export interface NewContactPoint {
  name: string;
  type: (typeof CONTACT_POINT_TYPES)[number];
  /** Email addresses (`;` separated) or the webhook URL. */
  target: string;
}

/** Creates an email or webhook contact point (the only types the air-gapped deployment offers). */
export async function createContactPoint(c: NewContactPoint): Promise<void> {
  const settings = c.type === 'email' ? { addresses: c.target } : { url: c.target };
  await getBackendSrv().post(ALERT_API.contactPoints, { name: c.name, type: c.type, settings }, { headers: HEADERS });
}

async function ensureFolder(): Promise<void> {
  try {
    await getBackendSrv().get(`${ALERT_API.folders}/${ALERT_FOLDER_UID}`, undefined, undefined, QUIET);
  } catch (e) {
    if ((e as { status?: number }).status !== NOT_FOUND) {
      throw e;
    }
    await getBackendSrv().post(ALERT_API.folders, { uid: ALERT_FOLDER_UID, title: ALERT_FOLDER_TITLE });
  }
}

/** A group is created with the interval of the first rule that needs it. */
async function ensureGroup(intervalMinutes: number): Promise<void> {
  const url = `${ALERT_API.folderGroups}/${groupName(intervalMinutes)}`;
  try {
    await getBackendSrv().get(url, undefined, undefined, QUIET);
  } catch (e) {
    if ((e as { status?: number }).status !== NOT_FOUND) {
      throw e;
    }
    await getBackendSrv().put(url, { title: groupName(intervalMinutes), interval: intervalMinutes * 60, rules: [] }, { headers: HEADERS });
  }
}

function toInstance(a: Record<string, unknown>): ApmAlertInstance {
  return {
    // The prometheus-compatible endpoint spells alert states Alerting / Pending / Normal.
    state: String(a.state ?? '').toLowerCase(),
    activeAt: String(a.activeAt ?? ''),
    value: String(((a.annotations ?? {}) as Record<string, string>)[ALERT_VALUE_ANNOTATION] ?? ''),
    labels: (a.labels ?? {}) as Record<string, string>,
  };
}

/** One alert annotation (Grafana 13: states like "Normal (Updated)", the instance labels as "key:value" tags). */
export function toHistoryEvent(a: Record<string, unknown>, ruleUid: string): AlertHistoryEvent {
  return {
    ruleUid,
    time: Number(a.time ?? 0),
    prevState: String(a.prevState ?? ''),
    newState: String(a.newState ?? ''),
    labels: labelsOfTags((a.tags ?? []) as string[]),
    text: String(a.text ?? ''),
  };
}

/** `["alertname:x", "apm_service:checkout"]` -> labels (values may contain ':'). */
export function labelsOfTags(tags: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of tags) {
    const i = t.indexOf(':');
    if (i > 0) {
      out[t.slice(0, i)] = t.slice(i + 1);
    }
  }
  return out;
}
