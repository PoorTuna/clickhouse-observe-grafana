/**
 * Field discovery on JSON tables: `loading` ends with the sample, the full list enriches in the
 * background (`complete`), big tables read a sample, settings are retried without on a rejection.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { useFieldDiscovery } from '../FieldsContext';
import { runQueryRows } from '../../data/runQuery';
import { DEFAULT_SOURCE_CONFIG, SourceConfig } from '../../types';
import { TimeRange, dateTime } from '@grafana/data';

jest.mock('../../data/runQuery');
const mockRun = runQueryRows as jest.MockedFunction<typeof runQueryRows>;

const timeRange: TimeRange = {
  from: dateTime('2026-01-01T00:00:00Z'),
  to: dateTime('2026-01-01T01:00:00Z'),
  raw: { from: 'now-1h', to: 'now' },
};
let n = 0;
const cfg = (): SourceConfig => ({ ...DEFAULT_SOURCE_CONFIG, datasourceUid: 'ds', database: 'default', logsTable: `perf_${++n}` });
const cols = (jsonType = 'JSON') => [
  { name: 'Body', type: 'String' },
  { name: 'Payload', type: jsonType },
];
const sample = JSON.stringify({ 'a.b': ['Int64'], c: ['String'] });

describe('background enrichment', () => {
  beforeEach(() => mockRun.mockReset());

  it('ends loading on the sample, then completes when the full list lands', async () => {
    let release: (v: Array<Record<string, unknown>>) => void = () => {};
    mockRun.mockImplementation(async ({ sql }) => {
      if (sql.includes('system.columns')) {
        return cols();
      }
      if (sql.includes('distinctJSONPathsAndTypes')) {
        return [{ types: sample }];
      }
      if (sql.includes('distinctJSONPaths')) {
        return new Promise((res) => (release = res));
      }
      return [];
    });
    const c = cfg();
    const { result } = renderHook(() => useFieldDiscovery(c, timeRange));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.complete).toBe(false);
    expect(result.current.fields.filter((f) => f.source === 'json').map((f) => f.name)).toEqual(['a.b', 'c']);
    await act(async () => release([{ paths: JSON.stringify(['a.b', 'c', 'rare.x']) }]));
    await waitFor(() => expect(result.current.complete).toBe(true));
    expect(result.current.fields.filter((f) => f.source === 'json').map((f) => f.name)).toEqual(['a.b', 'c', 'rare.x']);
  });

  it('retries a path query without settings when the server refuses them', async () => {
    const sqls: string[] = [];
    mockRun.mockImplementation(async ({ sql }) => {
      sqls.push(sql);
      if (sql.includes('system.columns')) {
        return cols();
      }
      if (sql.includes('max_threads')) {
        throw new Error("Code: 164. DB::Exception: Cannot modify 'max_threads' setting in readonly mode");
      }
      if (sql.includes('distinctJSONPathsAndTypes')) {
        return [{ types: sample }];
      }
      if (sql.includes('distinctJSONPaths')) {
        return [{ paths: JSON.stringify(['a.b', 'c']) }];
      }
      return [];
    });
    const c = cfg();
    const { result } = renderHook(() => useFieldDiscovery(c, timeRange));
    await waitFor(() => expect(result.current.complete).toBe(true));
    expect(result.current.error).toBeNull();
    expect(result.current.fields.filter((f) => f.source === 'json')).toHaveLength(2);
    expect(sqls.some((s) => s.includes('distinctJSONPaths(') && !s.includes('max_threads'))).toBe(true);
  });

  it('reads a row sample on a big overflowing table and scanAll reads the exact list', async () => {
    const many = JSON.stringify(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`p${i}`, ['String']])));
    const sqls: string[] = [];
    mockRun.mockImplementation(async ({ sql }) => {
      sqls.push(sql);
      if (sql.includes('system.columns')) {
        return cols('JSON(max_dynamic_paths=8)');
      }
      if (sql.includes('system.tables')) {
        return [{ total_rows: 50_000_000 }];
      }
      if (sql.includes('distinctJSONPathsAndTypes')) {
        return [{ types: many }];
      }
      if (sql.includes('LIMIT 5000')) {
        return [{ paths: JSON.stringify(['p0', 'p1']) }];
      }
      if (sql.includes('distinctJSONPaths')) {
        return [{ paths: JSON.stringify(['p0', 'p1', 'rare']) }];
      }
      return [];
    });
    const c = cfg();
    const { result } = renderHook(() => useFieldDiscovery(c, timeRange));
    await waitFor(() => expect(result.current.complete).toBe(true));
    expect(result.current.sampled).toBe(true);
    expect(sqls.filter((s) => s.includes('distinctJSONPaths(Payload)') && !s.includes('LIMIT')).length).toBe(0);
    await act(async () => result.current.scanAll?.());
    await waitFor(() => expect(result.current.fields.some((f) => f.name === 'rare')).toBe(true));
    expect(result.current.sampled).toBe(false);
  });
});
