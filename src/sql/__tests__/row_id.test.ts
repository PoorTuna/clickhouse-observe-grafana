/**
 * Row-id lookup for the detail drawer (sql/rowId.ts): grid projection selects the id, the drawer's
 * lookups go part id → block id → timestamp window, each id lookup still verifying the row content.
 */
import { buildLogDetailQueries, buildLogsQuery, CORE_ALIAS } from '../queryBuilder';
import {
  distributedRowId,
  isRowIdAlias,
  parseDistributedTarget,
  readRowId,
  ROW_ID_ALIAS,
  rowIdFromEngine,
  rowIdSelects,
} from '../rowId';
import { DEFAULT_LOGS_QUERY_STATE, EMPTY_COLUMN_MAPPING, OTEL_COLUMN_MAPPING, SourceConfig } from '../../types';

const base: SourceConfig = {
  datasourceUid: 'test',
  database: 'default',
  logsTable: 'otel_logs',
  isOtel: true,
  columns: OTEL_COLUMN_MAPPING,
};
const withPart: SourceConfig = { ...base, rowId: { shard: false, block: false } };
const withBlock: SourceConfig = { ...base, rowId: { shard: false, block: true } };
const withShard: SourceConfig = { ...base, rowId: { shard: true, block: false } };

const gridRow = {
  [CORE_ALIAS.timestamp]: 1700000000123,
  [CORE_ALIAS.body]: 'hello',
  [CORE_ALIAS.severity]: 'ERROR',
  [CORE_ALIAS.serviceName]: 'checkout',
  [ROW_ID_ALIAS.part]: '20260107_56_56_0',
  [ROW_ID_ALIAS.offset]: 199799,
  [ROW_ID_ALIAS.shard]: 2,
  [ROW_ID_ALIAS.partition]: '20260107',
  [ROW_ID_ALIAS.block]: '56',
  [ROW_ID_ALIAS.blockOffset]: 12,
};

describe('rowIdFromEngine', () => {
  it('MergeTree family → part id; block id only with both settings on', () => {
    expect(rowIdFromEngine('MergeTree', 'MergeTree ORDER BY ts')).toEqual({ shard: false, block: false });
    expect(rowIdFromEngine('ReplicatedReplacingMergeTree', 'x')).toEqual({ shard: false, block: false });
    expect(
      rowIdFromEngine('MergeTree', 'MergeTree ORDER BY ts SETTINGS enable_block_number_column = 1, enable_block_offset_column = 1')
    ).toEqual({ shard: false, block: true });
    expect(rowIdFromEngine('MergeTree', 'MergeTree ORDER BY ts SETTINGS enable_block_number_column = 1')).toEqual({
      shard: false,
      block: false,
    });
  });

  it('views and other engines have no row id', () => {
    expect(rowIdFromEngine('View', '')).toBeNull();
    expect(rowIdFromEngine('MaterializedView', '')).toBeNull();
    expect(rowIdFromEngine('Memory', 'Memory')).toBeNull();
  });

  it('Distributed → its local table (checked next), then part id + shard', () => {
    expect(rowIdFromEngine('Distributed', "Distributed('c1', 'logs', 'otel_local', rand())")).toEqual({
      distributed: { database: 'logs', table: 'otel_local' },
    });
    expect(parseDistributedTarget('Distributed(c1, db, t)')).toEqual({ database: 'db', table: 't' });
    expect(parseDistributedTarget('MergeTree')).toBeNull();
    expect(distributedRowId({ shard: false, block: true })).toEqual({ shard: true, block: false });
    expect(distributedRowId(null)).toBeNull();
  });
});

describe('grid projection row id', () => {
  const state = { ...DEFAULT_LOGS_QUERY_STATE };

  it('selects the id only when asked and the table has one', () => {
    expect(buildLogsQuery(withPart, state, undefined, { projection: 'grid', rowIds: true })).toContain(
      '_part AS __part, _part_offset AS __part_offset'
    );
    expect(buildLogsQuery(withPart, state, undefined, { projection: 'grid' })).not.toContain('_part');
    expect(buildLogsQuery(base, state, undefined, { projection: 'grid', rowIds: true })).not.toContain('_part');
    expect(buildLogsQuery(withPart, state, undefined, { projection: 'full', rowIds: true })).not.toContain('_part');
  });

  it('adds shard and block columns', () => {
    expect(rowIdSelects({ shard: true, block: true })).toEqual([
      '_part AS __part',
      '_part_offset AS __part_offset',
      '_shard_num AS __shard_num',
      '_partition_id AS __partition_id',
      '_block_number AS __block_number',
      '_block_offset AS __block_offset',
    ]);
    expect(isRowIdAlias('__part')).toBe(true);
    expect(isRowIdAlias(CORE_ALIAS.body)).toBe(false);
  });
});

describe('readRowId', () => {
  it('rejects values that are not plain ids (they go into SQL)', () => {
    expect(readRowId(withPart.rowId, { ...gridRow, [ROW_ID_ALIAS.part]: "x' OR 1=1 --" })).toBeNull();
    expect(readRowId(withPart.rowId, { ...gridRow, [ROW_ID_ALIAS.offset]: '1; DROP' })).toBeNull();
    expect(readRowId(withPart.rowId, { ...gridRow, [ROW_ID_ALIAS.offset]: -1 })).toBeNull();
    expect(readRowId(undefined, gridRow)).toBeNull();
    expect(readRowId(withPart.rowId, { [CORE_ALIAS.body]: 'x' })).toBeNull();
  });

  it('drops a bad block id but keeps the part id', () => {
    const id = readRowId(withBlock.rowId, { ...gridRow, [ROW_ID_ALIAS.partition]: "a'b" });
    expect(id).toEqual({ part: '20260107_56_56_0', offset: '199799' });
  });

  it('needs the shard on a Distributed table', () => {
    expect(readRowId(withShard.rowId, { ...gridRow, [ROW_ID_ALIAS.shard]: undefined })).toBeNull();
    expect(readRowId(withShard.rowId, gridRow)?.shard).toBe('2');
  });
});

describe('buildLogDetailQueries', () => {
  it('part id first, verified by content; timestamp window last', () => {
    const [byPart, byTime, ...rest] = buildLogDetailQueries(withPart, gridRow);
    expect(rest).toEqual([]);
    expect(byPart).toContain("_part = '20260107_56_56_0' AND _part_offset = 199799");
    expect(byPart).toContain('fromUnixTimestamp64Milli(1700000000123)');
    expect(byPart).toContain(`${base.columns.body} = 'hello'`);
    expect(byPart).toContain('LIMIT 1');
    expect(byTime).not.toContain('_part');
    expect(byTime).toContain('fromUnixTimestamp64Milli(1700000000123)');
  });

  it('block id second when the table stores it', () => {
    const qs = buildLogDetailQueries(withBlock, gridRow);
    expect(qs).toHaveLength(3);
    expect(qs[1]).toContain("_partition_id = '20260107' AND _block_number = 56 AND _block_offset = 12");
    expect(qs[1]).toContain(`${base.columns.serviceName} = 'checkout'`);
  });

  it('shard on Distributed tables', () => {
    expect(buildLogDetailQueries(withShard, gridRow)[0]).toContain("_shard_num = 2 AND _part = '20260107_56_56_0'");
  });

  it('only the timestamp window without a row id; nothing without either', () => {
    expect(buildLogDetailQueries(base, gridRow)).toHaveLength(1);
    const noTs: SourceConfig = { ...base, columns: { ...EMPTY_COLUMN_MAPPING, body: 'msg' } };
    expect(buildLogDetailQueries(noTs, { [CORE_ALIAS.body]: 'x' })).toEqual([]);
    // A row id still works without a timestamp column.
    const idOnly = buildLogDetailQueries({ ...noTs, rowId: { shard: false, block: false } }, gridRow);
    expect(idOnly).toHaveLength(1);
    expect(idOnly[0]).toContain("_part = '20260107_56_56_0' AND _part_offset = 199799 AND msg = 'hello'");
  });
});
