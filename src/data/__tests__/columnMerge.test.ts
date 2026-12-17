import { buildColumnsByRowIdQuery, CORE_ALIAS } from '../../sql/queryBuilder';
import { ROW_ID_ALIAS } from '../../sql/rowId';
import { OTEL_COLUMN_MAPPING, SelectedColumn, SourceConfig } from '../../types';
import { DOCUMENT_COLUMN } from '../columns';
import { mergeColumnRows, missingColumns } from '../columnMerge';

const config: SourceConfig = {
  datasourceUid: 'test',
  database: 'default',
  logsTable: 'otel_logs',
  isOtel: true,
  columns: OTEL_COLUMN_MAPPING,
  rowId: { shard: false, block: false },
};
const col = (key: string, isCore = false): SelectedColumn => ({
  id: `col:${key}`, key, sqlExpr: key, displayName: key, type: 'string', isCore,
});
const row = (part: string, offset: number, t = 1) => ({
  [CORE_ALIAS.timestamp]: t, [ROW_ID_ALIAS.part]: part, [ROW_ID_ALIAS.offset]: offset,
});

describe('missingColumns', () => {
  it('lists only extra columns the rows do not carry', () => {
    const wanted = [col('Timestamp', true), col('A'), col('B')];
    expect(missingColumns(wanted, new Set(['col:A']))?.map((c) => c.key)).toEqual(['B']);
    expect(missingColumns([col('Timestamp', true)], new Set())).toEqual([]);
  });
  it('gives up on the Document column', () => {
    expect(missingColumns([DOCUMENT_COLUMN], new Set())).toBeNull();
  });
});

describe('buildColumnsByRowIdQuery', () => {
  it('selects only the new column by part + offset, no search conditions', () => {
    const sql = buildColumnsByRowIdQuery(config, [col('TraceId')], [row('p1', 3), row('p1', 9), row('p2', 1)])!;
    expect(sql).toContain('TraceId AS TraceId');
    expect(sql).toContain("(_part = 'p1' AND _part_offset IN (3, 9)) OR (_part = 'p2' AND _part_offset IN (1))");
    expect(sql).not.toContain('SELECT *');
    expect(sql).toContain('LIMIT 3');
  });
  it('is null without row ids, with no rows, for rows lacking an id, or too many rows', () => {
    expect(buildColumnsByRowIdQuery({ ...config, rowId: undefined }, [col('A')], [row('p', 1)])).toBeNull();
    expect(buildColumnsByRowIdQuery(config, [col('A')], [])).toBeNull();
    expect(buildColumnsByRowIdQuery(config, [col('A')], [{ [CORE_ALIAS.timestamp]: 1 }])).toBeNull();
    expect(buildColumnsByRowIdQuery(config, [col('A')], Array.from({ length: 1001 }, (_, i) => row('p', i)))).toBeNull();
  });
  it('drops an unsafe column rather than emitting it', () => {
    expect(buildColumnsByRowIdQuery(config, [{ ...col('A'), key: 'a b' }], [row('p', 1)])).toBeNull();
  });
});

describe('mergeColumnRows', () => {
  const cols = [col('TraceId')];
  it('copies the fetched values onto the rows in order', () => {
    const rows = [row('p1', 1), row('p1', 2)];
    const fetched = [{ ...row('p1', 2), TraceId: 'b' }, { ...row('p1', 1), TraceId: 'a' }];
    const out = mergeColumnRows(config, rows, fetched, cols)!;
    expect(out.map((r) => r.TraceId)).toEqual(['a', 'b']);
    expect(out[0]).not.toBe(rows[0]);
  });
  it('is null when a row is missing or a merge moved it (time differs)', () => {
    expect(mergeColumnRows(config, [row('p1', 1)], [], cols)).toBeNull();
    expect(mergeColumnRows(config, [row('p1', 1, 1)], [{ ...row('p1', 1, 2), TraceId: 'x' }], cols)).toBeNull();
  });
});
