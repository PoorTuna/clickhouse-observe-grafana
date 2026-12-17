/**
 * Pure state of the Traces list table (APM-TRACES-01): which column sorts and in which direction
 * (URL `sortField` / `sortDirection`, Kibana's keys), the page and page size (URL `page` /
 * `pageSize`), and the runtime shown next to the originating service. URL values are untrusted:
 * anything unknown falls back to the default.
 */
import { TraceGroup } from './contracts/traces';

export type TraceSortField = 'transactionName' | 'serviceName' | 'averageResponseTime' | 'transactionsPerMinute' | 'impact';
export type SortDirection = 'asc' | 'desc';

export interface TraceSort {
  field: TraceSortField;
  direction: SortDirection;
}

export const DEFAULT_TRACE_SORT: TraceSort = { field: 'impact', direction: 'desc' };
export const TRACE_PAGE_SIZES = [10, 25, 50, 100];
export const DEFAULT_TRACE_PAGE_SIZE = 25;

/** Sortable table column id -> URL sortField. */
export const TRACE_SORT_FIELD_OF_COLUMN: Record<string, TraceSortField> = {
  name: 'transactionName',
  service: 'serviceName',
  avgMs: 'averageResponseTime',
  tpm: 'transactionsPerMinute',
  impact: 'impact',
};

const PICK: Record<TraceSortField, (g: TraceGroup) => string | number> = {
  transactionName: (g) => g.name.toLowerCase(),
  serviceName: (g) => g.service.toLowerCase(),
  averageResponseTime: (g) => g.avgMs ?? -Infinity,
  transactionsPerMinute: (g) => g.tpm,
  impact: (g) => g.impact,
};

export function parseTraceSort(field: string | undefined, direction: string | undefined): TraceSort {
  if (!field || !Object.prototype.hasOwnProperty.call(PICK, field)) {
    return DEFAULT_TRACE_SORT;
  }
  return { field: field as TraceSortField, direction: direction === 'asc' ? 'asc' : 'desc' };
}

export function sortTraceGroups(groups: TraceGroup[], sort: TraceSort): TraceGroup[] {
  const pick = PICK[sort.field];
  const sign = sort.direction === 'asc' ? 1 : -1;
  // Stable: ties keep the contract's order (total time descending).
  return [...groups].sort((a, b) => {
    const x = pick(a);
    const y = pick(b);
    return x === y ? 0 : x > y ? sign : -sign;
  });
}

export function parsePageSize(raw: string | undefined): number {
  const n = Number(raw);
  return TRACE_PAGE_SIZES.includes(n) ? n : DEFAULT_TRACE_PAGE_SIZE;
}

/** 0-based page, clamped to the pages that exist. */
export function parsePage(raw: string | undefined, total: number, pageSize: number): number {
  const n = Math.floor(Number(raw));
  const last = Math.max(0, Math.ceil(total / pageSize) - 1);
  return Number.isFinite(n) && n > 0 ? Math.min(n, last) : 0;
}

/** Runtime key for the icon: the SDK language, else the runtime name; lower case, '' when unknown. */
export function runtimeOf(g: Pick<TraceGroup, 'language' | 'runtime'>): string {
  return (g.language || g.runtime).trim().toLowerCase();
}

const RUNTIME_BADGES: Array<{ match: RegExp; label: string; color: string }> = [
  { match: /^(nodejs|node)/, label: 'JS', color: '#3c873a' },
  { match: /^webjs|^browser|^javascript/, label: 'JS', color: '#c9a400' },
  { match: /^python|^cpython/, label: 'Py', color: '#3776ab' },
  { match: /^java|^openjdk/, label: 'Jv', color: '#e76f00' },
  { match: /^go/, label: 'Go', color: '#00a7c4' },
  { match: /^dotnet|^\.net/, label: '.N', color: '#6a3ea1' },
  { match: /^ruby/, label: 'Rb', color: '#cc342d' },
  { match: /^php|^cli$/, label: 'Ph', color: '#777bb3' },
  { match: /^rust/, label: 'Rs', color: '#b7410e' },
  { match: /^(cpp|c\+\+)/, label: 'C+', color: '#00599c' },
  { match: /^erlang|^elixir/, label: 'Ex', color: '#6e4a7e' },
  { match: /^swift/, label: 'Sw', color: '#f05138' },
];

/** The badge for a runtime key; unknown runtimes get their first two letters on grey. */
export function runtimeBadge(runtime: string): { label: string; color: string } | null {
  if (!runtime) {
    return null;
  }
  const hit = RUNTIME_BADGES.find((b) => b.match.test(runtime));
  return hit ?? { label: runtime.slice(0, 2), color: '#6c757d' };
}
