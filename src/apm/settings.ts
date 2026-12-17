/**
 * APM settings (feature 7): which Observe data views back the APM pages. Stored in the plugin's
 * jsonData next to the data views, edited on the Configuration page.
 *
 * APM reads raw spans through an ordinary data view, so the search bar, filter pills, field
 * discovery and every hand-off to Discover work unchanged. The spanmetrics and service graph tables
 * live in the same database as the traces table (the exporter writes all of them).
 */
import { createContext, useContext } from 'react';
import { TRACES_TABLE, LOGS_TABLE } from './constants';
import { DataView } from '../types';
import { DEFAULT_LOG_ROLES, LogRoles } from './contracts/logs';
import type { CustomLink } from './customLinks';
import type { ServiceGroup } from './serviceGroups';

export interface ApmSettings {
  /** Data view on the exporter's traces table. Unset = the first view on a table named otel_traces. */
  tracesViewId?: string;
  /** Data view on the exporter's logs table, for the Logs tab and trace logs. Unset = first otel_logs view. */
  logsViewId?: string;
  /** Logs column roles beyond the data view's mapping (APM-LOGS-01); unset = the exporter's names. */
  logsSpanIdColumn?: string;
  logsSeverityNumberColumn?: string;
  /** Show the log rate and error log charts on the service overview (APM-LOGS-12); off by default. */
  logsOverviewCharts?: boolean;
  /** Environment the APM pages open on when the URL has none (Kibana apmDefaultServiceEnvironment); unset = all. */
  defaultEnvironment?: string;
  /** Most services the inventory shows (Kibana apmMaxNumberOfServices); unset = DEFAULT_MAX_SERVICES. */
  maxServices?: number;
  /** Saved service groups (Kibana service groups): KQL queries that scope the inventory and map. */
  serviceGroups?: ServiceGroup[];
  /** Custom links for the Investigate menu (Kibana custom links). */
  customLinks?: CustomLink[];
}

export const DEFAULT_MAX_SERVICES = 1000;
export const MIN_MAX_SERVICES = 1;
export const MAX_MAX_SERVICES = 5000;

export interface ResolvedApmSettings {
  tracesView: DataView | null;
  logsView: DataView | null;
}

/** The span id and severity number columns of the logs table. */
export function logRolesOf(settings: ApmSettings): LogRoles {
  return {
    spanId: settings.logsSpanIdColumn?.trim() || DEFAULT_LOG_ROLES.spanId,
    severityNumber: settings.logsSeverityNumberColumn?.trim() || DEFAULT_LOG_ROLES.severityNumber,
  };
}

/** The inventory row cap: the setting clamped to 1..5000, 1000 when unset or not a number. */
export function maxServicesOf(settings: ApmSettings): number {
  const n = Math.floor(Number(settings.maxServices));
  return Number.isFinite(n) && n > 0 ? Math.min(Math.max(n, MIN_MAX_SERVICES), MAX_MAX_SERVICES) : DEFAULT_MAX_SERVICES;
}

/** The environment in force: the URL's, else the configured default, else all. */
export function effectiveEnvironment(urlValue: string | null | undefined, settings: ApmSettings, all: string): string {
  return urlValue || settings.defaultEnvironment?.trim() || all;
}

export const ApmSettingsContext = createContext<ApmSettings>({});

/** The views APM uses, falling back to the first view on the exporter's default table name. */
export function resolveApmSettings(settings: ApmSettings, views: DataView[]): ResolvedApmSettings {
  const tracesView = pickView(views, settings.tracesViewId, TRACES_TABLE);
  // The exporter writes logs next to the traces: prefer a logs view on the same source and database.
  const sameSource = tracesView
    ? views.filter((v) => v.datasourceUid === tracesView.datasourceUid && v.database === tracesView.database)
    : [];
  return {
    tracesView,
    logsView: pickView(views, settings.logsViewId, LOGS_TABLE, sameSource),
  };
}

export function useApmSettings(): ApmSettings {
  return useContext(ApmSettingsContext);
}

function pickView(views: DataView[], id: string | undefined, defaultTable: string, preferred: DataView[] = []): DataView | null {
  if (id) {
    const chosen = views.find((v) => v.id === id);
    if (chosen) {
      return chosen;
    }
  }
  return firstOnTable(preferred, defaultTable) ?? firstOnTable(views, defaultTable);
}

/** Shared views first: an admin's view wins over a personal one on the same table. */
function firstOnTable(views: DataView[], table: string): DataView | null {
  const onTable = views.filter((v) => v.logsTable === table);
  return onTable.find((v) => v.origin === 'shared') ?? onTable[0] ?? null;
}
