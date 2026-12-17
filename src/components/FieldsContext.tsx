import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { TimeRange } from '@grafana/data';
import { FieldModel, inferFieldType, parseJsonTypedPaths, parseTupleElements } from '../sql/fieldModel';
import {
  buildColumnsQuery,
  buildDiscoveryWindows,
  buildJsonPathsQuery,
  buildJsonPathsSampleQuery,
  buildJsonPathTypesSampleQuery,
  buildTableRowCountQuery,
  isSettingsRejection,
  parseMaxDynamicPaths,
  shouldSamplePaths,
} from '../sql/introspection';
import { jsonPathField, parseJsonPathTypes } from '../sql/jsonPaths';
import { hasFreshMetadata, invalidateMetadata, loadMetadata } from '../sql/metadataCache';
import { quoteDottedPath } from '../sql/queryBuilder';
import { buildSkipIndicesQuery, parseTextIndexes, TextIndexInfo } from '../sql/textIndex';
import { detectPruneColumn, PruneCandidateColumn, PruneColumn } from '../sql/pruneColumn';
import { runQueryRows } from '../data/runQuery';
import { SourceConfig } from '../types';
import { errMsg } from '../errMsg';
import { coarseTimeBucket } from '../sql/timeBucket';
import { buildMapKeyField, clearKeysCacheForTable, loadColumnKeys, MAX_MAP_KEY_FIELDS } from '../sql/keys';
import { clearValuesCacheForTable } from '../sql/kql/_values';
import { loadFieldSnapshot, saveFieldSnapshot } from '../data/fieldSnapshots';

// Re-exported for existing importers (FieldSidebar/FieldKeysPopover, sql/keys.ts,
// sql/kql/_values.ts) — the implementation itself now lives in sql/timeBucket.ts, which this file
// also depends on, to avoid a cycle with sql/keys.ts (see that module's cache-clear helpers below).
export { coarseTimeBucket };

// Schema queries (system.columns, JSON paths) go through the shared metadata layer
// (sql/metadataCache.ts): one in-flight request per datasource+database+table+kind, reused for the
// session and cleared on explicit refresh(). Map *keys* stay a separate, time-scoped sample
// (sql/keys.ts) — reading them costs real row data, so they're bounded to the current time window.
interface ColumnsResult {
  columns: FieldModel[];
  rawColumns: PruneCandidateColumn[];
}

function columnCacheKey(config: SourceConfig, table: string): string {
  return `${config.datasourceUid}:${config.database}:${table}`;
}

/** Identifies the table a discovery result belongs to; compare with `FieldDiscoveryResult.fieldsFor`. */
export function discoveryKey(
  config: Pick<SourceConfig, 'datasourceUid' | 'database' | 'logsTable'>,
  table?: string
): string {
  return `${config.datasourceUid}:${config.database}:${table ?? config.logsTable}`;
}

/** Max JSON-path discovery queries in flight at once — one per JSON column, so a wide schema
 *  doesn't open a connection per column at mount. */
const DISCOVERY_CONCURRENCY = 4;

/** Map columns whose keys are published as fields (the cap bounds the discovery queries of a wide schema). */
const MAX_MAP_COLUMNS = 6;

/**
 * Runs `fn` over `items` with at most `limit` in flight at once. Used by this file's Phase C
 * (JSON-path discovery) and by CreateDataViewModal's "Guess with AI" JSON-path scan. `fn` is
 * expected to handle its own errors — a rejection from `fn` propagates out of this function same
 * as Promise.all.
 */
export async function runWithConcurrencyLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Parses a `toJSONString(<array>)` cell into its non-empty strings; a malformed/absent cell throws. */
function parsePathList(cell: string): string[] {
  if (!cell) {
    return [];
  }
  const parsed = JSON.parse(cell);
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.map((p) => String(p)).filter((p) => p.length > 0);
}

/** Fetches (shared, cached) the column list + prune-candidate rows of a table. */
async function fetchColumns(config: SourceConfig, table: string, timeRange: TimeRange): Promise<ColumnsResult> {
  return loadMetadata(
    { datasourceUid: config.datasourceUid, database: config.database, table, kind: 'columns' },
    async () => {
      const rows = await runQueryRows({
        datasourceUid: config.datasourceUid,
        sql: buildColumnsQuery(config, table),
        timeRange,
        op: 'columns',
      });
      const named = rows.filter((r) => String(r['name'] ?? '').length > 0);
      const columns: FieldModel[] = named.map((r) => {
        const name = String(r['name']);
        const chType = String(r['type']);
        return {
          id: `col:${name}`,
          name,
          displayName: name,
          sqlExpr: name,
          type: inferFieldType(chType),
          source: 'column' as const,
          rawType: chType,
        };
      });
      const rawColumns: PruneCandidateColumn[] = named.map((r) => ({
        name: String(r['name']),
        type: String(r['type']),
        defaultKind: String(r['default_kind'] ?? ''),
        defaultExpression: String(r['default_expression'] ?? ''),
        isInPartitionKey: Number(r['is_in_partition_key'] ?? 0) === 1,
        isInPrimaryKey: Number(r['is_in_primary_key'] ?? 0) === 1,
        position: Number(r['position'] ?? 0),
      }));
      return { columns, rawColumns };
    }
  );
}

/**
 * Runs a discovery query built with the tuning settings (max_threads, memory guard); when the
 * server refuses them (readonly profile, setting constraint, unknown setting) the same query runs
 * again without. Any other error (a timeout above all) is not retried.
 */
async function runTuned(
  config: SourceConfig,
  timeRange: TimeRange,
  build: (tuning: boolean) => string
): Promise<Array<Record<string, unknown>>> {
  const run = (tuning: boolean) =>
    runQueryRows({ datasourceUid: config.datasourceUid, sql: build(tuning), timeRange, op: 'jsonPaths' });
  try {
    return await run(true);
  } catch (e) {
    if (isSettingsRejection(errMsg(e))) {
      return run(false);
    }
    throw e;
  }
}

/** Types of a JSON column's dynamic paths from the bounded sample (cheap, cached per column). */
function fetchJsonPathSample(config: SourceConfig, table: string, jsonColumn: string, timeRange: TimeRange) {
  return loadMetadata(
    { datasourceUid: config.datasourceUid, database: config.database, table, kind: 'jsonPaths', detail: `${jsonColumn}\u0000sample` },
    () =>
      runTuned(config, timeRange, (tuning) => buildJsonPathTypesSampleQuery(config, jsonColumn, { table, tuning })).then((rows) =>
        parseJsonPathTypes(rows.length > 0 ? String(rows[0]['types'] ?? '') : '')
      )
  );
}

/**
 * A JSON column's full path list (`distinctJSONPaths` over the whole table, see buildJsonPathsQuery):
 * the complete answer, but its cost grows with the table (seconds on large ones), so the page shows
 * the sample's paths first and this list replaces them when it lands.
 */
function fetchJsonPathList(config: SourceConfig, table: string, jsonColumn: string, timeRange: TimeRange): Promise<string[]> {
  return loadMetadata(
    { datasourceUid: config.datasourceUid, database: config.database, table, kind: 'jsonPaths', detail: jsonColumn },
    () =>
      runTuned(config, timeRange, (tuning) => buildJsonPathsQuery(config, jsonColumn, { table, tuning })).then((rows) =>
        parsePathList(rows.length > 0 ? String(rows[0]['paths'] ?? '') : '')
      )
  );
}

/** A JSON column's paths from a row sample (constant cost, may miss rare paths): see shouldSamplePaths. */
function fetchJsonPathSampledList(config: SourceConfig, table: string, jsonColumn: string, timeRange: TimeRange): Promise<string[]> {
  return loadMetadata(
    { datasourceUid: config.datasourceUid, database: config.database, table, kind: 'jsonPaths', detail: `${jsonColumn}\u0000sampledList` },
    () =>
      runTuned(config, timeRange, (tuning) => buildJsonPathsSampleQuery(config, jsonColumn, { table, tuning })).then((rows) =>
        parsePathList(rows.length > 0 ? String(rows[0]['paths'] ?? '') : '')
      )
  );
}

/** The table's row count from system.tables; undefined when unknown (a view, no access, an error). */
function fetchTableRows(config: SourceConfig, table: string, timeRange: TimeRange): Promise<number | undefined> {
  return loadMetadata(
    { datasourceUid: config.datasourceUid, database: config.database, table, kind: 'columns', detail: 'rows' },
    () =>
      runQueryRows({ datasourceUid: config.datasourceUid, sql: buildTableRowCountQuery(config, table), timeRange, op: 'columns' }).then(
        (rows) => {
          const n = rows.length > 0 ? Number(rows[0]['total_rows']) : NaN;
          return Number.isFinite(n) ? n : undefined;
        },
        () => undefined
      )
  );
}

// Text skip indexes per table (PERF-SEARCH), same lifetime as the metadata cache.
const textIndexCache = new Map<string, TextIndexInfo[]>();
/** Lookups in flight, so concurrent discoveries of one table share one request. */
const textIndexInFlight = new Map<string, Promise<TextIndexInfo[]>>();

/** The table's text skip indexes: cached, shared while in flight; a failure is [] and not cached. */
function loadTextIndexes(
  config: SourceConfig,
  table: string,
  timeRange: TimeRange,
  cKey: string
): Promise<TextIndexInfo[]> {
  const cached = textIndexCache.get(cKey);
  if (cached) {
    return Promise.resolve(cached);
  }
  const pending = textIndexInFlight.get(cKey);
  if (pending) {
    return pending;
  }
  const p = runQueryRows({
    datasourceUid: config.datasourceUid,
    sql: buildSkipIndicesQuery(config, table),
    timeRange,
    op: 'columns',
  })
    .then(
      (rows) => {
        const parsed = parseTextIndexes(rows);
        textIndexCache.set(cKey, parsed);
        return parsed;
      },
      () => [] as TextIndexInfo[]
    )
    .finally(() => textIndexInFlight.delete(cKey));
  textIndexInFlight.set(cKey, p);
  return p;
}

interface FieldsContextValue {
  fields: FieldModel[];
  /** Text skip indexes on the table (read-only discovery; empty when none / unreadable). */
  textIndexes?: TextIndexInfo[];
  /**
   * True until the field list is usable: the columns and each JSON column's sampled paths are
   * published (no longer until the slow whole-table path lists land).
   */
  loading: boolean;
  /**
   * False while discovery still enriches the list in the background (full JSON path lists, Map keys).
   * `loading` is false by then, so a consumer that must see every field (dropping a URL filter or
   * breakdown as "unknown", reconciling a query) waits for `complete` instead.
   */
  complete?: boolean;
  /** True when a big table's JSON path list came from a row sample and may miss rare paths. */
  sampled?: boolean;
  /** Reads the exact whole-table JSON path lists (the "Scan all fields" action). */
  scanAll?: () => void;
  error: string | null;
  refresh: () => void;
}

const NO_FIELDS: FieldModel[] = [];
const NO_TEXT_INDEXES: TextIndexInfo[] = [];

const EMPTY_FIELDS_CONTEXT: FieldsContextValue = {
  fields: [],
  loading: false,
  complete: true,
  error: null,
  refresh: () => {},
};

// Exported (not just useFields()) so pages that need the same discovered fields for query
// building — not just for descendant consumers like FieldSidebar/SearchBar — can call
// useFieldDiscovery() once and hand the value to <FieldsContext.Provider> directly.
/** What a detected prune column belongs to. */
function pruneKey(tableKey: string, config: SourceConfig): string {
  return `${tableKey}:${config.columns.timestamp}:${config.columns.partitionTimestamp}`;
}

export const FieldsContext = createContext<FieldsContextValue>(EMPTY_FIELDS_CONTEXT);

export function useFields(): FieldsContextValue {
  return useContext(FieldsContext);
}

export interface FieldDiscoveryOpts {
  /** Table to introspect. Defaults to config.logsTable (existing Logs behavior). */
  table?: string;
  /**
   * Phase A + B only (columns and the prune-column detection): no JSON-path or Map-key discovery,
   * no re-run on time range changes. For App.tsx's bootstrap, which only needs
   * `detectedPrune` — the page's own discovery shares the same `system.columns`
   * request through the metadata layer and owns the field lists.
   */
  columnsOnly?: boolean;
  /**
   * Look up the table's text skip indexes (default true). Visualize passes false: its queries do
   * not use them, so the lookup would only add a query to every open (round 3 #8).
   */
  textIndexes?: boolean;
}

export interface FieldDiscoveryResult extends FieldsContextValue {
  /**
   * Coarse index-pruning column inferred for `config.columns.timestamp` (see sql/pruneColumn.ts):
   * null when the table has none, undefined while the columns are not known yet.
   */
  detectedPrune: PruneColumn | null | undefined;
  /**
   * `discoveryKey` of the table `fields` were discovered for ('' before the first result). After a
   * data view switch, `fields` still holds the previous table's fields until the new discovery
   * publishes — a consumer that must not mix the two (Visualize) waits until this matches.
   */
  fieldsFor: string;
}

/**
 * Discovers the fields of a table, in three phases:
 *
 *   A. top-level columns — one `system.columns` query, cached per table;
 *   B. Tuple elements — synchronous parse of the type strings A already fetched, no query;
 *   C. paths inside native JSON columns — one `distinctJSONPaths` query per JSON column, cached
 *      per column, published as first-class `source: 'json'` fields.
 *
 * Map keys are the deliberate exception: they stay on-demand (FieldKeysPopover → sql/keys.ts,
 * `buildMapKeysQuery`), because listing them always costs a scan of real row data, while Phase C's
 * query is answered from part metadata (see buildJsonPathsQuery's doc comment for the exact
 * conditions that keeps true — chiefly: it must carry no WHERE).
 */
export function useFieldDiscovery(
  config: SourceConfig,
  timeRange: TimeRange,
  opts: FieldDiscoveryOpts = {}
): FieldDiscoveryResult {
  const { table, columnsOnly = false, textIndexes: wantTextIndexes = true } = opts;
  const resolvedTable = table ?? config.logsTable;
  const [fields, setFields] = useState<FieldModel[]>([]);
  // Starts true (not false): discovery always kicks off on mount once datasourceUid is known, so
  // an initial `false` is indistinguishable from "already checked, found nothing" to consumers
  // like BreakdownPicker's severity-fallback guard — that false-negative made it permanently
  // downgrade the severity breakdown to "none" on every fresh load, before fields even arrived.
  const [loading, setLoading] = useState(true);
  const [complete, setComplete] = useState(false);
  const [sampled, setSampled] = useState(false);
  const forceFullRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  // Keyed by table + time column: a prune column detected for another view must never reach this one.
  const [detected, setDetected] = useState<{ key: string; prune: PruneColumn | null }>({ key: '', prune: null });
  const [fieldsFor, setFieldsFor] = useState('');
  const [textIndexes, setTextIndexes] = useState<TextIndexInfo[]>([]);
  const runRef = useRef(0);

  // Only the bootstrap reads the prune column; a page's config already carries the resolved one.
  const savedPrune = columnsOnly ? config.columns.partitionTimestamp : '';

  const bucket = useMemo(() => (columnsOnly ? '' : coarseTimeBucket(timeRange)), [timeRange, columnsOnly]);

  async function loadFields(invalidateColumns = false, forceFull = false) {
    forceFullRef.current = forceFull;
    if (!config.datasourceUid) {
      // No datasource configured yet — nothing to discover. Without this, `loading` (which
      // starts true) never resolves, so sidebar/pickers spin forever until a datasource shows up.
      setFields([]);
      setFieldsFor(columnCacheKey(config, resolvedTable));
      setLoading(false);
      setComplete(true);
      return;
    }
    const runId = ++runRef.current;
    setComplete(false);
    setSampled(false);
    const cKey = columnCacheKey(config, resolvedTable);
    const snapshotKey = `${cKey}\u0000${config.columns.timestamp}`;

    if (invalidateColumns) {
      invalidateMetadata(config.datasourceUid, config.database, resolvedTable);
      textIndexCache.delete(cKey);
      // Map-key and value-suggestion caches are sample-scoped (a LIMIT-bounded read of row data,
      // not metadata), so an explicit "reload fields" gesture should drop them too — otherwise a
      // key/value added after the last sample stays invisible even though the user just asked for
      // fresh data.
      clearKeysCacheForTable(config.datasourceUid, resolvedTable);
      clearValuesCacheForTable(config.datasourceUid, resolvedTable);
    }

    // Text skip indexes (cached per table), looked up alongside the columns rather than after them:
    // both are metadata reads, so a page waits one round trip instead of two. Best effort: an
    // unreadable system table just means the plain ILIKE forms are used.
    const textIdxPromise: Promise<TextIndexInfo[]> =
      columnsOnly || !wantTextIndexes
        ? Promise.resolve([])
        : loadTextIndexes(config, resolvedTable, timeRange, cKey);

    // The fields this browser found for the table last time, shown at once while discovery
    // refreshes them (still `loading`, so nothing waits on them as final).
    const freshColumns = hasFreshMetadata({ datasourceUid: config.datasourceUid, database: config.database, table: resolvedTable, kind: 'columns' });
    const snap =
      !columnsOnly && !invalidateColumns && fieldsFor !== cKey && !freshColumns ? loadFieldSnapshot(snapshotKey) : undefined;
    if (snap) {
      setFields(snap);
      setFieldsFor(cKey);
      setError(null);
    }

    // Top-level columns (time-independent, shared + cached per table by the metadata layer).
    let columns: FieldModel[];
    let rawColumns: PruneCandidateColumn[];
    // `fieldsFor !== cKey`: a switch to a cached table still has JSON paths to wait for.
    if (fieldsFor !== cKey || !hasFreshMetadata({ datasourceUid: config.datasourceUid, database: config.database, table: resolvedTable, kind: 'columns' })) {
      setLoading(true);
    }
    try {
      ({ columns, rawColumns } = await fetchColumns(config, resolvedTable, timeRange));
    } catch (e) {
      if (runRef.current === runId) {
        // Another table's fields don't stand in for the ones that failed to load.
        if (fieldsFor !== cKey) {
          setFields([]);
          setTextIndexes([]);
          setFieldsFor(cKey);
        }
        setError(errMsg(e));
        setLoading(false);
        setComplete(true);
      }
      return;
    }

    if (runRef.current !== runId) {
      return;
    }

    // Phase B — Tuple elements. Unlike Map keys or JSON paths, no query is needed: a Tuple's
    // element list is fully determined by the type string Phase A already fetched
    // (system.columns), so this is a synchronous parse, not a scan.
    // See parseTupleElements' doc comment (sql/fieldModel.ts) for the one-level-flatten boundary.
    const tupleFields: FieldModel[] = [];
    for (const col of columns) {
      if (col.type !== 'tuple' || !col.rawType) {
        continue;
      }
      for (const el of parseTupleElements(col.rawType)) {
        tupleFields.push({
          id: `tuple:${col.name}:${el.name}`,
          name: el.name,
          displayName: `${col.name}.${el.name}`,
          sqlExpr: quoteDottedPath(col.name, el.name),
          type: inferFieldType(el.type),
          source: 'tuple',
          tupleColumn: col.name,
        });
      }
    }

    const pruneColumn = detectPruneColumn(rawColumns, config.columns.timestamp, config.columns.partitionTimestamp);

    // Publish what's already known before Phase C runs, so the sidebar paints immediately instead
    // of waiting on a round-trip per JSON column. `loading` deliberately stays true until Phase C
    // settles — LogDetailDrawer blocks on it, and BreakdownPicker's severity guard reads it.
    if (runRef.current !== runId) {
      return;
    }
    // A snapshot's JSON paths and Map keys stay listed (for columns that still exist) until the
    // fresh ones replace them, so the list doesn't shrink and grow back.
    const names = new Set(columns.map((c) => c.name));
    const snapJson = (snap ?? []).filter((f) => f.source === 'json' && names.has(f.jsonColumn ?? ''));
    const snapMap = (snap ?? []).filter((f) => f.source === 'map' && names.has(f.mapColumn ?? ''));
    setFields([...columns, ...tupleFields, ...snapJson, ...snapMap]);
    setFieldsFor(cKey);
    setError(null);
    setDetected({ key: pruneKey(cKey, config), prune: pruneColumn });
    if (columnsOnly) {
      setLoading(false);
      setComplete(true);
      return;
    }

    // Phases C (JSON paths) and D (Map keys) run side by side and each publishes what it has as soon
    // as it lands: a slow whole-table JSON path list no longer holds back the sample's paths or the
    // Map keys. Columns stay first in the published array: buildFieldIndex (sql/fields.ts) is
    // first-wins on `byName`, so a real column keeps its bare name against a same-named path.
    let jsonFields: FieldModel[] = snapJson;
    let mapFields: FieldModel[] = snapMap;
    const publish = () => {
      if (runRef.current === runId) {
        setFields([...columns, ...tupleFields, ...jsonFields, ...mapFields]);
        setFieldsFor(cKey);
      }
    };
    const mapsDone = loadMapKeyFields(columns, runId).then((f) => {
      mapFields = f;
      publish();
    });

    const jsonCols = columns.filter((c) => c.type === 'json');
    const perCol = new Map<string, FieldModel[]>();
    // Until a column's own paths land, its snapshot paths stand in.
    const flatJson = () => jsonCols.flatMap((c) => perCol.get(c.name) ?? snapJson.filter((f) => f.jsonColumn === c.name));
    const failedCols: string[] = [];
    const sampledCols = new Set<string>();
    let partial = false;
    // Declared paths keep their declared type; dynamic ones are read as the typed subcolumn the
    // sample saw (or stay a bare 'string' Dynamic) — see sql/jsonPaths.ts.
    const buildCol = (col: FieldModel, paths: string[], types: Map<string, string[]>) => {
      const declared = new Map(parseJsonTypedPaths(col.rawType ?? '').map((p) => [p.path, p.type]));
      return paths.map((path) => jsonPathField(col.name, path, declared.get(path), types.get(path)));
    };
    // Stage 1 (the list is usable): each column's types sample, a few rows and fast. Its paths are
    // published as they land, and `loading` ends once every column has them (or has failed).
    const sampleOf = new Map<string, Promise<Map<string, string[]> | null>>();
    const usable = new Map<string, () => void>();
    const usableAll = Promise.all(jsonCols.map((c) => new Promise<void>((res) => usable.set(c.name, res))));
    const stage1 = runWithConcurrencyLimit(jsonCols, DISCOVERY_CONCURRENCY, async (col) => {
      const p = fetchJsonPathSample(config, resolvedTable, col.name, timeRange).catch(() => null);
      sampleOf.set(col.name, p);
      const types = await p;
      if (types && types.size > 0 && runRef.current === runId) {
        perCol.set(col.name, buildCol(col, [...types.keys()].sort(), types));
        jsonFields = flatJson();
        publish();
        usable.get(col.name)?.();
      }
    });
    // Stage 2 (complete): the whole-table path list per column (or, on a big table with paths in
    // shared data, a row sample of it), published column by column as each lands.
    // Row count only when some column overflows max_dynamic_paths (one query, shared).
    let rowsP: Promise<number | undefined> | undefined;
    const tableRows = () => (rowsP ??= fetchTableRows(config, resolvedTable, timeRange));
    const stage2 = runWithConcurrencyLimit(jsonCols, DISCOVERY_CONCURRENCY, async (col) => {
      try {
        await stage1;
        const types = (await sampleOf.get(col.name)) ?? null;
        const useSample =
          !!types &&
          !forceFullRef.current &&
          types.size > parseMaxDynamicPaths(col.rawType) &&
          shouldSamplePaths(await tableRows(), types.size, parseMaxDynamicPaths(col.rawType));
        const declaredPaths = parseJsonTypedPaths(col.rawType ?? '').map((p) => p.path);
        const r = await (useSample
          ? fetchJsonPathSampledList(config, resolvedTable, col.name, timeRange).then((paths) => ({
              paths: [...new Set([...paths, ...declaredPaths, ...(types?.keys() ?? [])])].sort(),
              sampled: true,
            }))
          : fetchJsonPathList(config, resolvedTable, col.name, timeRange).then((paths) => ({ paths, sampled: false }))
        ).catch((e) => ({ error: errMsg(e) }));
        if (runRef.current !== runId) {
          return;
        }
        if ('paths' in r) {
          if (r.sampled) {
            sampledCols.add(col.name);
          }
          perCol.set(col.name, buildCol(col, r.paths, types ?? new Map()));
          jsonFields = flatJson();
          publish();
        } else {
          partial = true;
          if (!types) {
            // One unreadable JSON column must not cost the user every other field.
            failedCols.push(col.name);
            perCol.set(col.name, []);
          }
        }
      } finally {
        usable.get(col.name)?.();
      }
    });
    await usableAll;
    if (runRef.current !== runId) {
      return;
    }
    jsonFields = flatJson();
    publish();
    const textIdx = await textIdxPromise;
    if (runRef.current !== runId) {
      return;
    }
    setTextIndexes(textIdx);
    setLoading(false);
    await Promise.all([stage1, stage2]);
    if (runRef.current !== runId) {
      return;
    }
    jsonFields = flatJson();
    publish();
    setSampled(sampledCols.size > 0);
    setError(
      failedCols.length > 0
        ? `Field discovery failed for: ${failedCols.join(', ')}. Some JSON attribute fields may be missing.`
        : null
    );
    await mapsDone;
    if (runRef.current !== runId) {
      return;
    }
    setComplete(true);
    // Only a complete discovery becomes the next visit's first list.
    if (!partial) {
      saveFieldSnapshot(snapshotKey, [...columns, ...tupleFields, ...jsonFields, ...mapFields]);
    }
  }

  // Phase D — Map keys as first-class fields (Kibana parity: `ResourceAttributes.host.name`).
  // Never blocking: a failed or slow key sample must not cost the user the fields already shown.
  // The sample is any rows of the recent window (no filters, no ORDER BY: ClickHouse stops after a
  // few granules), capped per column, so the list is stable across search / filter changes.
  async function loadMapKeyFields(columns: FieldModel[], runId: number): Promise<FieldModel[]> {
    const mapCols = columns
      .filter((c) => c.type === 'map')
      .map((c) => c.name)
      .slice(0, MAX_MAP_COLUMNS);
    const mapTypes = new Map(columns.map((c) => [c.name, c.rawType] as const));
    if (mapCols.length === 0 || runRef.current !== runId) {
      return [];
    }
    const windows = buildDiscoveryWindows(config, timeRange.to.valueOf() - timeRange.from.valueOf());
    const perMap = await runWithConcurrencyLimit(mapCols, DISCOVERY_CONCURRENCY, async (name) => {
      try {
        const res = await loadColumnKeys(config, name, {
          table: resolvedTable,
          // Time-bounded (latest hour of the range first, widened while the sample finds nothing) — never a
          // whole-table read; see buildDiscoveryWindows.
          conditions: windows[0],
          fallbackWindows: windows.slice(1),
          timeRange,
          cacheKey: 'fields',
          ordered: false,
        });
        return res.keys
          .map((k) => k.key)
          .sort((a, b) => a.localeCompare(b))
          .slice(0, MAX_MAP_KEY_FIELDS)
          .map((key) => buildMapKeyField(name, { key }, mapTypes.get(name)));
      } catch {
        return [] as FieldModel[];
      }
    });
    return perMap.flat();
  }

  const refresh = () => loadFields(true);
  const scanAll = () => loadFields(false, true);

  // loadFields fetches columns and mirrors the result into state — an external fetch synced to
  // React, not a render-time update.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadFields();
    // R5-TABS: a page gone (a Discover tab switch) must not keep starting Map-key samples after its
    // earlier phases settle. The next run bumps the id itself, so this only matters on unmount.
    const run = runRef;
    return () => {
      run.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.datasourceUid, config.database, resolvedTable, bucket, config.columns.timestamp, savedPrune]);

  // After a table switch the state still holds the previous table's discovery until the new one
  // publishes: report "loading, nothing known" instead, so no query mixes the two tables.
  const key = columnCacheKey(config, resolvedTable);
  const stale = fieldsFor !== key;
  return {
    fields: stale ? NO_FIELDS : fields,
    textIndexes: stale ? NO_TEXT_INDEXES : textIndexes,
    loading: stale || loading,
    complete: !stale && complete,
    sampled: !stale && sampled,
    scanAll,
    error: stale ? null : error,
    refresh,
    detectedPrune: detected.key === pruneKey(key, config) ? detected.prune : undefined,
    fieldsFor,
  };
}
