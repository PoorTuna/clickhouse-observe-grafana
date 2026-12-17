import { DependencyRow } from '../contracts/dependencies';
import { DEFAULT_DEPENDENCY_SORT, parseDependencySort, sortDependencies } from '../dependenciesTable';

const row = (name: string, latencyMs: number | null, impact: number) => ({ name, latencyMs, impact }) as unknown as DependencyRow;

describe('dependencies table state', () => {
  it('defaults to impact descending and ignores unknown URL values', () => {
    expect(parseDependencySort(undefined, undefined)).toEqual(DEFAULT_DEPENDENCY_SORT);
    expect(parseDependencySort('constructor', 'asc')).toEqual(DEFAULT_DEPENDENCY_SORT);
    expect(parseDependencySort('latencyMs', 'asc')).toEqual({ field: 'latencyMs', direction: 'asc' });
  });

  it('sorts with nulls last in both directions', () => {
    const rows = [row('b', 5, 1), row('a', null, 9), row('C', 20, 3)];
    expect(sortDependencies(rows, DEFAULT_DEPENDENCY_SORT).map((r) => r.name)).toEqual(['a', 'C', 'b']);
    expect(sortDependencies(rows, { field: 'latencyMs', direction: 'asc' }).map((r) => r.name)).toEqual(['b', 'C', 'a']);
    expect(sortDependencies(rows, { field: 'latencyMs', direction: 'desc' }).map((r) => r.name)).toEqual(['C', 'b', 'a']);
    expect(sortDependencies(rows, { field: 'name', direction: 'asc' }).map((r) => r.name)).toEqual(['a', 'b', 'C']);
  });
});
