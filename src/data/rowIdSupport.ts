/**
 * Detects which row-id columns the active view's table offers (sql/rowId.ts) and remembers the
 * answer per browser, like the prune hints (data/pruneHints.ts): the next visit's first list query
 * already selects the id, with no wait on the `system.tables` lookup.
 */
import { useEffect, useState } from 'react';
import { RowIdSupport, SourceConfig } from '../types';
import { buildTableEngineQuery } from '../sql/introspection';
import { distributedRowId, rowIdFromEngine } from '../sql/rowId';
import { loadMetadata } from '../sql/metadataCache';
import { runQueryRows } from './runQuery';
import { getDefaultTimeRange } from '@grafana/data';

const KEY = 'poortuna-clickhouse-observe:row-id-hints';
const MAX_HINTS = 100;

type Hints = Record<string, RowIdSupport | null>;

export function rowIdHintKey(c: SourceConfig): string {
  return [c.datasourceUid, c.database, c.logsTable].join('\u0000');
}

function read(): Hints {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Hints) : {};
  } catch {
    return {};
  }
}

/** undefined = nothing known about the table yet. */
export function loadRowIdHint(key: string): RowIdSupport | null | undefined {
  const h = read()[key];
  if (h === null) {
    return null;
  }
  return h && typeof h === 'object' ? { shard: h.shard === true, block: h.block === true } : undefined;
}

export function saveRowIdHint(key: string, support: RowIdSupport | null): void {
  const hints = read();
  const prev = hints[key];
  if (support ? prev?.shard === support.shard && prev?.block === support.block : prev === null) {
    return;
  }
  delete hints[key];
  const entries = Object.entries(hints);
  entries.push([key, support]);
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(entries.slice(-MAX_HINTS))));
  } catch {
    // storage unavailable: the next visit detects again
  }
}

async function engineOf(config: SourceConfig, database: string, table: string) {
  const rows = await runQueryRows({
    datasourceUid: config.datasourceUid,
    sql: buildTableEngineQuery(config, database, table),
    timeRange: getDefaultTimeRange(),
    op: 'columns',
  });
  return rows.length > 0 ? { engine: String(rows[0]['engine'] ?? ''), engineFull: String(rows[0]['engine_full'] ?? '') } : null;
}

/** The table's row-id support (cached with the table's other metadata). null = none, or unknown
 *  after an error (the timestamp lookup still works). */
export function loadRowIdSupport(config: SourceConfig): Promise<RowIdSupport | null> {
  return loadMetadata(
    { datasourceUid: config.datasourceUid, database: config.database, table: config.logsTable, kind: 'columns', detail: 'rowId' },
    async () => {
      const e = await engineOf(config, config.database, config.logsTable);
      if (!e) {
        return null;
      }
      const r = rowIdFromEngine(e.engine, e.engineFull);
      if (r && 'distributed' in r) {
        const local = await engineOf(config, r.distributed.database, r.distributed.table);
        const support = local ? rowIdFromEngine(local.engine, local.engineFull) : null;
        return distributedRowId(support && !('distributed' in support) ? support : null);
      }
      return r;
    }
  ).catch(() => null);
}

/**
 * The active table's row-id support: the remembered hint at once, then the detected value.
 * `undefined` while nothing is known yet (first visit, lookup in flight).
 */
export function useRowIdSupport(config: SourceConfig): RowIdSupport | null | undefined {
  const key = rowIdHintKey(config);
  const [detected, setDetected] = useState<{ key: string; value: RowIdSupport | null }>({ key: '', value: null });
  useEffect(() => {
    if (!config.datasourceUid || !config.logsTable) {
      return;
    }
    let live = true;
    loadRowIdSupport(config).then((value) => {
      saveRowIdHint(key, value);
      if (live) {
        setDetected({ key, value });
      }
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!config.datasourceUid || !config.logsTable) {
    return null;
  }
  return detected.key === key ? detected.value : loadRowIdHint(key);
}
