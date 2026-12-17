/**
 * Pure state of the Services inventory table (APM-GLOBAL-07/08): which column sorts and in which
 * direction (URL `sortField` / `sortDirection`, same keys as the traces list). Page and page size
 * reuse the traces list helpers (`parsePage`, `parsePageSize`). URL values are untrusted: anything
 * unknown falls back to the default.
 */
import { ServiceHealth } from './baseline/model';
import { ServiceRow } from './contracts/inventory';
import { SortDirection } from './tracesTable';

export type ServiceSortField = 'serviceName' | 'transactionType' | 'latency' | 'throughput' | 'failureRate' | 'alerts' | 'health';

export interface ServiceSort {
  field: ServiceSortField;
  direction: SortDirection;
}

export const DEFAULT_SERVICE_SORT: ServiceSort = { field: 'throughput', direction: 'desc' };

/** Sortable table column id -> URL sortField. */
export const SERVICE_SORT_FIELD_OF_COLUMN: Record<string, ServiceSortField> = {
  service: 'serviceName',
  transactionType: 'transactionType',
  latencyMs: 'latency',
  throughput: 'throughput',
  failureRate: 'failureRate',
  alerts: 'alerts',
  health: 'health',
};

/** Firing alerts per service name (alerts/useFiringAlerts); services without any count 0. */
export type AlertCounts = ReadonlyMap<string, number>;

/** Baseline deviation per service (baseline/model.ts); services without a score sort last. */
export type HealthScores = ReadonlyMap<string, ServiceHealth>;

const PICK: Record<ServiceSortField, (r: ServiceRow, alerts: AlertCounts, health: HealthScores) => string | number> = {
  serviceName: (r) => r.service.toLowerCase(),
  transactionType: (r) => r.transactionType.toLowerCase(),
  latency: (r) => r.latencyMs ?? -Infinity,
  throughput: (r) => r.throughput,
  failureRate: (r) => r.failureRate ?? -Infinity,
  alerts: (r, alerts) => alerts.get(r.service) ?? 0,
  health: (r, _alerts, health) => {
    const h = health.get(r.service);
    return h && !h.insufficient ? h.score : -Infinity;
  },
};

export function parseServiceSort(field: string | undefined, direction: string | undefined): ServiceSort {
  if (!field || !Object.prototype.hasOwnProperty.call(PICK, field)) {
    return DEFAULT_SERVICE_SORT;
  }
  return { field: field as ServiceSortField, direction: direction === 'asc' ? 'asc' : 'desc' };
}

/** Nulls last whatever the direction; ties keep the inventory's order. */
export function sortServices(
  rows: ServiceRow[],
  sort: ServiceSort,
  alerts: AlertCounts = new Map(),
  health: HealthScores = new Map()
): ServiceRow[] {
  const pick = PICK[sort.field];
  const sign = sort.direction === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = pick(a, alerts, health);
    const y = pick(b, alerts, health);
    return x === y ? 0 : x > y ? sign : -sign;
  });
}

/** Name search of the inventory (Kibana's "Search services by name"): case-insensitive substring; blank keeps all. */
export function filterServices(rows: ServiceRow[], text: string | undefined): ServiceRow[] {
  const needle = text?.trim().toLowerCase();
  return needle ? rows.filter((r) => r.service.toLowerCase().includes(needle)) : rows;
}

/** The Environment cell: a single name shows as text, several as an "N environments" badge (names in its tooltip). */
export function environmentsLabel(environments: string[]): { text: string; names: string[] | undefined } {
  if (environments.length === 0) {
    return { text: 'Not defined', names: undefined };
  }
  return environments.length === 1
    ? { text: environments[0], names: undefined }
    : { text: `${environments.length} environments`, names: [...environments].sort() };
}
