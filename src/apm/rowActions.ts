/**
 * Row "Actions" menu of the APM tables (Kibana's row kebab): the items a service, transaction or
 * dependency row offers. Pure: the component (components/RowActions.tsx) only renders the items and
 * runs their actions.
 *
 * Items exist only where they apply: logs need a logs data view, the log / rule / spans items need
 * a service, a dependency has no rules or logs.
 */
import { DataView } from '../types';
import { prefixRoute } from '../utils/utils.routing';
import { defaultParams } from './alerts/ruleModel';
import { AlertKind, RuleParams } from './alerts/types';
import { APM_ROUTE, APM_URL } from './constants';
import { dependencyDiscoverUrl } from './dependencyHandoff';
import { ApmScope, discoverSpansUrl } from './handoff';
import { discoverLogsUrl } from './pages/ServiceLogsTab';

export type RowActionId =
  'open' | 'discover' | 'logs' | 'rule-latency' | 'rule-failedRate' | 'rule-errorCount' | 'map' | 'copy';

/** What the clicked row stands for. */
export type RowTarget =
  | { kind: 'service'; service: string; transactionType: string }
  | { kind: 'transaction'; service: string; name: string; transactionType: string }
  | { kind: 'dependency'; name: string };

/** What happens when an item is chosen. */
export type RowActionRun =
  { type: 'navigate'; url: string } | { type: 'rule'; params: RuleParams } | { type: 'copy'; text: string };

export interface RowActionItem {
  id: RowActionId;
  label: string;
  /** Items of the same section sit together under its heading; '' = the first, unheaded block. */
  section: string;
  run: RowActionRun;
}

/** The page the row is on. */
export interface RowActionContext {
  /** Current query string: every in-app link keeps the shared search context. */
  locationSearch: string;
  scope: ApmScope;
  /** The APM search state (Discover logs hand-off reads its query, pills and range). */
  search: Parameters<typeof discoverLogsUrl>[2];
  environment: string;
  logsView: DataView | null;
}

export const ROW_ACTION_SECTION = { alerts: 'Alerts' };

const RULE_KINDS: Array<{ kind: AlertKind; id: RowActionId; label: string }> = [
  { kind: 'latency', id: 'rule-latency', label: 'Create latency threshold rule' },
  { kind: 'failedRate', id: 'rule-failedRate', label: 'Create failed transaction rate rule' },
  { kind: 'errorCount', id: 'rule-errorCount', label: 'Create error count rule' },
];
const SELECTION_KEYS = [
  APM_URL.sampleIndex,
  APM_URL.sampleRangeFrom,
  APM_URL.sampleRangeTo,
  APM_URL.traceId,
  APM_URL.spanId,
];

export function buildRowActions(target: RowTarget, ctx: RowActionContext): RowActionItem[] {
  const items: RowActionItem[] = [
    { id: 'open', label: openLabel(target), section: '', run: navigate(openUrl(target, ctx.locationSearch)) },
    { id: 'discover', label: 'View in Discover', section: '', run: navigate(discoverUrl(target, ctx.scope)) },
  ];
  if (target.kind !== 'dependency' && ctx.logsView) {
    items.push({
      id: 'logs',
      label: 'View logs in Discover',
      section: '',
      run: navigate(discoverLogsUrl(ctx.logsView, target.service, ctx.search)),
    });
  }
  if (target.kind !== 'dependency') {
    items.push(...ruleItems(target, ctx.environment));
  }
  items.push({
    id: 'map',
    label: 'Show in service map',
    section: '',
    run: navigate(mapUrl(mapName(target), ctx.locationSearch)),
  });
  items.push({ id: 'copy', label: copyLabel(target), section: '', run: { type: 'copy', text: nameOf(target) } });
  return items;
}

/** The name the row is called by (menu button label, copied text). */
export function nameOf(target: RowTarget): string {
  return target.kind === 'service' ? target.service : target.name;
}

function ruleItems(target: Exclude<RowTarget, { kind: 'dependency' }>, environment: string): RowActionItem[] {
  return RULE_KINDS.map(({ kind, id, label }) => {
    const params = defaultParams(kind, {
      service: target.service,
      environment,
      transactionType: target.transactionType,
    });
    if (target.kind === 'transaction' && kind !== 'errorCount') {
      params.transactionName = target.name;
      params.name = `${params.name} | ${target.name}`;
    }
    return { id, label, section: ROW_ACTION_SECTION.alerts, run: { type: 'rule' as const, params } };
  });
}

function openLabel(target: RowTarget): string {
  return { service: 'Open service overview', transaction: 'Open transaction', dependency: 'Open dependency' }[
    target.kind
  ];
}

function copyLabel(target: RowTarget): string {
  return { service: 'Copy service name', transaction: 'Copy transaction name', dependency: 'Copy dependency name' }[
    target.kind
  ];
}

function navigate(url: string): RowActionRun {
  return { type: 'navigate', url };
}

function openUrl(target: RowTarget, locationSearch: string): string {
  const params = new URLSearchParams(locationSearch);
  switch (target.kind) {
    case 'service':
      params.set(APM_URL.transactionType, target.transactionType);
      return appUrl(`services/${encodeURIComponent(target.service)}/overview`, params);
    case 'transaction':
      params.set(APM_URL.transactionName, target.name);
      params.set(APM_URL.transactionType, target.transactionType);
      // A transaction starts at its first sample, with no selection from the previous one.
      SELECTION_KEYS.forEach((k) => params.delete(k));
      return appUrl(`services/${encodeURIComponent(target.service)}/transactions/view`, params);
    case 'dependency':
      params.set(APM_URL.dependency, target.name);
      return appUrl('dependencies/overview', params);
  }
}

function discoverUrl(target: RowTarget, scope: ApmScope): string {
  switch (target.kind) {
    case 'service':
      return discoverSpansUrl({ ...scope, service: target.service });
    case 'transaction':
      return discoverSpansUrl({
        ...scope,
        service: target.service,
        transactionName: target.name,
        transactionsOnly: true,
      });
    case 'dependency':
      return dependencyDiscoverUrl(scope, target.name);
  }
}

/** The map is focused on the service, or on the dependency's node. */
function mapName(target: RowTarget): string {
  return target.kind === 'dependency' ? target.name : target.service;
}

function mapUrl(name: string, locationSearch: string): string {
  const params = new URLSearchParams(locationSearch);
  params.set(APM_URL.mapFocus, name);
  return appUrl('service-map', params);
}

function appUrl(path: string, params: URLSearchParams): string {
  return `${prefixRoute(`${APM_ROUTE}/${path}`)}?${params.toString()}`;
}
