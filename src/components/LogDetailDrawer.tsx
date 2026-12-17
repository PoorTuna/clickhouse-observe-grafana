import React, { useEffect, useMemo, useRef, useState } from 'react';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import {
  useStyles2,
  useTheme2,
  Icon,
  IconButton,
  Input,
  Switch,
  TabsBar,
  Tab,
  Spinner,
  Pagination,
  Alert,
  Button,
} from '@grafana/ui';
import { LogRow, FilterPill, SourceConfig, SelectedColumn } from '../types';
import { FieldModel, FieldType } from '../sql/fieldModel';
import { groupAttributes, flattenJson, parseJsonColumnValue, GroupedAttrRow } from '../sql/schema';
import { copyToClipboard, fieldActions, isFilterableValue, valueActions } from '../actions/registry';
import { FieldTypeFilter } from './FieldSidebar/FieldTypeFilter';
import { loadDocPins, saveDocPins } from '../state/docPins';
import { ActionIconButton } from '../actions/ActionIconButton';
import { CORE_ALIAS } from '../sql/queryBuilder';
import { isRowIdAlias } from '../sql/rowId';
import { formatTimestamp } from './LogsTable';
import { useTimeZoneSettings } from '../utils/timeZone';
import { makeColumnKey, fieldToColumn } from './FieldSidebar/FieldSidebar';
import { FIELD_TYPE_ICONS } from './FieldSidebar/fieldIcons';
import { fieldTypeColor } from './FieldSidebar/fieldTypeColors';
import { JsonTree, allContainerPaths } from './JsonTree';
import { isConvertedTimestamp } from '../sql/timeExpr';
import { withIsoTimestamps } from '../utils/isoTime';
import { breakAtDots } from '../utils/breakAtDots';

/** Keys that drive document navigation must not be taken from text inputs or native controls. */
function isTextEntryTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) {
    return false;
  }
  const tag = el.tagName.toLowerCase();
  if (tag === 'textarea' || tag === 'select' || el.isContentEditable) {
    return true;
  }
  if (tag === 'input') {
    const type = (el as HTMLInputElement).type;
    return type !== 'checkbox' && type !== 'radio' && type !== 'button';
  }
  return el.getAttribute('role') === 'slider';
}

interface FlatAttrRow {
  key: string;
  value: string;
  sqlExpr: string;
  type: FieldType;
}

/**
 * Flattens effectiveRow's plain top-level entries into flat Field|Value rows, skipping container
 * columns (handled separately by flattenAttrGroups, below, via their already-flattened dotted-path
 * children). A JSON-typed column that isn't one of the configured attribute containers gets its
 * own dotted-path flattening here too — the same treatment every other JSON column in this app
 * gets, instead of falling through to a single stringified blob row.
 */
function flattenRowEntries(
  row: Record<string, unknown>,
  containerCols: Set<string>,
  jsonColumns: Set<string>,
  timestampSqlExpr: string,
  resolveType: (sqlExpr: string) => FieldType
): FlatAttrRow[] {
  const flat: FlatAttrRow[] = [];
  for (const [k, v] of Object.entries(row)) {
    // Row-id aliases (sql/rowId.ts) only exist for the point lookup — not fields of the document.
    if (!k || containerCols.has(k) || isRowIdAlias(k)) {
      continue;
    }
    // The mapped timestamp column (and its OTel alias) renders as a raw epoch/DateTime value
    // otherwise — every other timestamp-shaped value in this UI (header, table) goes through
    // formatTimestamp, so this flat list shouldn't be the one place that doesn't.
    const isTimestampField = k === timestampSqlExpr || k === CORE_ALIAS.timestamp;
    if (jsonColumns.has(k)) {
      const leaves = flattenJson(parseJsonColumnValue(v));
      if (leaves.length > 0) {
        for (const leaf of leaves) {
          const sqlExpr = `${k}.${leaf.key}`;
          // Resolve through discovered fields instead of hard-coding 'string' — a JSON leaf can
          // be numeric/boolean/etc, and painting every leaf as 'string' made its type icon (and,
          // now, its color) lie about what's actually in the column.
          flat.push({ key: sqlExpr, value: leaf.value, sqlExpr, type: resolveType(sqlExpr) });
        }
        continue;
      }
    }
    flat.push({
      key: k,
      value: isTimestampField
        ? formatTimestamp(v)
        : v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''),
      sqlExpr: k,
      type: resolveType(k),
    });
  }
  return flat;
}

/** Flattens groupAttributes()'s per-column groups (Map/JSON attribute containers) into the same
 *  flat Field|Value row shape flattenRowEntries produces, so both merge into one sortable list. */
function flattenAttrGroups(
  attrGroups: Array<{ col: string; rows: GroupedAttrRow[] }>,
  resolveType: (sqlExpr: string) => FieldType
): FlatAttrRow[] {
  const flat: FlatAttrRow[] = [];
  for (const g of attrGroups) {
    for (const r of g.rows) {
      flat.push({ key: `${g.col}.${r.key}`, value: r.value, sqlExpr: r.sqlExpr, type: resolveType(r.sqlExpr) });
    }
  }
  return flat;
}

interface LogDetailDrawerProps {
  /** Narrow (grid-projection) row — always present, used for the header summary which must
   * open instantly regardless of whether the full row has hydrated yet. */
  row: LogRow;
  /**
   * Full-row data (all columns, incl. Map attribute columns), fetched lazily by the caller and
   * matched to `row` by content key — see logRowKey() in sql/queryBuilder.ts. Undefined while
   * unhydrated/hydrating, or in raw-SQL mode where the caller passes `row` straight through
   * (LogsExplorer.tsx's detailRow memo). While undefined (and fieldsLoading isn't also false), the
   * panel body blocks on a loading spinner instead of rendering `row`'s narrow grid columns as if
   * they were the whole row — see `blocked` below. This reverses this prop's old contract, which
   * fell back to `row` and rendered a partial field list; that partial state was indistinguishable
   * from "this row genuinely only has 5 fields," which is the bug this change fixes.
   */
  detailRow?: LogRow;
  /** True while a hydrate fetch for detailRow's page is in flight. */
  detailLoading?: boolean;
  /** True while field discovery (Map keys / JSON paths — see useFieldDiscovery) is still running.
   *  The panel body blocks until this is false too, not just detailRow — otherwise a Map/JSON
   *  column's dotted-path children render before discovery knows the column is Map/JSON-typed. */
  fieldsLoading?: boolean;
  /** Set when field discovery failed (see FieldsContext's error state) — surfaced as a blocking
   *  error alongside detailError rather than silently discovered fields. */
  fieldsError?: string | null;
  /** Set when hydrating detailRow failed outright, or its fallback also couldn't find the row
   *  (e.g. a multi-replica read miss) — surfaced as a blocking error with a Retry action instead
   *  of falling back to a partial field list. */
  detailError?: string | null;
  /** Re-attempts hydration for the currently open row. Required for the error state's Retry button. */
  onRetryHydrate?: () => void;
  config: SourceConfig;
  /** Discovered fields (from useFieldDiscovery) — used to tell JSON-typed attribute columns apart
   *  from Map-typed ones so flattened attribute rows get the right SQL accessor. Optional: omitted
   *  callers fall back to treating every attribute column as Map. */
  fields?: FieldModel[];
  /** Currently-selected table columns — drives the "selected only" toggle and the add/remove-column action. */
  columns: SelectedColumn[];
  onClose: () => void;
  /** "Expand" toggle — grows the detail pane to near-full width. Omit to hide the button. */
  expanded?: boolean;
  onToggleExpanded?: () => void;
  onAddFilter: (filter: FilterPill) => void;
  onToggleColumn?: (col: SelectedColumn) => void;
  /** Resolves the mapped traceId column's value to a ClickHouse Explore trace-view URL (see
   *  data/traceLinks.ts). Returns undefined while resolving or when the datasource has no
   *  Traces config — the traceId then renders as plain text instead of a link. */
  getTraceHref?: (traceId: string) => string | undefined;
  /** Step to the previous/next document (every loaded row; the next one may be fetched on
   *  demand). Omit to hide the nav control. ←/→ inside the panel do the same (Kibana). */
  onPrev?: () => void;
  onNext?: () => void;
  /** Jump to the first/last loaded document (DISC-DOC-01 `|‹` / `›|`). */
  onFirst?: () => void;
  onLast?: () => void;
  /** e.g. "3 of 200" */
  navLabel?: string;
  /** "View single document" (permalink to this one document). Omit to hide it. */
  onViewSingleDocument?: () => void;
  /** DISC-DOC-02 "View surrounding documents" action. Omit to hide it (no timestamp, raw SQL). */
  onViewSurrounding?: () => void;
  /** Extra content under the header toolbar (the APM links and trace summary). Omit to hide. */
  apmSlot?: React.ReactNode;
}

type DrawerTab = 'table' | 'json';

/** Flat field list is paginated 25 rows per page (spec DISC-DOC-01). */
const FIELDS_PAGE_SIZE = 25;

/** Values "Hide null fields" treats as empty: missing/null (rendered '') and empty containers. */
const EMPTY_VALUES = new Set(['', '{}', '[]']);
/** Types whose rows never get "field present": always set (time) or a whole container blob. */
const NO_EXISTS_TYPES = new Set<FieldType>(['time', 'map', 'json', 'tuple', 'array']);
/** Attribute values longer than this render truncated, with a "Show more" toggle. */
const VALUE_TRUNCATE_LEN = 300;

export function LogDetailDrawer({
  row,
  detailRow,
  // detailLoading is accepted for API completeness (LogsExplorer still tracks it for other UI)
  // but isn't read here — `blocked` below derives purely from detailRow/fieldsLoading, since a
  // background re-hydrate of an already-cached row (e.g. after Retry) shouldn't re-block the panel.
  fieldsLoading,
  fieldsError,
  detailError,
  onRetryHydrate,
  config,
  fields,
  columns,
  onClose,
  expanded,
  onToggleExpanded,
  onAddFilter,
  onToggleColumn,
  getTraceHref,
  onPrev,
  onNext,
  onFirst,
  onLast,
  navLabel,
  onViewSurrounding,
  onViewSingleDocument,
  apmSlot,
}: LogDetailDrawerProps) {
  const styles = useStyles2(getStyles);
  // Focus moves into the panel when it opens (Escape and ←/→ then work at once); the grid gives
  // it back to the row when the panel closes (LogsTable).
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    panelRef.current?.focus({ preventScroll: true });
  }, []);
  const onPanelKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Only keys from the panel's own DOM: popovers rendered in a Portal (type filter) bubble
    // through React but handle their own Escape / arrows.
    if (e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) {
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.altKey && !e.ctrlKey && !e.metaKey && !isTextEntryTarget(e.target)) {
      const step = e.key === 'ArrowLeft' ? onPrev : onNext;
      if (step) {
        e.preventDefault();
        step();
      }
    }
  };
  const theme = useTheme2();
  const [searchAttr, setSearchAttr] = useState('');
  const [activeTab, setActiveTab] = useState<DrawerTab>('table');
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [hideNull, setHideNull] = useState(false);
  const [typeFilter, setTypeFilter] = useState<Set<FieldType>>(() => new Set());
  // Pinned field SQL expressions for this table, in pin order (per browser tab).
  const pinTable = `${config.database}.${config.logsTable}`;
  const [pinState, setPinState] = useState(() => ({ table: pinTable, pins: loadDocPins(pinTable) }));
  const pinnedFields = useMemo(
    () => (pinState.table === pinTable ? pinState.pins : loadDocPins(pinTable)),
    [pinState, pinTable]
  );
  useEffect(() => {
    if (pinState.table === pinTable) {
      saveDocPins(pinTable, pinState.pins);
    }
  }, [pinState, pinTable]);
  const togglePin = (sqlExpr: string) => {
    const next = pinnedFields.includes(sqlExpr) ? pinnedFields.filter((x) => x !== sqlExpr) : [...pinnedFields, sqlExpr];
    setPinState({ table: pinTable, pins: next });
    setFieldsPage(0); // show the pinned row at the top
  };
  const [expandedValues, setExpandedValues] = useState<Set<string>>(new Set());
  const [fieldsPage, setFieldsPage] = useState(0);

  const toggleValueExpanded = (key: string) => {
    setExpandedValues((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  // Header summary reads the narrow `row` directly — it must render instantly, before/without
  // the full row ever arriving (timestamp, prev/next nav, expand/close, tabs). The panel *body*
  // below blocks separately — see `blocked`/`failure` — until both the full row and field
  // discovery have landed, rather than rendering `row`'s narrow grid columns as a stand-in.
  const timestamp = formatTimestamp(row[CORE_ALIAS.timestamp]);
  const effectiveRow = detailRow ?? row;
  // detailRow undefined covers both "still hydrating" and "hydration hasn't been kicked off yet"
  // (e.g. the effect that calls hydrateRow hasn't run this render) — either way, the body isn't
  // ready to show real data. fieldsLoading blocks too: Map/JSON columns can't be told apart from
  // plain columns (see jsonColumns/mapColumns below) until discovery finishes, so blocking only on
  // detailRow would flash unflattened attribute blobs for a moment on every fresh page load.
  const blocked = Boolean(fieldsLoading);
  // Progressive load: until the full row arrives the body shows the grid's own values at once, with
  // skeleton rows for the fields still pending (the header and these values never wait on it).
  const partial = !detailRow && !detailError;
  // A discovery error only blocks the document when no field is known at all (the columns query
  // failed). After a partial failure (one JSON column's path lookup) the columns, and so every
  // Map / JSON column's type, are known: the document renders, its JSON flattened from the row.
  const failure = detailError ?? ((fields ?? []).length === 0 ? fieldsError : null) ?? null;
  const c = config.columns;
  const jsonColumns = useMemo(
    () =>
      new Set(
        (fields ?? []).filter((f) => f.source === 'column' && f.type === 'json').map((f) => f.name)
      ),
    [fields]
  );
  // Auto-detected Map-typed columns (no config mapping required, same as jsonColumns above) —
  // any of these gets flattened into dotted-path rows by groupAttributes below, instead of
  // requiring the 3 "Resource/Log/Scope Attributes" fields the Logs data-view editor used to have.
  const mapColumns = useMemo(
    () =>
      new Set(
        (fields ?? []).filter((f) => f.source === 'column' && f.type === 'map').map((f) => f.name)
      ),
    [fields]
  );
  // sqlExpr -> discovered type, used to prefix each flat row with a type icon.
  // Also keyed by display name: a JSON leaf row is named `Payload.request.duration_ms` while its
  // discovered field may read the typed subcolumn (`….:Int64`, sql/jsonPaths.ts).
  const typeByExpr = useMemo(() => {
    const m = new Map((fields ?? []).map((f) => [f.sqlExpr, f.type] as const));
    for (const f of fields ?? []) {
      if (f.source === 'json' && !m.has(f.displayName)) {
        m.set(f.displayName, f.type);
      }
    }
    return m;
  }, [fields]);
  // A converted time field (epoch / text, PLAN #16d): the raw column is an ordinary number / text
  // field; only the converted value (CORE_ALIAS.timestamp, in every projection) is the time.
  const rawTimeCol = isConvertedTimestamp(config) ? '' : c.timestamp;
  const resolveType = (sqlExpr: string): FieldType => {
    if ((rawTimeCol && sqlExpr === rawTimeCol) || sqlExpr === CORE_ALIAS.timestamp) {
      return 'time';
    }
    return typeByExpr.get(sqlExpr) ?? 'string';
  };

  // The JSON tab renders fully expanded by default — every object/array node open, not
  // just the root.
  const jsonExpandedPaths = useMemo(() => allContainerPaths(effectiveRow), [effectiveRow]);
  // The JSON tab shows times as ISO 8601 like Kibana (the datasource hands them over as epoch ms):
  // the view's time column and every other DateTime column, e.g. the partition column
  // `TimestampTime` (round 2 #18). A numeric column converted to time (rawTimeCol '') stays a number.
  const jsonRow = useMemo(() => {
    const dateTimeCols = (fields ?? [])
      .filter((f) => f.source === 'column' && f.type === 'time' && f.name !== c.timestamp)
      .map((f) => f.name);
    return withIsoTimestamps(effectiveRow, [rawTimeCol, CORE_ALIAS.timestamp, ...dateTimeCols]);
  }, [effectiveRow, rawTimeCol, fields, c.timestamp]);

  // Flat Field | Value table — no OTel category grouping. Map/JSON container
  // columns (ResourceAttributes, LogAttributes, …) are excluded in their raw blob form and
  // replaced by their already-flattened dotted-path children from groupAttributes, so
  // "LogAttributes.http.method" is its own row instead of one giant stringified-object row.
  const containerCols = useMemo(
    () => new Set([...mapColumns, ...jsonColumns, ...(c.spanAttributes ? [c.spanAttributes] : [])]),
    [mapColumns, jsonColumns, c.spanAttributes]
  );
  const attrGroups = useMemo(
    () => groupAttributes(effectiveRow, config.columns, mapColumns, jsonColumns),
    [effectiveRow, config.columns, mapColumns, jsonColumns]
  );
  const { timeZone } = useTimeZoneSettings();
  const allRows = useMemo(() => {
    const flat = [
      ...flattenRowEntries(effectiveRow, containerCols, jsonColumns, rawTimeCol, resolveType),
      ...flattenAttrGroups(attrGroups, resolveType),
    ];
    return flat.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveRow, containerCols, attrGroups, rawTimeCol, jsonColumns, typeByExpr, timeZone]);


  // Reset per-log UI state (not the search/selected-only filters, which the user likely wants to
  // keep applied while stepping through prev/next) whenever a new log is opened.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setExpandedValues(new Set());
    setFieldsPage(0);
  }, [row]);

  const isColumnSelected = (clickhouseField: string): boolean =>
    columns.some((c) => c.sqlExpr === clickhouseField);

  const toggleAsColumn = (field: string, clickhouseField: string) => {
    if (!onToggleColumn) {
      return;
    }
    const existing = columns.find((c) => c.sqlExpr === clickhouseField);
    if (existing) {
      onToggleColumn(existing);
      return;
    }
    // Reuse the discovered FieldModel (same id/key the sidebar would produce via fieldToColumn)
    // when one matches this sqlExpr, so adding the same field from the drawer vs. the sidebar
    // converges on one column instead of two — a raw `id: clickhouseField` here previously
    // diverged from the sidebar's `id: field.id`, letting the same field be added twice, and
    // `'fld_' + makeColumnKey(...)` double-prefixed the alias (makeColumnKey already adds `fld_`).
    const discovered = fields?.find((f) => f.sqlExpr === clickhouseField);
    onToggleColumn(
      discovered
        ? fieldToColumn(discovered)
        : {
            id: clickhouseField,
            key: makeColumnKey(clickhouseField),
            sqlExpr: clickhouseField,
            displayName: field,
            type: 'string',
            isCore: false,
          }
    );
  };

  const filterMatch = (key: string, value: string): boolean => {
    if (!searchAttr) {
      return true;
    }
    const q = searchAttr.toLowerCase();
    return key.toLowerCase().includes(q) || String(value).toLowerCase().includes(q);
  };

  // Rows after search / Selected only / Hide null — the type filter's counts describe these, so a
  // type's badge matches what picking it shows.
  const baseRows = allRows
    .filter((r) => filterMatch(r.key, r.value))
    .filter((r) => !selectedOnly || isColumnSelected(r.sqlExpr))
    .filter((r) => !hideNull || !EMPTY_VALUES.has(r.value.trim()));
  const typeCounts: Partial<Record<FieldType, number>> = {};
  for (const r of baseRows) {
    typeCounts[r.type] = (typeCounts[r.type] ?? 0) + 1;
  }

  const renderAttrRow = (field: string, value: string, sqlExpr: string = field, type: FieldType = 'string') => {
    const clickhouseField = sqlExpr;
    const isSelected = isColumnSelected(clickhouseField);
    if (selectedOnly && !isSelected) {
      return null;
    }
    const valueKey = `${field}:${clickhouseField}`;
    const isPinned = pinnedFields.includes(clickhouseField);
    const isLong = value.length > VALUE_TRUNCATE_LEN;
    const isValueExpanded = expandedValues.has(valueKey);
    const displayValue = isLong && !isValueExpanded ? value.slice(0, VALUE_TRUNCATE_LEN) + '…' : value;
    const traceHref =
      clickhouseField === config.columns.traceId ? getTraceHref?.(value) : undefined;
    return (
      <div key={field} className={cx(styles.attrRow, isPinned && styles.attrRowPinned)} data-testid="doc-field-row">
        <span className={styles.attrKey} title={field}>
          <Icon
            className={styles.attrTypeIcon}
            name={FIELD_TYPE_ICONS[type] as any}
            size="sm"
            style={{ color: fieldTypeColor(theme, type) }}
          />
          <span className={styles.attrKeyText}>{breakAtDots(field)}</span>
          {isPinned && <Icon name="gf-pin" size="xs" className={styles.pinMark} aria-label="Pinned" />}
        </span>
        {traceHref ? (
          <a
            className={styles.traceIdButton}
            title="Open trace in Explore"
            href={traceHref}
            target="_blank"
            rel="noreferrer"
          >
            {displayValue}
            <Icon name="external-link-alt" size="sm" className={styles.traceIdIcon} />
          </a>
        ) : (
          <span className={styles.attrValue}>
            {displayValue}
            {isLong && (
              <button className={styles.showMoreBtn} onClick={() => toggleValueExpanded(valueKey)}>
                {isValueExpanded ? 'Show less' : 'Show more'}
              </button>
            )}
          </span>
        )}
        <div className={styles.attrActions}>
          <DrawerValueActions field={clickhouseField} value={value} type={type} onAddFilter={onAddFilter} />
          {!NO_EXISTS_TYPES.has(type) &&
            !EMPTY_VALUES.has(value.trim()) &&
            fieldActions({ field: clickhouseField, fieldLabel: field }, { addFilter: onAddFilter, copyText: copyToClipboard }, ['exists']).map(
              (a) => <ActionIconButton key={a.id} action={a} />
            )}
          <IconButton
            name="gf-pin"
            size="sm"
            variant={isPinned ? 'primary' : undefined}
            tooltip={isPinned ? `Unpin field ${field}` : `Pin field ${field}`}
            onClick={() => togglePin(clickhouseField)}
          />
          {onToggleColumn && (
            <IconButton
              name="plus-square"
              size="sm"
              variant={isSelected ? 'primary' : undefined}
              tooltip={isSelected ? 'Remove column' : 'Add as column'}
              onClick={() => toggleAsColumn(field, clickhouseField)}
            />
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      ref={panelRef}
      className={styles.panel}
      role="region"
      aria-label="Document detail"
      tabIndex={-1}
      onKeyDown={onPanelKeyDown}
    >
      <div className={styles.panelHeader}>
        <div className={styles.panelTitleRow}>
          <span className={styles.summaryTime}>{timestamp}</span>
          <div className={styles.summarySpacer} />
          {onViewSingleDocument && (
            <IconButton name="file-alt" size="sm" tooltip="View single document" onClick={onViewSingleDocument} />
          )}
          {onViewSurrounding && (
            <IconButton name="list-ul" size="sm" tooltip="View surrounding documents" onClick={onViewSurrounding} />
          )}
          {(onPrev || onNext) && (
            <div className={styles.navGroup}>
              <IconButton name="angle-double-left" size="sm" tooltip="First log" onClick={onFirst} disabled={!onFirst} />
              <IconButton name="angle-left" size="sm" tooltip="Previous log" onClick={onPrev} disabled={!onPrev} />
              {navLabel && <span className={styles.navLabel}>{navLabel}</span>}
              <IconButton name="angle-right" size="sm" tooltip="Next log" onClick={onNext} disabled={!onNext} />
              <IconButton name="angle-double-right" size="sm" tooltip="Last log" onClick={onLast} disabled={!onLast} />
            </div>
          )}
          {onToggleExpanded && (
            <IconButton
              name={expanded ? 'angle-double-right' : 'angle-double-left'}
              size="lg"
              tooltip={expanded ? 'Shrink' : 'Expand'}
              aria-label={expanded ? 'Shrink log detail' : 'Expand log detail'}
              onClick={onToggleExpanded}
            />
          )}
          <IconButton name="times" size="lg" tooltip="Close" aria-label="Close log detail" onClick={onClose} />
        </div>
        {apmSlot}
        <TabsBar>
          <Tab
            label="Table"
            icon="table-collapse-all"
            active={activeTab === 'table'}
            onChangeTab={() => setActiveTab('table')}
          />
          <Tab
            label="JSON"
            icon="brackets-curly"
            active={activeTab === 'json'}
            onChangeTab={() => setActiveTab('json')}
          />
        </TabsBar>
      </div>
      <div className={styles.panelBody}>
      {failure ? (
        // Never render a partial field table under a failure — a truncated/wrong field list read
        // as a real answer is worse than an empty pane with an obvious way to retry.
        <div className={styles.centerFill}>
          <Alert severity="error" title="Couldn't load this log's full data">
            {failure}
            {onRetryHydrate && (
              <div className={styles.retryRow}>
                <Button size="sm" variant="secondary" icon="sync" onClick={onRetryHydrate}>
                  Retry
                </Button>
              </div>
            )}
          </Alert>
        </div>
      ) : blocked ? (
        // Blocks both tabs until the full row AND field discovery have landed — see `blocked`'s
        // doc comment above for why detailRow alone isn't enough.
        <div className={styles.centerFill}>
          <Spinner size="lg" />
          <span className={styles.loadingLabel}>Loading all fields…</span>
        </div>
      ) : activeTab === 'json' ? (
        <div className={styles.jsonWrap}>
          <JsonTree data={jsonRow} defaultExpanded={jsonExpandedPaths} />
          {partial && <PendingFields styles={styles} />}
        </div>
      ) : (
        <div className={styles.content}>
          {/* Field/value search + selected-only toggle */}
          <div className={styles.toolbarRow}>
            <Input
              prefix={<Icon name="search" />}
              placeholder="Search field names and values"
              aria-label="Search field names and values"
              value={searchAttr}
              onChange={(e) => setSearchAttr(e.currentTarget.value)}
              className={styles.attrSearch}
            />
            <FieldTypeFilter
              counts={typeCounts}
              selected={typeFilter}
              onChange={(t) => {
                setTypeFilter(t);
                setFieldsPage(0);
              }}
            />
            <label className={styles.selectedOnlyLabel}>
              <Switch value={selectedOnly} onChange={(e) => setSelectedOnly(e.currentTarget.checked)} />
              Selected only
            </label>
            <label className={styles.selectedOnlyLabel}>
              <Switch
                value={hideNull}
                onChange={(e) => {
                  setHideNull(e.currentTarget.checked);
                  setFieldsPage(0);
                }}
              />
              Hide null fields
            </label>
          </div>

          {/* Flat Field | Value table — no OTel category grouping. */}
          {(() => {
            const matched = baseRows.filter((r) => typeFilter.size === 0 || typeFilter.has(r.type));
            // Pinned rows first (in pin order), then the rest in their usual order.
            const pinIndex = (r: { sqlExpr: string }) => pinnedFields.indexOf(r.sqlExpr);
            const visible = [
              ...matched.filter((r) => pinIndex(r) >= 0).sort((a, b) => pinIndex(a) - pinIndex(b)),
              ...matched.filter((r) => pinIndex(r) < 0),
            ];
            const numberOfPages = Math.max(1, Math.ceil(visible.length / FIELDS_PAGE_SIZE));
            const page = Math.min(fieldsPage, numberOfPages - 1);
            const pageRows = visible.slice(page * FIELDS_PAGE_SIZE, (page + 1) * FIELDS_PAGE_SIZE);
            return (
              <>
                <div className={styles.attrListHeader}>
                  <span className={styles.attrKey}>Field</span>
                  <span className={styles.attrValue}>Value</span>
                </div>
                <div className={styles.attrList}>
                  {pageRows.map((r) => renderAttrRow(r.key, r.value, r.sqlExpr, r.type))}
                  {partial && <PendingFields styles={styles} />}
                </div>
                {numberOfPages > 1 && (
                  <div className={styles.fieldsPagination}>
                    <Pagination
                      currentPage={page + 1}
                      numberOfPages={numberOfPages}
                      onNavigate={(p) => setFieldsPage(p - 1)}
                      hideWhenSinglePage
                    />
                  </div>
                )}
              </>
            );
          })()}
        </div>
      )}
      </div>
    </div>
  );
}

/** Skeleton rows + status line for the fields of the open document that are still loading. */
function PendingFields({ styles }: { styles: ReturnType<typeof getStyles> }) {
  return (
    <div data-testid="doc-fields-pending" role="status" aria-label="Loading remaining fields">
      {[0, 1, 2].map((i) => (
        <div key={i} className={styles.pendingRow} aria-hidden="true">
          <span className={styles.pendingBar} style={{ width: 90 + i * 20 }} />
          <span className={styles.pendingBar} style={{ width: 200 - i * 30 }} />
        </div>
      ))}
      <span className={styles.loadingLabel}>
        <Spinner inline size="sm" /> Loading remaining fields…
      </span>
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  // ── Inline panel chrome (replaces the old overlay Drawer) ─────────────────
  panel: css`
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    background: ${theme.colors.background.primary};
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};
    overflow: hidden;
    box-sizing: border-box;
    outline: none;
    &:focus-visible {
      box-shadow: inset 0 0 0 2px ${theme.colors.primary.border};
    }
  `,
  panelHeader: css`
    flex-shrink: 0;
    padding: ${theme.spacing(1.25)} ${theme.spacing(1.5)} 0;
    border-bottom: 1px solid ${theme.colors.border.weak};
  `,
  panelTitleRow: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
    margin-bottom: ${theme.spacing(1)};
  `,
  panelBody: css`
    flex: 1;
    min-height: 0;
    overflow-y: auto;
  `,
  // ── Blocking loading/error states (both tabs) ───────────────────────────────
  centerFill: css`
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: ${theme.spacing(1)};
    height: 100%;
    padding: ${theme.spacing(3)};
    text-align: center;
  `,
  retryRow: css`
    margin-top: ${theme.spacing(1)};
  `,
  pendingRow: css`
    display: flex;
    gap: ${theme.spacing(2)};
    padding: ${theme.spacing(0.75)} ${theme.spacing(1.5)};
  `,
  pendingBar: css`
    height: 12px;
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.action.hover};
    animation: pendingPulse 1.2s ease-in-out infinite;
    @keyframes pendingPulse {
      50% {
        opacity: 0.4;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      animation: none;
    }
  `,
  loadingLabel: css`
    font-size: ${theme.typography.body.fontSize};
    color: ${theme.colors.text.secondary};
  `,
  showMoreBtn: css`
    display: block;
    background: transparent;
    border: none;
    cursor: pointer;
    padding: 0;
    margin-top: ${theme.spacing(0.25)};
    color: ${theme.colors.primary.text};
    font-size: 13px;
    &:hover { text-decoration: underline; }
  `,
  fieldsPagination: css`
    display: flex;
    justify-content: center;
    padding: ${theme.spacing(1)} 0;
  `,
  // ── Header summary ────────────────────────────────────────────────────────
  summaryTime: css`
    font-family: ${theme.typography.fontFamilyMonospace};
    font-size: ${theme.typography.bodySmall.fontSize};
    color: ${theme.colors.text.secondary};
    font-variant-numeric: tabular-nums;
  `,
  summarySpacer: css`
    flex: 1;
  `,
  navGroup: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
  `,
  navLabel: css`
    font-size: 13px;
    color: ${theme.colors.text.secondary};
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  `,

  // ── JSON tab ──────────────────────────────────────────────────────────────
  jsonWrap: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(1)};
    padding: ${theme.spacing(1)};
    height: 100%;
  `,
  // ── Table tab ─────────────────────────────────────────────────────────────
  content: css`
    padding: ${theme.spacing(1)};
    font-size: ${theme.typography.body.fontSize};
  `,
  toolbarRow: css`
    display: flex;
    flex-wrap: wrap;
    row-gap: ${theme.spacing(0.75)};
    align-items: center;
    gap: ${theme.spacing(1.5)};
    margin-bottom: ${theme.spacing(1)};
  `,
  attrSearch: css`
    flex: 1 1 260px;
    min-width: 220px;
  `,
  attrRowPinned: css`
    background: ${theme.colors.primary.transparent};
  `,
  pinMark: css`
    margin-left: ${theme.spacing(0.5)};
    color: ${theme.colors.primary.text};
  `,
  selectedOnlyLabel: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(0.75)};
    font-size: ${theme.typography.body.fontSize};
    color: ${theme.colors.text.secondary};
    white-space: nowrap;
    cursor: pointer;
  `,
  attrListHeader: css`
    display: flex;
    gap: ${theme.spacing(1.5)};
    padding: ${theme.spacing(0.5)} ${theme.spacing(1)};
    font-size: ${theme.typography.bodySmall.fontSize};
    font-weight: ${theme.typography.fontWeightMedium};
    color: ${theme.colors.text.secondary};
    text-transform: uppercase;
    letter-spacing: 0.02em;
    & > span:first-of-type {
      width: 40%;
      min-width: 140px;
      flex-shrink: 0;
    }
  `,
  attrList: css``,
  attrRow: css`
    display: flex;
    align-items: flex-start;
    gap: ${theme.spacing(1.5)};
    padding: ${theme.spacing(1)};
    font-size: ${theme.typography.body.fontSize};
    line-height: 1.7;
    border-bottom: 1px solid ${theme.colors.border.weak};
    &:nth-of-type(even) {
      background: ${theme.colors.background.secondary};
    }
    &:hover {
      background: ${theme.colors.action.hover};
    }
    &:hover .attr-actions {
      opacity: 1;
    }
  `,
  attrKey: css`
    display: flex;
    align-items: flex-start;
    gap: ${theme.spacing(0.75)};
    color: ${theme.colors.text.primary};
    width: 40%;
    min-width: 140px;
    flex-shrink: 0;
  `,
  /** Names wrap at the dots (breakAtDots); a single over-long segment still breaks rather than
   *  overflowing. */
  attrKeyText: css`
    min-width: 0;
    word-break: normal;
    overflow-wrap: break-word;
  `,
  attrTypeIcon: css`
    flex-shrink: 0;
    margin-top: 3px;
  `,
  attrValue: css`
    font-family: ${theme.typography.fontFamilyMonospace};
    font-size: ${theme.typography.bodySmall.fontSize};
    color: ${theme.colors.text.primary};
    word-break: break-word;
    overflow-wrap: anywhere;
    flex: 1;
  `,
  traceIdButton: css`
    display: inline-flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
    font-family: ${theme.typography.fontFamilyMonospace};
    font-size: ${theme.typography.bodySmall.fontSize};
    color: ${theme.colors.text.link};
    text-decoration: underline;
    cursor: pointer;
    word-break: break-word;
    overflow-wrap: anywhere;
    flex: 1;

    &:hover {
      color: ${theme.colors.text.maxContrast};
    }
  `,
  traceIdIcon: css`
    flex-shrink: 0;
  `,
  attrActions: cx(
    'attr-actions',
    css`
      display: flex;
      gap: 2px;
      flex-shrink: 0;
      opacity: 0;
      transition: opacity 150ms ease;
      @media (prefers-reduced-motion: reduce) {
        transition: none;
      }
    `
  ),
});

/** Registry actions for one drawer row, memoized so hovering/searching doesn't rebuild them. */
const DrawerValueActions = React.memo(function DrawerValueActions({
  field,
  value,
  type,
  onAddFilter,
}: {
  field: string;
  value: string;
  type: FieldType;
  onAddFilter: (f: FilterPill) => void;
}) {
  const actions = useMemo(
    () =>
      valueActions(
        { field, value, filterable: isFilterableValue(value, type) },
        { addFilter: onAddFilter, copyText: copyToClipboard }
      ),
    [field, value, type, onAddFilter]
  );
  return (
    <>
      {actions.map((a) => (
        <ActionIconButton key={a.id} action={a} />
      ))}
    </>
  );
});
