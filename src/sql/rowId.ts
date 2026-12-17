/**
 * Row ids for the detail drawer's point lookup.
 *
 * ClickHouse has no row id, but every MergeTree table exposes virtual columns that locate a row:
 * `_part` (the data part's name) + `_part_offset` (the row's position in it). The grid query
 * selects them, and expanding a row fetches it by them: ClickHouse opens only that part and, from
 * the offset, reads one granule (measured on 26.3: 8192 rows read vs 10M for the old 1 ms
 * timestamp window on a 50M-row table).
 *
 * A part id is not stable: a background merge replaces the part, and the row moves to a new part
 * and offset. So every id lookup also carries the row's content conditions (timestamp window +
 * body/severity/service equality): after a merge it returns nothing rather than another row, and
 * the caller moves on to the next lookup. Those conditions cost nothing extra — they are only
 * evaluated on the one granule the id selects.
 *
 * Tables with `enable_block_number_column` + `enable_block_offset_column` also store
 * `_block_number` + `_block_offset`, which survive merges; that lookup is tried second, inside the
 * row's partition (`_partition_id`). A Distributed table adds `_shard_num` to the part id.
 * Views and other engines have no such columns and keep the timestamp lookup.
 *
 * Kept free of queryBuilder imports (queryBuilder imports this file).
 */
import { RowIdSupport } from '../types';

/** `__`-prefixed like CORE_ALIAS, so they never collide with a table's own columns. */
export const ROW_ID_ALIAS = {
  part: '__part',
  offset: '__part_offset',
  shard: '__shard_num',
  partition: '__partition_id',
  block: '__block_number',
  blockOffset: '__block_offset',
} as const;

const ALIASES: ReadonlySet<string> = new Set(Object.values(ROW_ID_ALIAS));

/** True for a grid-row key that only carries the row id (hidden from field lists). */
export function isRowIdAlias(key: string): boolean {
  return ALIASES.has(key);
}

/** The grid query's extra SELECT items for a table's row id. */
export function rowIdSelects(support: RowIdSupport | undefined): string[] {
  if (!support) {
    return [];
  }
  return [
    `_part AS ${ROW_ID_ALIAS.part}`,
    `_part_offset AS ${ROW_ID_ALIAS.offset}`,
    ...(support.shard ? [`_shard_num AS ${ROW_ID_ALIAS.shard}`] : []),
    ...(support.block
      ? [
          `_partition_id AS ${ROW_ID_ALIAS.partition}`,
          `_block_number AS ${ROW_ID_ALIAS.block}`,
          `_block_offset AS ${ROW_ID_ALIAS.blockOffset}`,
        ]
      : []),
  ];
}

export interface RowId {
  part: string;
  offset: string;
  shard?: string;
  block?: { partition: string; number: string; offset: string };
}

const UINT = /^\d{1,20}$/;
/** Part names are `<partition id>_<min block>_<max block>_<level>[_<mutation>]`. */
const PART_NAME = /^[A-Za-z0-9_-]{1,256}$/;
const PARTITION_ID = /^[A-Za-z0-9_-]{1,256}$/;

function uint(v: unknown): string | undefined {
  if (typeof v === 'bigint') {
    return v.toString();
  }
  const s = typeof v === 'number' ? (Number.isSafeInteger(v) ? String(v) : '') : typeof v === 'string' ? v : '';
  return UINT.test(s) ? s : undefined;
}

/** The row id a grid row carries, or null (raw SQL, not a MergeTree table, or values that are not
 *  plain ids — they go into SQL, so anything unexpected is dropped). */
export function readRowId(support: RowIdSupport | undefined, row: Record<string, unknown>): RowId | null {
  if (!support) {
    return null;
  }
  const part = row[ROW_ID_ALIAS.part];
  const offset = uint(row[ROW_ID_ALIAS.offset]);
  if (typeof part !== 'string' || !PART_NAME.test(part) || offset === undefined) {
    return null;
  }
  const id: RowId = { part, offset };
  if (support.shard) {
    const shard = uint(row[ROW_ID_ALIAS.shard]);
    if (shard === undefined) {
      return null;
    }
    id.shard = shard;
  }
  if (support.block) {
    const partition = row[ROW_ID_ALIAS.partition];
    const number = uint(row[ROW_ID_ALIAS.block]);
    const blockOffset = uint(row[ROW_ID_ALIAS.blockOffset]);
    if (typeof partition === 'string' && PARTITION_ID.test(partition) && number !== undefined && blockOffset !== undefined) {
      id.block = { partition, number, offset: blockOffset };
    }
  }
  return id;
}

const MERGE_TREE = /^[A-Za-z]*MergeTree$/;

function settingOn(engineFull: string, name: string): boolean {
  return new RegExp(`\\b${name}\\s*=\\s*(1|true)\\b`, 'i').test(engineFull);
}

/**
 * What a `system.tables` row says about row ids: the support of a MergeTree table, null for
 * anything without part columns (View, Memory, Merge, ...), or the local table a Distributed one
 * reads (checked with a second lookup).
 */
export function rowIdFromEngine(
  engine: string,
  engineFull: string
): RowIdSupport | null | { distributed: { database: string; table: string } } {
  if (MERGE_TREE.test(engine)) {
    return {
      shard: false,
      block: settingOn(engineFull, 'enable_block_number_column') && settingOn(engineFull, 'enable_block_offset_column'),
    };
  }
  if (engine === 'Distributed') {
    const target = parseDistributedTarget(engineFull);
    return target ? { distributed: target } : null;
  }
  return null;
}

/** `Distributed('cluster', 'db', 'table'[, ...])` → db + table (quotes optional). */
export function parseDistributedTarget(engineFull: string): { database: string; table: string } | null {
  const m = engineFull.match(/^Distributed\(([^)]*)\)/);
  if (!m) {
    return null;
  }
  const args = m[1].split(',').map((a) => a.trim().replace(/^['"`]|['"`]$/g, ''));
  if (args.length < 3 || !args[1] || !args[2]) {
    return null;
  }
  return { database: args[1], table: args[2] };
}

/** A Distributed table's row id: the local table's part columns plus the shard. Block columns are
 *  not read through Distributed, so that lookup is off. */
export function distributedRowId(local: RowIdSupport | null): RowIdSupport | null {
  return local ? { shard: true, block: false } : null;
}
