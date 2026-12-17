/**
 * Pure state of the Dependencies inventory table: sort column and direction (URL `sortField` /
 * `sortDirection`, same keys as the other inventories), sorted client-side. URL values are
 * untrusted: anything unknown falls back to the default (impact descending).
 */
import { DependencyRow } from './contracts/dependencies';
import { SortDirection } from './tracesTable';

export type DependencySortField = 'name' | 'latencyMs' | 'throughput' | 'failureRate' | 'impact';

export interface DependencySort {
  field: DependencySortField;
  direction: SortDirection;
}

export const DEFAULT_DEPENDENCY_SORT: DependencySort = { field: 'impact', direction: 'desc' };

const FIELDS: DependencySortField[] = ['name', 'latencyMs', 'throughput', 'failureRate', 'impact'];

export function parseDependencySort(field: string | undefined, direction: string | undefined): DependencySort {
  if (!field || !FIELDS.includes(field as DependencySortField)) {
    return DEFAULT_DEPENDENCY_SORT;
  }
  return { field: field as DependencySortField, direction: direction === 'asc' ? 'asc' : 'desc' };
}

/** Nulls last whatever the direction; ties keep the inventory's order. */
export function sortDependencies<T extends DependencyRow>(rows: T[], sort: DependencySort): T[] {
  const sign = sort.direction === 'asc' ? 1 : -1;
  const pick = (r: T): string | number | null => (sort.field === 'name' ? r.name.toLowerCase() : r[sort.field]);
  return [...rows].sort((a, b) => {
    const x = pick(a);
    const y = pick(b);
    if (x === y) {
      return 0;
    }
    if (x === null) {
      return 1;
    }
    if (y === null) {
      return -1;
    }
    return x > y ? sign : -sign;
  });
}
