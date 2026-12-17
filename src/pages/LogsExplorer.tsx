import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { css, cx } from '@emotion/css';
import { AppEvents, dateTime, GrafanaTheme2, PageLayoutType, rangeUtil, TimeRange } from '@grafana/data';
import { getAppEvents, locationService, PluginPage } from '@grafana/runtime';
import { buildContextUrl, buildSingleDocUrl, resolveContextAnchor } from '../data/surrounding';
import { Alert, Button, Icon, LinkButton, RadioButtonGroup, useStyles2, RefreshPicker, useSplitter } from '@grafana/ui';
import { GridDisplay, GridDisplayOptions, loadGridDisplay, saveGridDisplay } from '../components/GridDisplayOptions';
import { useSearchParams } from 'react-router-dom';
import { QueryProgress } from '../components/QueryProgress/QueryProgress';
import { QueryBar, QueryTimeControls } from '../components/QueryBar';
import { NoResults } from '../components/NoResults';
import { fetchTimeBounds } from '../sql/timeBounds';
import { FilterPills } from '../components/FilterPills';
import { LogsTable } from '../components/LogsTable';
import { LogDetailDrawer } from '../components/LogDetailDrawer';
import { useTraceExploreLink } from '../components/useTraceExploreLink';
import { CompareLogsModal } from '../components/CompareLogsModal';
import { resolveInterval, ResolvedInterval, fillEmptyBuckets } from '../components/VolumeHistogram';
import { DEFAULT_QUERY_TIMEOUT_SECONDS } from '../sql/settings';
import { LogsHistogramPanel, VolumeStatus } from '../components/LogsHistogramPanel';
import { FieldSidebar, fieldToColumn } from '../components/FieldSidebar/FieldSidebar';
import { discoveryKey, FieldsContext, useFieldDiscovery } from '../components/FieldsContext';
import { fieldsAreStale, isRefreshingRows, rowsAreStale, showBlockingPlaceholder, viewDataKey } from './_viewData';
import { PaginationBar } from '../components/PaginationBar';
import { FieldStatsTab } from '../components/FieldStatsTab/FieldStatsTab';
import { AddToDashboardModal } from '../components/AddToDashboard/AddToDashboardModal';
import { SqlInspectorBar } from '../components/SqlInspectorBar';
import { DiagnosticsDrawer } from '../components/Diagnostics/DiagnosticsDrawer';
import { noSaveReason, useSaveAccess } from '../data/saveAccess';
import { runQueryRows } from '../data/runQuery';
import { useAbortOnUnmount } from '../data/abortOnUnmount';
import { fetchNewestFirst, isNewestFirstSort, narrowTimeRange } from '../data/windowedSearch';
import { startAction } from '../diag/tracer';
import { SpanHandle } from '../diag/types';
import { buildColumnsByRowIdQuery, buildCountQuery, buildLogsQuery, buildLogDetailQueries, buildVolumeQuery, resolveVolumeBreakdown, logRowKey } from '../sql/queryBuilder';
import { mergeColumnRows, missingColumns } from '../data/columnMerge';
import { buildFieldIndex } from '../sql/fields';
import { isConvertedTimestamp } from '../sql/timeExpr';
import { sanitizeFilterPills } from '../sql/filters';
import { LoadedQuery } from '../components/QueryMenu/QueryMenu';
import { SourceConfigContext, DataViewContext } from '../components/App/App';
import { viewCapabilities } from '../sql/capabilities';
import {
  BreakdownSel,
  DEFAULT_LOGS_QUERY_STATE,
  FilterPill,
  IntervalMode,
  LogRow,
  LogsQueryState,
  SavedSearch,
  SelectedColumn,
  VolumeDataPoint,
} from '../types';
import type { FieldModel } from '../sql/fieldModel';
import { BreakdownUrl, decodeLogsState, encodeLogsState, resolveBreakdownField } from '../data/urlState';
import { withInboundIdPills } from '../data/inboundIds';
import { useApmSettings } from '../apm/settings';
import { LogApmLinks } from '../apm/components/LogApmLinks';
import { loadPinnedFilters, filtersForDiscoverSwitch, mergePinnedFilters, normalizePinnedFlags, tableKey } from '../state/sharedSearch';
import { rememberSearchContext } from '../state/lastSearch';
import { TAB_PARAM } from '../state/discoverTabs';
import { findSavedSearch, savedSearchTimeRange } from '../data/savedSearches';
import { useAutocompleteSources } from '../autocomplete/service';
import { compileColumnHighlighter, extractHighlightTerms } from '../sql/kql/highlight';
import { errMsg } from '../errMsg';
import { useAvailableHeight } from '../utils/useAvailableHeight';
import { lensContextFor, lensFieldOf, lensForField, lensForHistogram, visualizeUrl } from '../lens/handoff';
import { defaultGridColumns, DOCUMENT_COLUMN, isDefaultGridLayout, isDocumentColumn, sanitizeColumns, stripColumnWidths } from '../data/columns';
import { fullRowFromGrid, isFullRow, markFullRows } from '../data/documentRow';
// Re-exported for existing importers (tests).
type ResultsTab = 'documents' | 'fieldStats';
const RESULTS_TABS: Array<{ label: string; value: ResultsTab }> = [
  { label: 'Documents', value: 'documents' },
  { label: 'Field statistics', value: 'fieldStats' },
];

export { defaultColumns } from '../data/columns';
import { logsQueryReducer } from './_logsQueryReducer';
import { discoveryReconcileTargets } from './_discoveryReconcile';
import { DefaultTimeRangeContext, resolveDefaultTimeRange } from '../utils/defaultTimeRange';
import { docNavTargets, knownTotal, LOAD_ALL_MAX, LOAD_MORE_CHUNK, pageOfIndex } from './_docNav';

const NO_ROWS: LogRow[] = [];
const INITIAL_FETCH = 200;
const PAGE_SIZE_OPTIONS = [10, 25, 50, 100, 250, 500];
const DEFAULT_PAGE_SIZE = 50;
const SIDEBAR_SPLIT_KEY = 'clickhouse-observe.logsExplorer.sidebarSplit';
const DEFAULT_SIDEBAR_SPLIT = 0.24;

/** Narrowest the field sidebar / document panel can get (drag or a wide grid). */
const SIDEBAR_MIN_WIDTH = 240;
const DETAIL_MIN_WIDTH = 401; // 400 and the border
/** Page width up to which the document panel goes over the grid instead of pushing it. */
const DETAIL_PUSH_MIN_PAGE = 1100;

function readSidebarSplit(): number {
  const raw = Number(window.localStorage.getItem(SIDEBAR_SPLIT_KEY));
  return raw > 0.05 && raw < 0.6 ? raw : DEFAULT_SIDEBAR_SPLIT;
}




/** Numbers the document searches (tracer group ids), across tabs. */
let listGroup = 0;

export interface LogsExplorerProps {
  /** Session tab (DISC-NAV-01): kept as `_tab` in every URL this page writes. */
  tabId?: string;
  /** Session tab strip, rendered above the toolbar. */
  tabStrip?: React.ReactNode;
  /** Names the session tab (a saved search was opened or saved: Kibana shows its title). */
  onTitle?: (title: string) => void;
}

export function LogsExplorer({ tabId, tabStrip, onTitle }: LogsExplorerProps = {}) {
  const styles = useStyles2(getStyles);
  const config = useContext(SourceConfigContext);
  const defaultTime = useContext(DefaultTimeRangeContext);
  const apmSettings = useApmSettings();
  const { activeView, setActiveViewId, views } = useContext(DataViewContext);
  const caps = viewCapabilities(config);

  const [searchParams, setSearchParams] = useSearchParams();
  // Decoded exactly once, at mount — a lazy useState initializer ignores any later change to
  // `searchParams`'s identity, which matters because the serialize-to-URL effect below rewrites
  // `searchParams` on every state change; re-decoding on every one of those writes would just be
  // reading back what was just written (harmless but pointless), and reacting to a *user* editing
  // the URL bar directly isn't a goal here — this state has no canonical non-URL source of truth
  // to resync from.
  const [initialUrlState] = useState(() => decodeLogsState(searchParams));

  // The saved search this view is (`ss` in the URL). Cleared as soon as the query, filters, columns
  // or sort stop matching what it was when opened; the baseline is taken from the first state seen
  // after it was set (undefined = take it next).
  const [savedSearchId, setSavedSearchId] = useState(initialUrlState.savedSearchId);
  const savedBaselineRef = useRef<string | undefined>(undefined);
  const openSavedSearch = (s: SavedSearch) => {
    savedBaselineRef.current = undefined;
    setSavedSearchId(s.id);
    onTitle?.(s.name);
  };

  const [queryState, dispatch] = useReducer(
    logsQueryReducer,
    DEFAULT_LOGS_QUERY_STATE,
    (init) => {
      // Pinned filters (SHARED-STATE-01) follow the user into a page opened *without* filters in
      // its URL; a link that carries filters is reproduced exactly as the sender saw it.
      const urlFilters = initialUrlState.filters ?? init.filters;
      const stored = loadPinnedFilters();
      // The table of the view the page opens on — the URL's own view when it names one, which
      // App.tsx may not have activated yet at this point.
      const initialView = views.find((v) => v.id === initialUrlState.viewId) ?? config;
      const initialTable = tableKey(initialView.database, initialView.logsTable);
      const baseFilters = initialUrlState.filters
        ? normalizePinnedFlags(urlFilters, stored)
        : mergePinnedFilters(urlFilters, stored, initialTable);
      // Inbound trace->logs link (?traceId=…, see data/traceToLogsLink.ts): seed a filter pill for
      // it, appended after the URL's own `filters` so both survive. Only when this view actually
      // has a trace column mapped — config is available here because App.tsx already resolved the
      // right Data View (possibly via the trace picker modal) before LogsExplorer ever mounted.
      // `?spanId=` (APM -> Discover) adds a span id pill the same way; data/inboundIds.ts says which
      // column it filters.
      const filters = withInboundIdPills(baseFilters, initialView, initialUrlState, apmSettings);
      return {
        ...init,
        ...(initialUrlState.search !== undefined ? { search: initialUrlState.search } : {}),
        ...(initialUrlState.filters || filters !== urlFilters ? { filters } : {}),
        // URL columns are untrusted (their sqlExpr / key would reach SQL): rebuild them.
        ...(initialUrlState.columns ? { columns: sanitizeColumns(initialUrlState.columns, initialView) } : {}),
        ...(initialUrlState.sort ? { sort: initialUrlState.sort } : {}),
      };
    }
  );
  const [timeRange, setTimeRange] = useState<TimeRange>(() => initialUrlState.timeRange ?? resolveDefaultTimeRange(defaultTime));
  // R12-BRUSH history: set by a histogram brush so the next URL write pushes instead of replacing;
  // lastWrittenUrlRef tells our own URL writes apart from Back/Forward (applied below).
  const pushHistoryRef = useRef(false);
  const lastWrittenUrlRef = useRef<string | null>(null);
  const getTraceHref = useTraceExploreLink(config.datasourceUid, timeRange);

  // Discovered once here (not just via <FieldsProvider> in descendants) so executeQuery below can
  // resolve JSON-path/Map-key field references to the right SQL — see useFieldDiscovery's doc
  // comment. fieldsState is also handed to <FieldsContext.Provider> further down so FieldSidebar/
  // SearchBar/etc. get the exact same discovery run rather than a second independent one.
  const fieldsState = useFieldDiscovery(config, timeRange);
  // Phase-A-only (see FieldsContext.tsx) — this index only needs to resolve a bare name typed
  // into KQL/filter shorthand to a real config-column/discovered-column sqlExpr; a sidebar- or
  // drawer-originated filter/column already carries its resolved sqlExpr directly (FieldModel.
  // sqlExpr), never a bare name needing lookup. Keeping this stable across hydration also avoids
  // recreating hydratePage/hydrateRow/ensureRows (all keyed off it) every time a page finishes
  // hydrating.
  // The previous data view's fields are not shown under the new one: the sidebar says loading.
  const shownFields = useMemo(
    () => (fieldsAreStale(fieldsState.fieldsFor, config) ? { ...fieldsState, fields: [], loading: true, complete: false } : fieldsState),
    [fieldsState, config]
  );
  const fieldIndex = useMemo(
    () => buildFieldIndex(fieldsState.fields, fieldsState.textIndexes),
    [fieldsState.fields, fieldsState.textIndexes]
  );
  // Mount-query queries (fetchLogs/fetchVolume) read the field index through this ref instead of
  // closing over `fieldIndex` directly — see the comment on their useCallback deps below for why:
  // depending on `fieldIndex` there made both queries re-fire the moment async field discovery
  // completed (identity change → callback recreated → the effects that call them re-run), doubling
  // every cold-mount query and chaining the second run behind however long discovery took (~15s on
  // a large dataset). Kept in sync every render so callers always read the latest value.
  const fieldIndexRef = useRef(fieldIndex);
  useEffect(() => {
    fieldIndexRef.current = fieldIndex;
  }, [fieldIndex]);

  // Grafana's PageLayoutType.Custom chrome doesn't clamp to the viewport (see useAvailableHeight's
  // doc comment) — height:100% resolves against nothing, so without this the whole page scrolls
  // instead of just the log table.
  const containerRef = useRef<HTMLDivElement>(null);
  const availableHeight = useAvailableHeight(containerRef);

  const [rawRows, setRows] = useState<LogRow[]>([]);
  // The data view `rawRows` were read for: another view's rows are never shown (wrong columns).
  const [rowsKey, setRowsKey] = useState(() => viewDataKey(config));
  const rowsStale = rowsAreStale(rowsKey, config);
  const rows = useMemo(() => (rowsStale ? NO_ROWS : rawRows), [rowsStale, rawRows]);
  const [volumeData, setVolumeData] = useState<VolumeDataPoint[]>([]);
  const [loading, setLoading] = useState(false);
  // Separate from `loading` (which tracks the logs/grid query only) so a column add/remove —
  // which never touches the volume query, see fetchVolume's narrower deps below — doesn't make
  // the histogram appear to reload, and so the histogram can show its own stale-data overlay
  // instead of silently keeping old bars during an actual volume refetch.
  const [volLoading, setVolLoading] = useState(false);
  // How the last histogram run ended: an empty answer hides the chart, a failure does not.
  const [volStatus, setVolStatus] = useState<VolumeStatus>('pending');
  // Matching documents of a data view without a time field (no histogram to count from).
  const [noTimeCount, setNoTimeCount] = useState<{ sql: string; count: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The histogram's own failure, cleared by its next run (a list re-run alone must not decide it).
  const [volError, setVolError] = useState<string | null>(null);
  // The list query itself failed: the grid shows the error instead of the previous (now stale)
  // rows. A histogram-only failure leaves the valid rows alone.
  const [logsError, setLogsError] = useState<string | null>(null);
  // The typed KQL was refused by the parser on commit (nothing ran): the rows on screen belong to
  // the previous query, so the grid shows the syntax error instead until a valid query is run.
  const [invalidQuery, setInvalidQuery] = useState<string | null>(null);
  const [selectedRow, setSelectedRow] = useState<LogRow | null>(null);
  // Mirrors selectedRow for fetchLogs's hydratedRows-pruning below — read from a callback whose
  // deps deliberately don't include selectedRow (see fetchLogs), same pattern as hydratedRowsRef.
  const selectedRowRef = useRef(selectedRow);
  useEffect(() => {
    selectedRowRef.current = selectedRow;
  }, [selectedRow]);
  // "Expand" on the log detail pane — visually overrides the splitter's flex-basis
  // without touching its underlying drag state, so collapsing back returns to whatever width the
  // user last dragged it to. Reset whenever the drawer closes so the next log opens at normal size.
  const [detailExpanded, setDetailExpanded] = useState(false);

  // Detail-drawer hydration: the grid query is narrowed (no SELECT *, see executeQuery below),
  // so the drawer's full row (Map attribute columns, "All fields", JSON) is fetched lazily per
  // page, keyed by logRowKey() rather than row offset/index — see buildLogsQuery's
  // BuildLogsQueryOpts doc comment for why offset-based matching isn't safe here.
  // State (not a ref) because detailRow below reads it during render — a ref's `.current` can
  // only be read in effects/handlers, not render.
  const [hydratedRows, setHydratedRows] = useState<Map<string, LogRow>>(new Map());
  // Mirrors hydratedRows for hydrateRow's "already fetched" check below — read from a callback,
  // not render, so it can't be a useCallback dep (that would recreate hydrateRow, and therefore
  // retrigger the effect that calls it, on every unrelated hydration commit).
  const hydratedRowsRef = useRef(hydratedRows);
  useEffect(() => {
    hydratedRowsRef.current = hydratedRows;
  }, [hydratedRows]);

  // Pages whose full rows are already cached (success only — a failed fetch is retryable).
  const hydratedPagesRef = useRef<Set<number>>(new Set());
  // Pages with a hydrate fetch in flight, so re-opening the drawer on the same page while the
  // first fetch is still running doesn't fire a second identical query.
  const hydratingPagesRef = useRef<Set<number>>(new Set());
  // Row keys with a single-row hydrate fetch in flight — same guard as hydratingPagesRef, for
  // hydrateRow below.
  const hydratingRowKeysRef = useRef<Set<string>>(new Set());
  const [detailLoading, setDetailLoading] = useState(false);
  // Set when hydrateRow's point lookup AND its hydratePage fallback both fail to produce the
  // selected row — surfaced by the drawer as a blocking error + Retry, never silently degraded
  // to the narrow grid columns (see LogDetailDrawer's fieldsError/detailError props).
  const [detailError, setDetailError] = useState<string | null>(null);

  // Histogram controls.
  // Breakdown: `breakdownChoice` is null until the user explicitly picks something — the
  // *effective* value (`breakdown`, derived below) is the URL's field breakdown once it resolves,
  // else "No breakdown" (Kibana's default; it used to default to severity). Derived rather than
  // set once at mount, so a URL field breakdown applies as soon as field discovery has it.
  const [intervalMode, setIntervalMode] = useState<IntervalMode>(() => initialUrlState.interval ?? 'auto');
  // Paused by default, as in Kibana (it used to default to 30s, re-querying an absolute past
  // window every 30 seconds). A chosen interval is kept in the URL (`refresh`).
  const [refreshInterval, setRefreshInterval] = useState<string>(
    () => initialUrlState.refresh ?? RefreshPicker.offOption.value ?? ''
  );
  const [breakdownChoice, setBreakdown] = useState<BreakdownSel | null>(() =>
    initialUrlState.breakdown && initialUrlState.breakdown.kind !== 'field' ? { kind: initialUrlState.breakdown.kind } : null
  );
  // A field breakdown from the URL is stored by FieldModel id and can only be resolved once field
  // discovery finishes; until then it is kept here so the URL write below doesn't drop it.
  const [pendingBreakdownFieldId, setPendingBreakdownFieldId] = useState<string | undefined>(() =>
    initialUrlState.breakdown?.kind === 'field' ? initialUrlState.breakdown.fieldId : undefined
  );
  // Derived, not an effect: the URL field resolves as soon as discovery has it. A field that no
  // longer exists resolves to nothing, so the view's default breakdown applies.
  // Only resolve against the URL's own view: until a `?ds=` switch lands, fieldsState holds the
  // default view's fields, whose same-named field may map to a different table/expression.
  const urlViewActive = !initialUrlState.viewId || activeView?.id === initialUrlState.viewId;
  // Lenient for hand-written links: `bd=field:ServiceName` (no `col:` prefix) resolves to the
  // column field `col:ServiceName` and the URL is rewritten with the canonical id.
  const pendingBreakdownField = useMemo(
    () =>
      pendingBreakdownFieldId && urlViewActive ? resolveBreakdownField(pendingBreakdownFieldId, fieldsState.fields) : undefined,
    [pendingBreakdownFieldId, urlViewActive, fieldsState.fields]
  );
  // A URL breakdown field that discovery (finished, for this view's table) doesn't know is
  // dropped, so the URL stops claiming a breakdown the chart doesn't show.
  const discoverySettled =
    urlViewActive && !fieldsState.loading && fieldsState.complete !== false && fieldsState.fields.length > 0 && fieldsState.fieldsFor === discoveryKey(config);
  // Round 2 #17: a breakdown the link asked for but that can't be applied is said, not dropped
  // silently: an unknown field once discovery settles, or a `bd` value that doesn't parse.
  const [breakdownNotice, setBreakdownNotice] = useState<string | undefined>(() => {
    const raw = searchParams.get('bd');
    return raw && !initialUrlState.breakdown
      ? `The link's breakdown "${raw.slice(0, 80)}" wasn't understood, so the chart has no breakdown.`
      : undefined;
  });
  if (pendingBreakdownFieldId && discoverySettled && !pendingBreakdownField) {
    setPendingBreakdownFieldId(undefined);
    setBreakdownNotice(
      `The link's breakdown field "${pendingBreakdownFieldId.replace(/^col:/, '').slice(0, 80)}" isn't in this data view, so the chart has no breakdown.`
    );
  }
  // Memoized: when breakdownChoice is null this falls back to a freshly-built object literal —
  // without useMemo that's a new reference every render, which churns executeQuery's identity
  // (it depends on breakdown) and retriggers the effect that calls it, in an infinite fetch loop.
  const breakdown: BreakdownSel = useMemo(
    () =>
      breakdownChoice ??
      (pendingBreakdownField
        ? { kind: 'field', field: pendingBreakdownField }
        : { kind: 'none' }),
    [breakdownChoice, pendingBreakdownField]
  );

  // Reset query state when the active data view changes so stale field refs don't carry over.
  const prevViewId = useRef<string | undefined>(undefined);
  // Guards the one-shot post-discovery reconcile fetch (declared with fetchLogs/fetchVolume
  // below) — reset on view change too, since a new view means a new table and a fresh discovery
  // cycle to reconcile against.
  const didReconcileForDiscoveryRef = useRef(false);

  // One-shot: a shared URL (`?ds=...`) selects a data view other than whatever App.tsx picked as
  // the default. Applying it here — instead of expecting the link recipient to pick it manually —
  // is what makes items like column/filter restoration below actually line up with the right
  // table. Pre-seeds `prevViewId` to the URL's target *before* calling setActiveViewId, so the
  // reset effect right below (which fires when activeView.id changes) sees a no-op transition
  // instead of treating this URL-driven switch as a user action and wiping the query state that
  // was just hydrated from that same URL (see initialUrlState above).
  // The reset effect runs in the same commit as this one, while activeView is still App's
  // default: `pendingUrlViewRef` makes it wait until the URL's view is actually active, otherwise
  // it sees default → URL view as a user switch and wipes the query/filters the link carried.
  const appliedUrlViewRef = useRef(false);
  // A link naming a data view this browser doesn't have (personal data views live in the browser's
  // own storage, not on the server): tell the user instead of silently opening another view.
  const [missingLinkView, setMissingLinkView] = useState<string | undefined>(() =>
    initialUrlState.viewId && !views.some((v) => v.id === initialUrlState.viewId) ? initialUrlState.viewId : undefined
  );
  const pendingUrlViewRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (appliedUrlViewRef.current) {
      return;
    }
    appliedUrlViewRef.current = true;
    if (initialUrlState.viewId && initialUrlState.viewId !== activeView?.id) {
      prevViewId.current = initialUrlState.viewId;
      if (views.some((v) => v.id === initialUrlState.viewId)) {
        pendingUrlViewRef.current = initialUrlState.viewId;
        // Only a view that exists: a missing one must not replace the viewer's remembered view.
      setActiveViewId(initialUrlState.viewId);
    }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const viewId = activeView?.id;
    if (pendingUrlViewRef.current !== undefined) {
      if (viewId !== pendingUrlViewRef.current) {
        return;
      }
      pendingUrlViewRef.current = undefined;
    }
    if (prevViewId.current !== undefined && prevViewId.current !== viewId) {
      // Filters stay (struck through, not applied) until the user removes them; pinned ones follow
      // the table they were pinned on.
      const next = views.find((v) => v.id === viewId);
      const table = next ? tableKey(next.database, next.logsTable) : '';
      dispatch({
        type: 'LOAD_SAVED',
        state: { ...DEFAULT_LOGS_QUERY_STATE, filters: filtersForDiscoverSwitch(queryState.filters, loadPinnedFilters(), prevViewId.current, viewId ?? '', table) },
      });
      setBreakdown(null);
      setPendingBreakdownFieldId(undefined);
      setBreakdownNotice(undefined);
      // Errors and results of the previous view say nothing about this one.
      setError(null);
      setVolError(null);
      setLogsError(null);
      setInvalidQuery(null);
      setRows([]);
      setVolumeData([]);
      setVolStatus('pending');
      if (prevViewId.current !== missingLinkView) {
        setMissingLinkView(undefined);
      }
      setSelectedRow(null);
      didReconcileForDiscoveryRef.current = false;
    }
    prevViewId.current = viewId;
    // Runs on a view change only; `filters` is read as it is at the switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeView?.id, views]);

  useEffect(() => {
    if (!savedSearchId) {
      savedBaselineRef.current = undefined;
      return;
    }
    const snap = JSON.stringify([
      queryState.search,
      queryState.filters.map((f) => ({ ...f, id: undefined })),
      queryState.columns.map((c) => c.id),
      queryState.sort ?? null,
    ]);
    if (savedBaselineRef.current === undefined) {
      savedBaselineRef.current = snap;
    } else if (savedBaselineRef.current !== snap) {
      savedBaselineRef.current = undefined;
      setSavedSearchId(undefined);
    }
  }, [queryState.search, queryState.filters, queryState.columns, queryState.sort, savedSearchId]);

  // Sidebar collapse + resizable width, persisted across sessions
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const { containerProps: bodySplitterProps, primaryProps: sidebarPaneProps, secondaryProps: resultsPaneProps, splitterProps } =
    useSplitter({
      direction: 'row',
      initialSize: readSidebarSplit(),
      dragPosition: 'middle',
      onSizeChanged: (flexSize) => window.localStorage.setItem(SIDEBAR_SPLIT_KEY, String(flexSize)),
    });
  const [showSqlInspect, setShowSqlInspect] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  // Grid display options (DISC-TABLE-01), remembered per viewer.
  const [gridDisplay, setGridDisplayState] = useState<GridDisplay>(loadGridDisplay);
  // DISC-FIELDSTATS-01: results tabs (Documents | Field statistics).
  const [resultsTab, setResultsTab] = useState<ResultsTab>(initialUrlState.resultsTab ?? 'documents');
  const setGridDisplay = useCallback((d: GridDisplay) => {
    setGridDisplayState(d);
    saveGridDisplay(d);
  }, []);
  const [histogramCollapsed, setHistogramCollapsed] = useState(false);
  // Multi-select for the "Compare" action — indices into `pageRows`. Cleared whenever the page
  // of rows changes (new query, sort, or pagination) since indices from a prior page are
  // meaningless against a new one.
  const [compareSelection, setCompareSelection] = useState<Set<number>>(new Set());
  const [compareOpen, setCompareOpen] = useState(false);
  const onToggleCompare = (i: number) => {
    setCompareSelection((prev) => {
      const next = new Set(prev);
      if (next.has(i)) {
        next.delete(i);
      } else {
        next.add(i);
      }
      return next;
    });
  };
  // Uncommitted raw-SQL textarea contents — kept local so typing never re-runs the query.
  // Only `runRawSql` (Run button / Ctrl+Enter) commits it to queryState.rawSql.
  const [rawSqlDraft, setRawSqlDraft] = useState('');
  const [addToDashboardOpen, setAddToDashboardOpen] = useState(false);
  // Disabled (with the reason on hover) only once Grafana says the user can save nowhere.
  const addToDashboardBlocked = noSaveReason(useSaveAccess().access);

  // Pagination
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [currentPage, setCurrentPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [fetchingMore, setFetchingMore] = useState(false);

  const runRef = useRef(0);
  // Separate cancellation token for the volume query, which now runs on its own effect/deps
  // (see fetchVolume) independent of the logs query's runRef.
  const volRunRef = useRef(0);
  // AbortControllers paired 1:1 with each runRef/volRunRef generation. Aborting the previous
  // controller when a new run starts does NOT stop ClickHouse from executing the abandoned query
  // (see RunQueryOptions.signal's doc comment in data/runQuery.ts) — it only stops this tab from
  // waiting on and decoding a response nobody will use. hydratePage/hydrateRow/ensureRows piggyback
  // on the logs run's controller since they share runRef's generation.
  const runAbortRef = useRef<AbortController | null>(null);
  const volAbortRef = useRef<AbortController | null>(null);
  // The diagnostics action fetchLogs/fetchVolume should attach their query spans under, if any.
  // Set synchronously immediately before a paired fetchLogs()+fetchVolume() call (see executeQuery
  // below) and cleared synchronously right after — safe because both functions read it at the very
  // top of their body, before their own first `await`, so there's no async gap for another action
  // to interleave and steal the wrong attribution. The independently-debounced single-fetch effects
  // further down deliberately leave this unset: fetchLogs and fetchVolume re-fire on different
  // triggers there (see their effects' own comments), so they're genuinely separate top-level
  // activity entries, not one action's children — runQuery.ts's orphan-root fallback already names
  // each correctly by its `op` when no trace is passed.
  const actionRef = useRef<SpanHandle | null>(null);
  // A 'render' child span, opened right before setRows(logRows) and closed by the useLayoutEffect
  // below once the resulting DOM commit has actually painted — see that effect for why two RAF-ish
  // steps are needed instead of just one. Answers this whole feature's founding question for the
  // render-side case: "was it ClickHouse, or was it us?" (see the diagnostics plan's Context
  // section) — without it, render time was invisible even though every query's time was not.
  const pendingRenderSpanRef = useRef<SpanHandle | null>(null);
  // Always tracks the latest executeQuery closure so deferred calls get fresh state.
  const latestExecuteQuery = useRef<(actionName?: string) => void>(() => {});
  // Groups the two independently-debounced fetchLogs/fetchVolume effects below (the ones the
  // comment above actionRef says are "genuinely separate top-level activity entries") back under
  // one shared action when they're actually responding to the same user change — a time-range
  // drag, a filter add, a search submit. Ungrouped, one search bar keystroke could produce two
  // unrelated-looking rail entries ('logs' and 'volume') instead of one named action containing
  // both, which is exactly the "reads as soup" rail problem this fixes. Sidebar discovery
  // (columns at mount; mapKeys/jsonPaths on-demand per Map/JSON column click) genuinely has no
  // shared gesture with a logs/volume fetch and stays ungrouped orphan roots, per the original
  // design.
  const groupActionRef = useRef<{ action: SpanHandle; promises: Array<Promise<unknown>> } | null>(null);
  const groupSettleTimerRef = useRef<number | null>(null);

  // A small grace window after a fetch joins the shared group action, giving the OTHER debounced
  // effect (logs vs. volume) a chance to also join before the group is finalized — both effects use
  // the same MUTATION_DEBOUNCE_MS below and fire from the same originating state change, so in
  // practice they land within a tick of each other. Restarted on every join, so if both fetches
  // join back-to-back the group only finalizes once, after the last one settles.
  const GROUP_SETTLE_GRACE_MS = 50;

  // Effective columns: use state if set, else derive defaults from config
  const effectiveColumns = useMemo<SelectedColumn[]>(() => {
    return queryState.columns.length > 0 ? queryState.columns : defaultGridColumns(config);
  }, [queryState.columns, config]);
  // Column widths are display-only: queries read a width-free copy whose identity changes only
  // when the query-relevant columns do, so resizing a column never re-runs a query.
  const queryColumnsKey = JSON.stringify(stripColumnWidths(effectiveColumns));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const queryColumns = useMemo(() => stripColumnWidths(effectiveColumns), [queryColumnsKey]);
  const fetchState = useMemo<LogsQueryState>(
    () => ({ ...queryState, columns: queryColumns }),
    // Every field of LogsQueryState except `columns` (replaced by queryColumns).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queryState.search, queryState.filters, queryState.rawSql, queryState.useRawSql, queryState.limit, queryState.sort, queryColumns]
  );

  // What describeGroupChange's diff last compared against — updated only when a NEW group action
  // is created (see joinGroupAction above), not on every render, so the diff reflects "what
  // changed since the last named action" rather than "what changed since the last render". Starts
  // null (rather than seeding from current state) deliberately: reading effectiveColumns/queryState
  // directly in a useRef initializer defeated the React Compiler's ability to preserve
  // effectiveColumns' own memoization. describeGroupChange treats a null previous snapshot as "the
  // first group ever" and names it 'Load' rather than diffing against a guess.
  const lastGroupSnapshotRef = useRef<{
    search: string;
    filtersKey: string;
    columnsKey: string;
    sortKey: string;
    timeRangeKey: string;
  } | null>(null);

  /** Names a newly-created group action from whichever tracked field actually changed since the
   *  last one was named — checked in roughly causal-salience order (a time-range drag is a bigger
   *  "why did this run" story than a column reorder). Falls back to 'Load' for the mount-time case,
   *  where there's nothing to diff against yet. */
  function describeGroupChange(): string {
    const prev = lastGroupSnapshotRef.current;
    const curr = {
      search: queryState.search,
      filtersKey: JSON.stringify(queryState.filters),
      columnsKey: JSON.stringify(effectiveColumns),
      sortKey: JSON.stringify(queryState.sort),
      timeRangeKey: `${timeRange.from.valueOf()}-${timeRange.to.valueOf()}`,
    };
    lastGroupSnapshotRef.current = curr;
    if (!prev) {
      return 'Load';
    }
    if (curr.timeRangeKey !== prev.timeRangeKey) {
      return 'Time range';
    }
    if (curr.filtersKey !== prev.filtersKey) {
      return 'Filters';
    }
    if (curr.search !== prev.search) {
      return 'Search';
    }
    if (curr.sortKey !== prev.sortKey) {
      return 'Sort';
    }
    if (curr.columnsKey !== prev.columnsKey) {
      return 'Columns';
    }
    return 'Load';
  }

  /** Returns the current group action, creating one (named from whatever changed) if none is
   *  already pending. Callers must set `actionRef.current` to the returned handle immediately
   *  before invoking fetchLogs()/fetchVolume() and clear it right after — same synchronous-window
   *  requirement as executeQuery's own use of actionRef (see its declaration above). */
  function joinGroupAction(): SpanHandle {
    if (groupActionRef.current) {
      return groupActionRef.current.action;
    }
    const action = startAction(describeGroupChange());
    groupActionRef.current = { action, promises: [] };
    return action;
  }

  /** Registers `promise` (the fetchLogs()/fetchVolume() call just made under the current group
   *  action) and (re)schedules the group's finalization after GROUP_SETTLE_GRACE_MS — see that
   *  constant's doc comment for why a grace window, not an immediate close, is what lets both
   *  fetches land under one action instead of racing to close it after just the first. */
  function trackGroupPromise(promise: Promise<unknown>): void {
    const group = groupActionRef.current;
    if (!group) {
      return;
    }
    group.promises.push(promise);
    if (groupSettleTimerRef.current != null) {
      window.clearTimeout(groupSettleTimerRef.current);
    }
    groupSettleTimerRef.current = window.setTimeout(() => {
      groupSettleTimerRef.current = null;
      if (groupActionRef.current !== group) {
        return;
      }
      groupActionRef.current = null;
      Promise.allSettled(group.promises).then(() => {
        const hasError = group.action.span.children.some((child) => child.status === 'error');
        group.action.end(hasError ? 'error' : 'ok');
      });
    }, GROUP_SETTLE_GRACE_MS);
  }

  // Keeps the URL in sync with the current shareable state, so the address bar is always a valid
  // "copy this link" snapshot (users copy it straight from the browser's address bar) — same field
  // set as Saved Searches (search/filters/columns/sort/timeRange), plus the active view. `replace:
  // true` so typing in the search box or dragging the time picker doesn't spam browser history
  // with one entry per keystroke.
  // On mount, this can fire once before the "apply URL view" effect above's setActiveViewId has
  // committed, briefly writing the pre-switch view/state — harmless (replace: true, and this
  // effect's own activeView?.id dependency makes it re-fire and correct itself once that lands).
  useEffect(() => {
    const next = encodeLogsState({
      search: queryState.search,
      filters: queryState.filters,
      // Only encode columns when the user actually customized them (queryState.columns is
      // non-empty) — effectiveColumns itself is NEVER empty (it falls back to defaultColumns()
      // below), so passing it through unconditionally would bake the view's full default column
      // set into every link even when nothing was touched. That was the bulk of a shared link's
      // length in practice: every default-layout link carried 4+ full column objects for no
      // reason. queryState.columns.length === 0 already means "use view defaults" everywhere else
      // in this file — encodeLogsState's own `columns.length > 0` guard (urlState.ts) then omits
      // the param entirely, and decodeLogsState leaves it unset on the receiving end, which
      // correctly falls back to that view's own defaultColumns() too.
      // The default layout (view columns + Document) is also omitted, so default links stay short;
      // a list without Document is not the default and is written out (the removal persists).
      columns: queryState.columns.length > 0 && !isDefaultGridLayout(effectiveColumns, config) ? effectiveColumns : [],
      sort: queryState.sort,
      timeRange,
      viewId: activeView?.id,
      interval: intervalMode,
      // An unresolved URL field breakdown stays in the URL until the user picks another breakdown
      // or switches view, so a link copied mid-load still carries it.
      breakdown: breakdownToUrl(breakdownChoice, pendingBreakdownField?.id ?? pendingBreakdownFieldId),
      refresh: refreshInterval,
      savedSearchId,
      resultsTab,
    });
    if (tabId) {
      next.set(TAB_PARAM, tabId);
    }
    // Skip no-op navigations (discovery phases re-run this effect with an unchanged URL).
    const push = pushHistoryRef.current;
    pushHistoryRef.current = false;
    lastWrittenUrlRef.current = next.toString();
    if (next.toString() !== new URLSearchParams(window.location.search).toString()) {
      setSearchParams(next, { replace: !push });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryState.search, queryState.filters, queryState.sort, queryState.columns, effectiveColumns, timeRange, activeView?.id, intervalMode, breakdownChoice, pendingBreakdownFieldId, pendingBreakdownField?.id, refreshInterval, savedSearchId, resultsTab]);

  // R12-BRUSH: Back/Forward to an entry a brush pushed changes only the URL; apply its time range
  // (the rest of the state is read once at mount). Our own writes are recognised and skipped.
  useEffect(() => {
    const last = lastWrittenUrlRef.current;
    if (last === null || searchParams.toString() === last) {
      return;
    }
    const prev = new URLSearchParams(last);
    if (searchParams.get('from') === prev.get('from') && searchParams.get('to') === prev.get('to')) {
      return;
    }
    const decoded = decodeLogsState(searchParams).timeRange;
    if (decoded) {
      // Syncing from an external system (browser history), once per Back/Forward.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setTimeRange(decoded);
    }
  }, [searchParams]);


  const resolvedInterval = useMemo<ResolvedInterval>(
    () => resolveInterval(intervalMode, timeRange),
    [intervalMode, timeRange]
  );

  const totalEvents = useMemo(
    () => volumeData.reduce((sum, d) => sum + Object.values(d.levels).reduce((a, b) => a + b, 0), 0),
    [volumeData]
  );

  // Runs a document-list query. For the default newest-first time sort it goes through the
  // windowed search; everything else (non-time sort, raw SQL, no time field) is the single query.
  // The last window width that filled a page seeds the next call (load-more starts there).
  const windowHintRef = useRef<number | undefined>(undefined);
  // SQL of the list / histogram query as last issued (PERF-URLQ: the post-discovery reconcile
  // below re-runs only a query whose SQL would now differ).
  const lastLogsSqlRef = useRef<string | null>(null);
  const lastVolSqlRef = useRef<string | null>(null);
  const runListQuery = useCallback(
    async (
      sql: string,
      limit: number,
      state: LogsQueryState,
      opts: { refId?: string; signal?: AbortSignal; op: 'logs' | 'loadMore'; trace?: SpanHandle }
    ) => {
      const base = { datasourceUid: config.datasourceUid, sql, ...opts, group: `list-${++listGroup}` };
      if (!isNewestFirstSort(config, state)) {
        return runQueryRows({ ...base, timeRange });
      }
      const res = await fetchNewestFirst({
        fromMs: timeRange.from.valueOf(),
        toMs: timeRange.to.valueOf(),
        limit,
        signal: opts.signal,
        plan: opts.op === 'loadMore' && windowHintRef.current ? { firstMs: windowHintRef.current } : undefined,
        run: (r) => runQueryRows({ ...base, timeRange: narrowTimeRange(timeRange, r.fromMs) }),
      });
      windowHintRef.current = res.windowMs;
      return res.rows;
    },
    [config, timeRange]
  );

  // R12-FLICK: what the loaded rows were fetched with, so adding a column can fetch just that
  // column by row id instead of re-running the search (see tryAddColumns).
  const loadedRef = useRef<{
    config: typeof config; run: unknown; search: string; filters: unknown; rawSql: string; useRawSql: boolean;
    limit: number; sort: unknown; colIds: Set<string>;
  } | null>(null);
  const rowsRef = useRef<LogRow[]>([]);
  useEffect(() => {
    rowsRef.current = rawRows;
  }, [rawRows]);

  // Column add/remove/reorder with everything else unchanged: the rows on screen are the answer, so
  // fetch only the missing columns for them by row id (`_part` + `_part_offset`) and merge. Returns
  // null when that is not possible (raw SQL, no row ids, Document column, too many rows, anything
  // else changed): the caller runs the whole list query as before. A failed or mismatching lookup
  // (a merge moved a part) also falls back to the whole query.
  const tryAddColumns = useCallback((): Promise<void> | null => {
    const last = loadedRef.current;
    const cur = fetchState;
    if (
      !last || cur.useRawSql || last.config !== config || last.run !== runListQuery || last.search !== cur.search ||
      last.filters !== cur.filters || last.rawSql !== cur.rawSql || last.useRawSql !== cur.useRawSql ||
      last.limit !== cur.limit || last.sort !== cur.sort || !config.datasourceUid || rowsKey !== viewDataKey(config)
    ) {
      return null;
    }
    const missing = missingColumns(cur.columns, last.colIds);
    if (!missing) {
      return null;
    }
    const rowsNow = rowsRef.current;
    if (missing.length === 0) {
      // Only removed / reordered / resized: nothing to fetch.
      runAbortRef.current?.abort();
      ++runRef.current;
      setLoading(false);
      return Promise.resolve();
    }
    const sql = buildColumnsByRowIdQuery(config, missing, rowsNow);
    if (!sql) {
      return null;
    }
    const runId = ++runRef.current;
    runAbortRef.current?.abort();
    const abortController = new AbortController();
    runAbortRef.current = abortController;
    setLoading(true);
    return (async () => {
      let merged: LogRow[] | null = null;
      try {
        const fetched = await runQueryRows({
          datasourceUid: config.datasourceUid, sql, refId: 'cols', op: 'logs', signal: abortController.signal, timeRange,
        });
        merged = mergeColumnRows(config, rowsNow, fetched, missing);
      } catch {
        merged = null;
      }
      if (runRef.current !== runId) {
        return;
      }
      if (!merged) {
        await fetchLogs();
        return;
      }
      const out = merged;
      // The merge copies rows; copies of full rows are full rows.
      markFullRows(out.filter((_, i) => isFullRow(rowsNow[i])));
      setRows(out);
      last.colIds = new Set([...last.colIds, ...missing.map((c) => c.id)]);
      setSelectedRow((prev) => {
        if (!prev) {
          return prev;
        }
        const key = logRowKey(prev, config);
        return out.find((r) => logRowKey(r, config) === key) ?? null;
      });
      setLoading(false);
    })();
    // fetchLogs is declared below; the closure only calls it later, never during render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, fetchState, runListQuery, rowsKey, timeRange]);

  // Logs/grid query only. Deps intentionally include effectiveColumns (a column add/remove does
  // need to re-run this — the grid projection's SELECT list is exactly the displayed columns) but
  // NOT the volume-only inputs (intervalMode/breakdown) — see fetchVolume below for why those are
  // split out instead of living in one combined fetch.
  const fetchLogs = useCallback(async () => {
    if (!config.datasourceUid) {
      setError('No ClickHouse datasource configured. Go to Configuration to set it up.');
      setRowsKey(viewDataKey(config));
      return;
    }
    const runId = ++runRef.current;
    runAbortRef.current?.abort();
    const abortController = new AbortController();
    runAbortRef.current = abortController;
    // Snapshot now (still synchronous, before this function's first await) rather than reading
    // actionRef.current again down at the runQueryRows call — see actionRef's declaration for why
    // that matters.
    const action = actionRef.current ?? undefined;
    setLoading(true);
    setError(null);
    setLogsError(null);
    // A new list query invalidates any previously hydrated detail rows/pages — they were
    // fetched under the old filters/time range/sort and would otherwise mismatch the new rows.
    // Exception: the currently-open drawer's row. With the drawer now blocking on hydration
    // (see LogDetailDrawer), clearing it unconditionally meant every auto-refresh (every 30s by
    // default) flashed the drawer back to a full-body loading spinner even though the same row
    // (by content key) is almost always still hydrated and still present in the new results —
    // setSelectedRow below re-points at it by the same key. Keep just that one entry; everything
    // else is dropped as before.
    setHydratedRows((prev) => {
      const key = selectedRowRef.current ? logRowKey(selectedRowRef.current, config) : null;
      const surviving = key ? prev.get(key) : undefined;
      return surviving ? new Map([[key as string, surviving]]) : new Map();
    });
    hydratedPagesRef.current = new Set();
    hydratingPagesRef.current = new Set();

    try {
      const stateWithCols: LogsQueryState = fetchState;
      // Fall back to the builder-generated query if rawSql is empty (e.g. raw mode was just
      // enabled and nothing has been explicitly run yet) — never send a blank query. Builder-mode
      // requests project only the grid's columns (no SELECT *) — the drawer lazily hydrates the
      // full row per page instead (see hydratePage below). Raw-SQL mode is untouched: whatever
      // the user wrote runs as-is, and the drawer reads straight off those rows, same as before.
      const sql = fetchState.useRawSql
        ? fetchState.rawSql || buildLogsQuery(config, stateWithCols, { limit: INITIAL_FETCH, offset: 0 }, undefined, fieldIndexRef.current)
        : buildLogsQuery(config, stateWithCols, { limit: INITIAL_FETCH, offset: 0 }, { projection: 'grid', rowIds: true }, fieldIndexRef.current);

      // Newest-first sort on a builder query: search the most recent window first and widen only
      // until the page is full (same rows as the single query; see data/windowedSearch.ts).
      lastLogsSqlRef.current = sql;
      const logRows = await runListQuery(sql, INITIAL_FETCH, fetchState, {
        refId: 'logs',
        signal: abortController.signal,
        op: 'logs',
        trace: action,
      });

      if (runRef.current !== runId) {
        return;
      }

      // Opened here (immediately before the commit it's measuring) rather than nearer the top of
      // fetchLogs, since the query time above is already covered by its own span — this one starts
      // exactly where "we have the data, now we have to paint it" begins.
      pendingRenderSpanRef.current = action?.child('render', 'render') ?? null;
      if (!fetchState.useRawSql && fetchState.columns.some(isDocumentColumn)) {
        markFullRows(logRows);
      }
      setRows(logRows);
      loadedRef.current = {
        config, run: runListQuery, search: fetchState.search, filters: fetchState.filters, rawSql: fetchState.rawSql,
        useRawSql: fetchState.useRawSql, limit: fetchState.limit, sort: fetchState.sort,
        colIds: new Set(fetchState.columns.map((c) => c.id)),
      };
      setRowsKey(viewDataKey(config));
      setCurrentPage(0);
      setHasMore(!fetchState.useRawSql && logRows.length === INITIAL_FETCH);
      // Any query re-run (auto-refresh, filter/search/time-range change) replaces `rows` with
      // fresh row objects — the open detail panel's `selectedRow` would otherwise keep pointing
      // at a now-detached old object, invisible in the new array, collapsing the panel down to
      // just the narrow grid columns it was opened with (hydratedRows was just cleared above too).
      // Re-point it at the matching row in the new results by content key, or close the panel if
      // that row is gone (e.g. it no longer matches the filters).
      setSelectedRow((prev) => {
        if (!prev) {
          return prev;
        }
        const key = logRowKey(prev, config);
        return logRows.find((r) => logRowKey(r, config) === key) ?? null;
      });
    } catch (err) {
      if (runRef.current === runId) {
        const msg = errMsg(err);
        setError(msg);
        // Stale rows must not look like the answer to the failed query.
        setLogsError(msg);
        loadedRef.current = null;
        setRows([]);
        setRowsKey(viewDataKey(config));
        setHasMore(false);
        setSelectedRow(null);
      }
    } finally {
      if (runRef.current === runId) {
        setLoading(false);
      }
    }
    // fieldIndex intentionally excluded — read via fieldIndexRef instead (see its declaration
    // above): this query must run once immediately on mount, not wait for async field discovery.
  }, [config, fetchState, runListQuery]);

  // Volume/histogram query only. Deps deliberately narrower than fetchLogs: buildVolumeQuery
  // never reads state.columns, state.sort, or raw-SQL mode (see queryBuilder.ts), so a column
  // add/remove/reorder or a sort click must NOT re-run this — it used to, because both queries
  // lived in one callback that closed over the whole queryState/effectiveColumns.
  const fetchVolume = useCallback(async () => {
    if (!config.datasourceUid || !caps.hasTime) {
      setVolumeData([]);
      setVolStatus('done');
      setVolError(null);
      if (config.datasourceUid && config.logsTable) {
        // No time field: one count() for "Documents (N)" instead of a histogram.
        const countSql = buildCountQuery(config, queryState, fieldIndexRef.current);
        const countRun = ++volRunRef.current;
        volAbortRef.current?.abort();
        const countAbort = new AbortController();
        volAbortRef.current = countAbort;
        try {
          const res = await runQueryRows({
            datasourceUid: config.datasourceUid,
            sql: countSql,
            timeRange,
            refId: 'count',
            signal: countAbort.signal,
            op: 'volume',
            trace: actionRef.current ?? undefined,
          });
          if (volRunRef.current === countRun) {
            setNoTimeCount({ sql: countSql, count: Number(res[0]?.['count'] ?? 0) });
          }
        } catch {
          // The total is optional context: without it the footer keeps "rows loaded+".
          if (volRunRef.current === countRun) {
            setNoTimeCount(null);
          }
        }
      }
      return;
    }
    const runId = ++volRunRef.current;
    volAbortRef.current?.abort();
    const abortController = new AbortController();
    volAbortRef.current = abortController;
    // See the matching comment in fetchLogs above.
    const action = actionRef.current ?? undefined;
    setVolLoading(true);
    setVolError(null);
    try {
      const resolved = resolveInterval(intervalMode, timeRange);
      const volSql = buildVolumeQuery(config, queryState, {
        interval: { unit: resolved.unit, value: resolved.value },
        breakdown: resolveVolumeBreakdown(breakdown, config),
      }, fieldIndexRef.current);

      lastVolSqlRef.current = volSql;
      const volRows = await runQueryRows({
        datasourceUid: config.datasourceUid,
        sql: volSql,
        timeRange,
        refId: 'vol',
        signal: abortController.signal,
        op: 'volume',
        trace: action,
      });

      if (volRunRef.current !== runId) {
        return;
      }

      const volMap = new Map<number, Record<string, number>>();
      for (const r of volRows) {
        const t = typeof r['time'] === 'number' ? r['time'] : Number(r['time'] ?? 0);
        const level = String(r['level'] ?? 'unknown');
        const count = Number(r['count'] ?? 0);
        if (!volMap.has(t)) {
          volMap.set(t, {});
        }
        volMap.get(t)![level] = (volMap.get(t)![level] ?? 0) + count;
      }
      const volPoints: VolumeDataPoint[] = Array.from(volMap.entries())
        .sort(([a], [b]) => a - b)
        .map(([time, levels]) => ({ time, levels }));
      setVolumeData(fillEmptyBuckets(volPoints, resolved, timeRange));
      setVolStatus('done');
    } catch (err) {
      if (volRunRef.current === runId) {
        // Also clear volumeData: a failed refetch must not leave the previous time range's bars
        // on screen under a new range/filter — that reads as a (wrong) real answer, not an error.
        setVolumeData([]);
        setVolStatus('error');
        const rawMsg = errMsg(err);
        // ClickHouse's timeout_overflow_mode = 'throw' (see VOLUME_QUERY_SETTINGS) surfaces as
        // this substring — reword it into something the user can act on instead of a raw
        // ClickHouse error string.
        setVolError(
          /timeout exceeded|TIMEOUT_EXCEEDED/i.test(rawMsg)
            ? `Histogram query exceeded its ${config.queryTimeoutSeconds ?? DEFAULT_QUERY_TIMEOUT_SECONDS}s budget — narrow the time range or choose a coarser interval.`
            : rawMsg
        );
      }
    } finally {
      if (volRunRef.current === runId) {
        setVolLoading(false);
      }
    }
    // Deliberately narrowed: buildVolumeQuery reads the whole `queryState` object but only ever
    // uses .search/.filters (via buildWhereConditions) — never .columns/.sort/.rawSql/.useRawSql
    // (see queryBuilder.ts). Depending on the full object would re-run this on every column/sort
    // mutation, exactly the redundant volume re-query this split was meant to eliminate.
    // fieldIndex is also excluded — read via fieldIndexRef (see its declaration above) so this
    // doesn't re-fire the moment field discovery completes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, queryState.search, queryState.filters, timeRange, intervalMode, breakdown, caps.hasTime]);

  // Combined re-run for call sites that mean "run the whole thing again" (manual refresh button,
  // auto-refresh interval, loading a saved search) — as opposed to the narrower per-effect fetches
  // below that only fire the query actually affected by what changed. `actionName` distinguishes
  // those three triggers in the diagnostics drawer's activity list — see each call site below.
  // actionRef is set synchronously right before, and cleared synchronously right after, the two
  // fetch calls it wraps — see actionRef's declaration for why that ordering is what makes it safe.
  // SHARED-PERF-01: stop waiting for the running list + histogram queries. Bumping the run ids
  // makes the aborted calls' catch/finally blocks no-ops; ClickHouse may still finish the query.
  const cancelQueries = useCallback(() => {
    runRef.current++;
    volRunRef.current++;
    runAbortRef.current?.abort();
    volAbortRef.current?.abort();
    setLoading(false);
    setVolLoading(false);
    setVolStatus((s) => (s === 'pending' ? 'error' : s));
  }, []);
  // R5-TABS: switching session tabs (or leaving Discover) remounts this page; stop its queries so
  // a slow tab can't hold Grafana's few concurrent query slots and stall the next one.
  useAbortOnUnmount([runAbortRef, volAbortRef], [runRef, volRunRef]);

  const executeQuery = useCallback(
    (actionName?: string) => {
      // Defensive, not just stylistic: RefreshPicker's onRefresh is typed () => void, but at
      // least one real build called it as a click handler and passed the SyntheticEvent through —
      // a default parameter alone doesn't catch that (defaults only apply to `undefined`, and an
      // event object is truthy), so `startAction` received the event as `name` and React error #31
      // fired the moment the rail tried to render it as text. Every caller now passes an explicit
      // literal (see each call site), but this guard means a future caller forgetting to can never
      // put a non-string back into the span tree.
      const name = typeof actionName === 'string' && actionName ? actionName : 'Refresh';
      const action = startAction(name);
      actionRef.current = action;
      const logsPromise = fetchLogs();
      const volumePromise = fetchVolume();
      actionRef.current = null;
      // fetchLogs/fetchVolume catch their own errors internally (they setError, not throw), so
      // this never rejects — it only exists to know when both have settled so the action root can
      // leave 'running'. Its own status reflects whether either child query ended in error, since
      // nothing else would ever close this span otherwise (see actionRef's declaration).
      Promise.allSettled([logsPromise, volumePromise]).then(() => {
        const hasError = action.span.children.some((child) => child.status === 'error');
        action.end(hasError ? 'error' : 'ok');
      });
    },
    [fetchLogs, fetchVolume]
  );

  // One-shot reconcile: fetchLogs/fetchVolume no longer depend on fieldIndex (see fieldIndexRef
  // above), so a cold mount runs each exactly once instead of waiting on/re-running after field
  // discovery. That's correct for the common case (no filters yet), but a search/filter already
  // active at mount (e.g. restored from a shared URL or a saved search) may reference a Map key
  // or JSON path that hadn't been discovered when that first query built its WHERE clause. Once
  // discovery finishes, re-run — but only once, and only if there's something to reconcile —
  // rather than on every fields update, or this reintroduces the doubling this change removes.
  useEffect(() => {
    if (fieldsState.loading || fieldsState.complete === false || didReconcileForDiscoveryRef.current) {
      return;
    }
    didReconcileForDiscoveryRef.current = true;
    if (queryState.filters.length > 0 || queryState.search.trim()) {
      // PERF-URLQ: compile what each query would be with the discovered index and re-run only
      // those whose SQL differs from what already ran (a config-column search compiles the same).
      const nextLogs = fetchState.useRawSql
        ? fetchState.rawSql || buildLogsQuery(config, fetchState, { limit: INITIAL_FETCH, offset: 0 }, undefined, fieldIndex)
        : buildLogsQuery(config, fetchState, { limit: INITIAL_FETCH, offset: 0 }, { projection: 'grid', rowIds: true }, fieldIndex);
      const resolved = resolveInterval(intervalMode, timeRange);
      const nextVolume = buildVolumeQuery(
        config,
        queryState,
        { interval: { unit: resolved.unit, value: resolved.value }, breakdown: resolveVolumeBreakdown(breakdown, config) },
        fieldIndex
      );
      const targets = discoveryReconcileTargets({
        prevLogs: lastLogsSqlRef.current,
        nextLogs,
        prevVolume: caps.hasTime ? lastVolSqlRef.current : nextVolume,
        nextVolume,
      });
      if (targets.logs) {
        fetchLogs();
      }
      if (targets.volume) {
        fetchVolume();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fieldsState.loading, fieldsState.complete]);

  // Fetches the full ('full' projection) rows for one grid page, so the detail drawer can show
  // Map attribute columns / "All fields" / JSON without the live list query paying SELECT *'s
  // cost for every row. Raw-SQL mode is exempt: those rows already carry whatever the user's own
  // query selected, so there's nothing to hydrate (see the `detailRow` memo below).
  // Returns whether `targetKey` (if given) ended up in hydratedRows after this page fetch — lets
  // hydrateRow's fallback below tell "fetched the page, but the row genuinely isn't in it" apart
  // from "fetched fine" without racing hydratedRowsRef's post-commit sync.
  const hydratePage = useCallback(
    async (pageIndex: number, targetKey?: string): Promise<boolean> => {
      if (fetchState.useRawSql || !config.datasourceUid) {
        return false;
      }
      if (hydratedPagesRef.current.has(pageIndex) || hydratingPagesRef.current.has(pageIndex)) {
        return targetKey ? hydratedRowsRef.current.has(targetKey) : true;
      }
      hydratingPagesRef.current.add(pageIndex);
      const runId = runRef.current;
      setDetailLoading(true);
      try {
        const stateWithCols: LogsQueryState = fetchState;
        const sql = buildLogsQuery(
          config,
          stateWithCols,
          { limit: pageSize, offset: pageIndex * pageSize },
          { projection: 'full' },
          fieldIndex
        );
        const fullRows = await runQueryRows({
          datasourceUid: config.datasourceUid,
          sql,
          timeRange,
          refId: 'detail',
          signal: runAbortRef.current?.signal,
          op: 'detailPage',
        });
        // Discard if a new list query (executeQuery) started while this was in flight — its
        // reset already cleared hydratedRows, so writing into it here would resurrect stale
        // data under the new query's key space.
        if (runRef.current !== runId) {
          return false;
        }
        setHydratedRows((prev) => {
          const next = new Map(prev);
          for (const r of fullRows) {
            next.set(logRowKey(r, config), r);
          }
          return next;
        });
        hydratedPagesRef.current.add(pageIndex);
        return targetKey ? fullRows.some((r) => logRowKey(r, config) === targetKey) : true;
      } catch (e) {
        // Leave the page unmarked as hydrated so the next drawer-open on this page retries,
        // rather than permanently degrading to summary-only after one transient failure. Gated on
        // runId, same as every other setError in this file — otherwise a page fetch that a newer
        // search superseded (and which now rejects as an AbortError, see runAbortRef above) would
        // flash a phantom error for a request nobody cares about anymore.
        if (runRef.current === runId) {
          setDetailError(errMsg(e));
        }
        return false;
      } finally {
        hydratingPagesRef.current.delete(pageIndex);
        if (runRef.current === runId) {
          setDetailLoading(false);
        }
      }
    },
    [config, fetchState, timeRange, pageSize, fieldIndex]
  );

  // Fetches just the single row the detail drawer is open for — by its row id when the table has
  // one, else by its timestamp (see buildLogDetailQueries) — replaces hydratePage as the
  // drawer-open fetch. hydratePage stays in use for the "Compare" action (genuinely needs several
  // arbitrary rows) and as this function's own fallback when no point lookup finds a match.
  const hydrateRow = useCallback(
    async (targetRow: LogRow) => {
      if (queryState.useRawSql || !config.datasourceUid) {
        return;
      }
      // Loaded with `*` (Document column shown): the row already is the full row, nothing to fetch.
      if (isFullRow(targetRow)) {
        return;
      }
      const key = logRowKey(targetRow, config);
      if (hydratedRowsRef.current.has(key) || hydratingRowKeysRef.current.has(key)) {
        return;
      }
      hydratingRowKeysRef.current.add(key);
      const runId = runRef.current;
      setDetailLoading(true);
      setDetailError(null);
      try {
        const lookups = buildLogDetailQueries(config, targetRow);
        if (lookups.length === 0) {
          // No timestamp mapped, or the row's timestamp couldn't be parsed — fall back to the
          // whole-page fetch rather than leaving the drawer permanently unhydrated.
          const found = await hydratePage(currentPage, key);
          if (runRef.current === runId && !found) {
            setDetailError(
              "Couldn't load this row's full data — no timestamp column is mapped for this view, " +
              'and the row was not present in the current page fetch.'
            );
          }
          return;
        }
        // Cheapest first; a miss (the row's part was merged away) moves on to the next lookup.
        let fullRows: Array<Record<string, unknown>> = [];
        for (const sql of lookups) {
          fullRows = await runQueryRows({
            datasourceUid: config.datasourceUid,
            sql,
            timeRange,
            refId: 'detail-row',
            signal: runAbortRef.current?.signal,
            op: 'detailRow',
          });
          if (runRef.current !== runId) {
            return;
          }
          if (fullRows.length > 0) {
            break;
          }
        }
        if (fullRows.length === 0) {
          // Point lookup missed (millisecond-window/core-field mismatch, or the row aged out of
          // the mapped range between list-fetch and click) — fall back so the drawer isn't stuck
          // showing only the narrow grid columns. If the fallback also can't find it, this is the
          // multi-replica read-inconsistency case the sequential-consistency setting exists for.
          const found = await hydratePage(currentPage, key);
          if (runRef.current === runId && !found) {
            setDetailError(
              "This row wasn't found on the replica that answered. If this ClickHouse cluster has " +
              'multiple replicas, enable "Sequential consistency" for this view in Configuration.'
            );
          }
          return;
        }
        setHydratedRows((prev) => {
          const next = new Map(prev);
          next.set(logRowKey(fullRows[0], config), fullRows[0]);
          return next;
        });
      } catch (e) {
        // Gated on runId — see the matching comment in hydratePage's catch block above.
        if (runRef.current === runId) {
          setDetailError(errMsg(e));
        }
      } finally {
        hydratingRowKeysRef.current.delete(key);
        if (runRef.current === runId) {
          setDetailLoading(false);
        }
      }
    },
    [config, timeRange, queryState.useRawSql, hydratePage, currentPage]
  );

  useLayoutEffect(() => {
    latestExecuteQuery.current = executeQuery;
  });

  // Closes the 'render' span fetchLogs opened right before setRows(logRows) — see
  // pendingRenderSpanRef's declaration. Two steps, not one: useLayoutEffect fires synchronously
  // right after React has committed the new rows to the DOM, but before the browser has painted
  // them; requestAnimationFrame inside it fires just before the *next* paint, i.e. after this one
  // has happened. Ending the span in the layout effect itself would under-count by however long
  // the actual paint takes — the gap this span exists to measure in the first place.
  useLayoutEffect(() => {
    const span = pendingRenderSpanRef.current;
    if (!span) {
      return;
    }
    pendingRenderSpanRef.current = null;
    const frame = requestAnimationFrame(() => span.end('ok'));
    // Bounded backstop, not just a "did it fire" cleanup: browsers throttle requestAnimationFrame
    // to near-zero in a backgrounded/inactive tab, so relying only on rAF (or a cleanup that fires
    // "whenever the next unrelated rows change happens to land") can leave this span open for
    // seconds — reporting a multi-second "render" time that has nothing to do with actual paint
    // work (seen live: 8.74s). Capping it at 1s means the worst case is "reported as ~1s and
    // clearly a measurement artifact", never "reported as 8s and mistaken for a real perf problem".
    // end() is idempotent, so whichever of {rAF, timeout, unmount cleanup} fires first wins.
    const timeout = window.setTimeout(() => span.end('ok'), 1000);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timeout);
      span.end('ok');
    };
  }, [rows]);

  // Auto-refresh: re-run the query on a tunable interval via RefreshPicker. Reads through
  // latestExecuteQuery (kept fresh above) rather than closing over `executeQuery` directly, so
  // the interval doesn't need to be torn down and restarted on every queryState change.
  useEffect(() => {
    if (!refreshInterval || refreshInterval === RefreshPicker.offOption.value) {
      return;
    }
    const ms = rangeUtil.intervalToMs(refreshInterval);
    if (!ms) {
      return;
    }
    const id = window.setInterval(() => latestExecuteQuery.current('Auto-refresh'), ms);
    return () => window.clearInterval(id);
  }, [refreshInterval]);

  // Tracks the previous useRawSql value so the auto-run effect below can tell "just switched
  // into raw mode" apart from any other queryState change.
  const prevUseRawSql = useRef(queryState.useRawSql);

  // Coalescing window for both auto-run effects below: a rapid sequence of mutations (e.g.
  // several column adds, or a filter add immediately followed by a sort click) used to fire one
  // full query pair per mutation with no debounce at all. 200ms is short enough that a single
  // deliberate action still feels instant, but long enough to collapse a fast burst into one
  // request instead of N.
  const MUTATION_DEBOUNCE_MS = 200;

  useEffect(() => {
    // Entering raw-SQL mode alone shouldn't fetch: the textarea is seeded with whatever query
    // is already on screen (see onToggleRawSql), so there's nothing new to run yet — only the
    // explicit Run button / Ctrl+Enter (runRawSql) should trigger a request from here on.
    const enteringRawMode = !prevUseRawSql.current && queryState.useRawSql;
    prevUseRawSql.current = queryState.useRawSql;
    if (enteringRawMode) {
      return;
    }
    // Joins (or starts) the shared group action for whichever user change triggered this fetch —
    // see groupActionRef's declaration above. fetchLogs reads actionRef.current synchronously at
    // its very top, before its own first await, so setting it immediately before the call and
    // clearing it right after is safe (same window executeQuery relies on).
    const t = window.setTimeout(() => {
      actionRef.current = joinGroupAction();
      const p = tryAddColumns() ?? fetchLogs();
      actionRef.current = null;
      trackGroupPromise(p);
    }, MUTATION_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
    // joinGroupAction/trackGroupPromise are plain (non-useCallback) helpers redefined every render
    // that close over current state via `queryState`/`effectiveColumns`/`timeRange`/refs — they're
    // deliberately excluded from deps (as several other effects in this file already do for
    // similar helpers) so this effect still only re-fires for its own real trigger
    // (fetchLogs identity / queryState.useRawSql), not on every unrelated re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchLogs, queryState.useRawSql]);

  // Runs independently of the logs fetch above — fetchVolume's own deps already exclude columns/
  // sort/raw-SQL, so this effect only re-fires for inputs that actually change the histogram
  // (time range, search, filters, interval, breakdown). Still joins the SAME group action as the
  // logs effect above when both fire for the same underlying change (see groupActionRef).
  useEffect(() => {
    const t = window.setTimeout(() => {
      actionRef.current = joinGroupAction();
      const p = fetchVolume();
      actionRef.current = null;
      trackGroupPromise(p);
    }, MUTATION_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
    // See the matching disable comment on the logs effect above — same reasoning applies here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchVolume]);

  // Field stats popover "Break down histogram by this field" (DISC-SIDEBAR-02 / DISC-CHART-02).
  // One place that applies a user-chosen breakdown (toolbar picker and field popover alike): it
  // replaces any not-yet-resolved breakdown from the URL.
  const chooseBreakdown = useCallback((b: BreakdownSel) => {
    setPendingBreakdownFieldId(undefined);
    setBreakdownNotice(undefined);
    setBreakdown(b);
  }, []);
  const onSetFieldBreakdown = useCallback((field: FieldModel) => chooseBreakdown({ kind: 'field', field }), [chooseBreakdown]);

  // Stable identity: memoized action rows (drawer, field list) don't rebuild on every render.
  const onAddFilter = useCallback((filter: FilterPill) => dispatch({ type: 'ADD_FILTER', pill: filter }), []);

  // DISC-DOC-02: open the surrounding documents of a row (filters carried over, disabled).
  const onViewSurrounding = useCallback(
    async (row: LogRow) => {
      try {
        const anchor = await resolveContextAnchor(config, row, timeRange);
        if (!anchor || !activeView) {
          throw new Error('This document could not be found again.');
        }
        locationService.push(
          buildContextUrl({
            viewId: activeView.id,
            anchor,
            filters: queryState.filters,
            columns: queryState.columns,
            timeRange,
            ret: searchParams.toString(),
            disableFilters: true,
          })
        );
      } catch (e) {
        getAppEvents().publish({
          type: AppEvents.alertError.name,
          payload: [`Could not open surrounding documents: ${errMsg(e)}`],
        });
      }
    },
    [config, timeRange, activeView, queryState.filters, queryState.columns, searchParams]
  );
  // "View single document" permalink (PARITY-GRID): same anchor identity as surrounding documents.
  const onViewSingleDocument = useCallback(
    async (row: LogRow) => {
      try {
        const anchor = await resolveContextAnchor(config, row, timeRange);
        if (!anchor || !activeView) {
          throw new Error('This document could not be found again.');
        }
        locationService.push(buildSingleDocUrl({ viewId: activeView.id, anchor, timeRange, ret: searchParams.toString() }));
      } catch (e) {
        getAppEvents().publish({
          type: AppEvents.alertError.name,
          payload: [`Could not open the document: ${errMsg(e)}`],
        });
      }
    },
    [config, timeRange, activeView, searchParams]
  );

  // Matched-term highlighting in the grid (DISC-SEARCH-02): terms from the committed query and
  // the enabled positive filters; bare terms apply to the body column.
  const highlightTerms = useMemo(
    () => extractHighlightTerms(queryState.search, queryState.filters, { config, fieldIndex }, queryState.useRawSql),
    [queryState.search, queryState.filters, queryState.useRawSql, config, fieldIndex]
  );
  const highlighterFor = useCallback(
    (col: SelectedColumn) =>
      // The Document column shows every field: a match on any field's term is marked.
      isDocumentColumn(col)
        ? compileColumnHighlighter(highlightTerms.map((t) => ({ ...t, sqlExprs: [''] })), DOCUMENT_COLUMN, '')
        : compileColumnHighlighter(highlightTerms, col, config.columns.body),
    [highlightTerms, config.columns.body]
  );

  // Value / Map-key suggestions for the KQL bar and filter builder, scoped to the current time
  // range, search and filters (shared with every other input — SHARED-AUTOCOMPLETE-01).
  const { loadValues: logsLoadValues, loadMapKeys: logsLoadMapKeys } = useAutocompleteSources({
    config,
    query: queryState,
    timeRange,
    fieldIndex,
  });

  const onToggleColumn = (col: SelectedColumn) => {
    // The same field may already be shown under another id (a column restored from a link); a
    // core column showing it (Message = Body) is never toggled off from here.
    const existing =
      effectiveColumns.find((c) => c.id === col.id) ?? effectiveColumns.find((c) => !c.isCore && c.sqlExpr === col.sqlExpr);
    if (existing) {
      dispatch({ type: 'REMOVE_COLUMN', id: existing.id, columns: effectiveColumns });
    } else {
      dispatch({ type: 'ADD_COLUMN', col, columns: effectiveColumns });
    }
  };

  // Dragging a field out of FieldSidebar and dropping it on the table adds it as a column —
  // always an add (never a toggle-off), since the same field could be dropped again without
  // surprising the user by removing it.
  const onDropField = (fieldId: string, targetId?: string) => {
    const field = fieldsState.fields.find((f) => f.id === fieldId);
    if (field && !effectiveColumns.some((c) => c.id === field.id)) {
      dispatch({ type: 'ADD_COLUMN', col: fieldToColumn(field), columns: effectiveColumns, targetId });
    }
  };

  const onLoadSaved = (search: SavedSearch, newTimeRange?: TimeRange) => {
    openSavedSearch(search);
    dispatch({
      type: 'LOAD_SAVED',
      state: {
        search: search.search,
        // A saved search keeps the user's pinned filters on top of its own.
        filters: mergePinnedFilters(
          sanitizeFilterPills(Array.isArray(search.filters) ? search.filters : []),
          loadPinnedFilters(),
          tableKey(config.database, config.logsTable)
        ),
        // Saved searches are stored data, not trusted SQL: rebuild their columns too.
        columns: sanitizeColumns(search.columns, config),
        sort: search.sort,
        useRawSql: false, // always exit raw SQL mode when loading a saved search
      },
    });
    setInvalidQuery(null);
    if (newTimeRange) {
      setTimeRange(newTimeRange);
    }
    // useLayoutEffect keeps latestExecuteQuery.current in sync with every render,
    // so by the time this microtask fires React has committed the new state and
    // the ref holds the fresh closure — guaranteeing results load without a manual click.
    queueMicrotask(() => latestExecuteQuery.current('Load saved search'));
  };

  // Opened from the URL (`ss`) in a fresh browser: a link that carries no query of its own reopens
  // the saved search; one that does is trusted as is (its `ss` was only cleared if it was edited).
  useEffect(() => {
    const id = initialUrlState.savedSearchId;
    if (!id) {
      return;
    }
    let cancelled = false;
    findSavedSearch(id).then((s) => {
      if (cancelled) {
        return;
      }
      if (!s) {
        setSavedSearchId(undefined);
        return;
      }
      onTitle?.(s.name);
      const hasQuery =
        initialUrlState.search !== undefined ||
        !!initialUrlState.filters?.length ||
        !!initialUrlState.columns?.length ||
        !!initialUrlState.sort;
      if (!hasQuery) {
        onLoadSaved(s, initialUrlState.timeRange ? undefined : savedSearchTimeRange(s));
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // DISC-SEARCH-03: a saved query is stored data — its filters are re-sanitized, pins stay on top.
  const onLoadQuery = ({ query, filters, timeRange: tr }: LoadedQuery) => {
    setInvalidQuery(null);
    dispatch({ type: 'SET_SEARCH', value: query });
    if (filters) {
      const table = tableKey(config.database, config.logsTable);
      dispatch({ type: 'SET_FILTERS', filters: mergePinnedFilters(sanitizeFilterPills(filters), loadPinnedFilters(), table) });
    }
    if (tr) {
      setTimeRange(tr);
    }
  };

  // Empty-results help: widen the range to everything the data view holds (one min / max query).
  const searchEntireTimeRange = async (): Promise<boolean> => {
    const bounds = await fetchTimeBounds(config, timeRange);
    if (!bounds) {
      return false;
    }
    // End is exclusive-ish (second precision of the picker): include the last event.
    onHistogramSelectRange(bounds.fromMs, bounds.toMs + 1000);
    return true;
  };

  const onHistogramSelectRange = (fromMs: number, toMs: number) => {
    // R12-BRUSH: a brush / bar click is a navigation (Kibana): its URL write pushes a history
    // entry, so browser Back returns to the previous range.
    pushHistoryRef.current = true;
    setTimeRange({
      from: dateTime(fromMs),
      to: dateTime(toMs),
      raw: { from: dateTime(fromMs), to: dateTime(toMs) },
    });
  };

  // Clicking a breakdown segment in the histogram pops up "filter for/out this value" (handled
  // inside VolumeHistogram) instead of the usual click-to-zoom. Wired for both
  // 'field' and 'severity' breakdowns — severity used to be excluded here (no field to filter by
  // was more true reasoning: this callback simply didn't handle it), which is why the severity
  // breakdown couldn't be filtered from the chart at all.
  // Filter target for histogram segment/legend actions: the breakdown field, or the severity
  // column (stored casing — buildVolumeQuery no longer lower()s it server-side).
  const histogramBreakdownTarget = useMemo(
    () =>
      breakdown.kind === 'field'
        ? { field: breakdown.field.sqlExpr }
        : breakdown.kind === 'severity' && config.columns.severity
          ? { field: config.columns.severity }
          : undefined,
    [breakdown, config.columns.severity]
  );

  // Discover → Lens hand-off (LENS-INTERACT-02 / DISC-CHART-03): same query, filters, time and
  // data view; the Lens state is what Visualize would build from the field / the histogram.
  const handoffContext = useMemo(
    () => ({ search: queryState.search, filters: queryState.filters, timeRange, viewId: activeView?.id }),
    [queryState.search, queryState.filters, timeRange, activeView?.id]
  );
  const lensContext = useMemo(() => lensContextFor(config), [config]);
  const onVisualizeField = useCallback(
    (field: FieldModel) => locationService.push(visualizeUrl(handoffContext, lensForField(field, lensContext))),
    [handoffContext, lensContext]
  );
  const editVisualizationUrl = useMemo(() => {
    const sev = config.columns.severity;
    const split =
      breakdown.kind === 'field'
        ? lensFieldOf(breakdown.field)
        : breakdown.kind === 'severity' && sev
          ? { id: `col:${sev}`, sqlExpr: sev, label: sev, type: 'string' as const }
          : undefined;
    const lens = lensForHistogram(lensContext, split, intervalMode);
    return lens ? visualizeUrl(handoffContext, lens) : undefined;
  }, [breakdown, config.columns.severity, lensContext, handoffContext, intervalMode]);
  // Toolbar "Explore in Visualize" (#16c): the histogram's chart when the view has a time field,
  // otherwise an empty workspace — always with the same query, filters, time and data view.
  const exploreInVisualizeUrl = useMemo(
    () => editVisualizationUrl ?? visualizeUrl(handoffContext),
    [editVisualizationUrl, handoffContext]
  );
  // The tab's last search context, for Visualize opened from Grafana's side menu (#16c).
  const searchParamsKey = searchParams.toString();
  useEffect(() => {
    rememberSearchContext(new URLSearchParams(searchParamsKey));
  }, [searchParamsKey]);

  // Matching documents, from the histogram's count (no extra query); unknown for raw SQL / no time field.
  const totalDocs = !caps.hasTime && !queryState.useRawSql && noTimeCount && noTimeCount.count >= rows.length
    ? noTimeCount.count
    : knownTotal({
    hasHistogram: caps.hasTime,
    rawSql: queryState.useRawSql,
    volLoading,
    histogramCount: totalEvents,
    loaded: rows.length,
  });

  // Lazy-fetch rows beyond the initial buffer when the user pages past it.
  const ensureRows = useCallback(
    async (page: number, currentPageSize: number, currentRows: LogRow[], currentHasMore: boolean) => {
      const needed = (page + 1) * currentPageSize;
      if (currentRows.length >= needed || !currentHasMore || fetchState.useRawSql) {
        return currentRows;
      }
      if (!config.datasourceUid) {
        return currentRows;
      }

      setFetchingMore(true);
      const runId = runRef.current;
      try {
        const stateWithCols: LogsQueryState = fetchState;
        // Fetch at least LOAD_MORE_CHUNK rows so paging does not cost one round trip per page.
        const chunkSize = Math.max(needed - currentRows.length, LOAD_MORE_CHUNK);
        // Load-more chunks are builder-mode only (raw-SQL is excluded above), so narrow the
        // same way the initial fetch in executeQuery does.
        const sql = buildLogsQuery(
          config,
          stateWithCols,
          { limit: chunkSize, offset: currentRows.length },
          { projection: 'grid', rowIds: true },
          fieldIndex
        );
        const chunk = await runListQuery(sql, chunkSize, fetchState, {
          signal: runAbortRef.current?.signal,
          op: 'loadMore',
        });
        if (runRef.current !== runId) {
          return currentRows;
        }
        if (stateWithCols.columns.some(isDocumentColumn)) {
          markFullRows(chunk);
        }
        const merged = [...currentRows, ...chunk];
        setRows(merged);
        if (loadedRef.current) {
          // The new chunk carries only today's columns: an older extra column is no longer everywhere.
          const now = new Set(fetchState.columns.map((c) => c.id));
          loadedRef.current.colIds = new Set([...loadedRef.current.colIds].filter((id) => now.has(id)));
        }
        setHasMore(chunk.length === chunkSize);
        return merged;
      } catch {
        return currentRows;
      } finally {
        setFetchingMore(false);
      }
    },
    [config, fetchState, fieldIndex, runListQuery]
  );

  const onPageChange = useCallback(
    async (page: number) => {
      const runIdAtStart = runRef.current;
      const updated = await ensureRows(page, pageSize, rows, hasMore);
      // Abort if a new query started while we were fetching — stale setCurrentPage
      // would leave currentPage=N with the new (shorter) rows, making pageRows empty.
      if (runRef.current !== runIdAtStart) {
        return;
      }
      const needed = (page + 1) * pageSize;
      if (updated.length > page * pageSize || needed <= updated.length) {
        setCurrentPage(page);
      }
    },
    [ensureRows, pageSize, rows, hasMore]
  );

  const onLoadAll = useCallback(() => {
    if (totalDocs === undefined || pageSize <= 0) {
      return;
    }
    void ensureRows(Math.ceil(totalDocs / pageSize) - 1, pageSize, rows, hasMore);
  }, [totalDocs, pageSize, ensureRows, rows, hasMore]);

  const onPageSizeChange = useCallback((size: number) => {
    setPageSize(size);
    setCurrentPage(0);
  }, []);

  // What the visual builder would produce right now — used for the "Inspect SQL" preview/copy
  // and as the seed value when switching into raw-SQL mode (see onToggleRawSql below). Uses the
  // same 'grid' projection as the live list query so this always reflects what's actually sent
  // to ClickHouse (raw mode, once entered, has no hydration — the user can add columns/`*` by
  // hand if they need the full row while hand-editing).
  const builderSql = buildLogsQuery(
    config,
    { ...queryState, columns: effectiveColumns },
    undefined,
    { projection: 'grid' },
    fieldIndex
  );

  const onToggleRawSql = () => {
    if (!queryState.useRawSql) {
      // Entering raw mode: show the last query that actually ran (custom SQL if one was run
      // before, otherwise the builder's current query) — never start from a blank textarea.
      setRawSqlDraft(queryState.rawSql || builderSql);
    }
    dispatch({ type: 'TOGGLE_RAW_SQL' });
  };

  const runRawSql = () => dispatch({ type: 'SET_RAW_SQL', sql: rawSqlDraft });

  const pageRows = useMemo(
    () => rows.slice(currentPage * pageSize, currentPage * pageSize + pageSize),
    [rows, currentPage, pageSize]
  );

  // PgUp / PgDn in the grid: one page back or forward, within what exists. One step at a time:
  // presses while a page is still loading are ignored, so held keys can't race duplicate fetches.
  const pageStepBusy = useRef(false);
  const onPageStep = useCallback(
    (delta: 1 | -1): boolean => {
      const next = currentPage + delta;
      const lastLoadedPage = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
      if (pageStepBusy.current || next < 0 || (delta > 0 && next > lastLoadedPage && !hasMore)) {
        return false;
      }
      pageStepBusy.current = true;
      Promise.resolve(onPageChange(next)).finally(() => {
        pageStepBusy.current = false;
      });
      return true;
    },
    [currentPage, rows.length, pageSize, hasMore, onPageChange]
  );
  // Document navigation (DISC-DOC-01) walks every loaded row, not just this grid page, and
  // fetches the next chunk when stepping past the last loaded one (Kibana pages through the whole
  // sample). Reference-equality lookup: pageRows are slices of the same row objects.
  const selectedIndex = selectedRow ? rows.indexOf(selectedRow) : -1;
  const docNav = docNavTargets(selectedIndex, rows.length, hasMore && !queryState.useRawSql, totalDocs);
  const docNavBusy = useRef(false);
  const goToDoc = useCallback(
    async (index: number) => {
      if (docNavBusy.current || index < 0) {
        return;
      }
      docNavBusy.current = true;
      try {
        const runIdAtStart = runRef.current;
        const list = index < rows.length ? rows : await ensureRows(pageOfIndex(index, pageSize), pageSize, rows, hasMore);
        if (runRef.current !== runIdAtStart || !list[index]) {
          return;
        }
        setSelectedRow(list[index]);
        // The grid follows the open document, so its row stays highlighted.
        setCurrentPage(pageOfIndex(index, pageSize));
      } finally {
        docNavBusy.current = false;
      }
    },
    [rows, ensureRows, pageSize, hasMore]
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCompareSelection(new Set());
  }, [pageRows]);

  // Hydrate just the open row (see hydrateRow's doc comment) whenever the drawer opens or the
  // selection moves — covers both clicking a row and paging prev/next inside the drawer, since
  // both change `selectedRow`. No `currentPage` dependency: unlike the old whole-page hydrate,
  // a single-row lookup doesn't care which grid page the row happens to be on.
  useEffect(() => {
    if (selectedRow) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      hydrateRow(selectedRow);
    }
  }, [selectedRow, hydrateRow]);

  // Looks up the lazily-hydrated full row by content key. Undefined here covers two cases the
  // drawer treats identically (falls back to the narrow `row` prop): "not hydrated yet" in
  // builder mode, and raw-SQL mode — hydratePage never populates hydratedRows there, since
  // `row` itself already carries whatever the user's own query selected (no narrowing happens
  // in raw mode). Deliberately NOT branching on queryState.useRawSql here: toggling that flag
  // alone (before running anything) doesn't change `rows`/selectedRow, so a lookup keyed only
  // on the row's content stays stable across the toggle — no flicker of previously-hydrated
  // attributes just from opening the raw-SQL editor.
  const detailRow = useMemo(() => {
    if (!selectedRow) {
      return undefined;
    }
    // Raw-SQL mode: `row` already is the full row (see hydrateRow's early return above), so treat
    // it as pre-hydrated instead of leaving the drawer waiting on a hydration that will never run.
    if (queryState.useRawSql) {
      return selectedRow;
    }
    if (isFullRow(selectedRow)) {
      return fullRowFromGrid(selectedRow, config);
    }
    return hydratedRows.get(logRowKey(selectedRow, config));
  }, [selectedRow, hydratedRows, queryState.useRawSql, config]);

  return (
    <FieldsContext.Provider value={shownFields}>
      <PluginPage layout={PageLayoutType.Custom}>
      <div ref={containerRef} className={styles.container} style={{ height: availableHeight }}>
        {tabStrip}
        {/* Row 1: view picker + add filter + search (left/center) + saved/dashboard/time/refresh
            (right) — condensed onto one line (Kibana Discover style) so the table below gets the
            vertical space the search bar's own row used to take. SearchBar itself is the
            flex-growing element (replaces the old plain headerSpacer div) so it absorbs whatever
            width the fixed-size controls around it don't need. `.header`'s existing flex-wrap
            still applies on narrow viewports — DOM order means TimeRangePicker/RefreshPicker (the
            last items) wrap to a second line first, not SearchBar. */}
        <QueryBar
          search={queryState.search}
          filters={queryState.filters}
          timeRange={timeRange}
          dataViewId={activeView?.id}
          pinTable={tableKey(config.database, config.logsTable)}
          loadValues={logsLoadValues}
          loadMapKeys={logsLoadMapKeys}
          onSearch={(v) => dispatch({ type: 'SET_SEARCH', value: v })}
          onInvalidQuery={setInvalidQuery}
          onFiltersChange={(f) => dispatch({ type: 'SET_FILTERS', filters: f })}
          onAddFilter={onAddFilter}
          onClearAll={() => {
            dispatch({ type: 'SET_SEARCH', value: '' });
            dispatch({ type: 'SET_FILTERS', filters: [] });
          }}
          onLoadQuery={onLoadQuery}
          explore={
            <LinkButton href={exploreInVisualizeUrl} size="sm" variant="secondary" fill="outline" icon="chart-line">
              Explore in Visualize
            </LinkButton>
          }
          time={
            caps.hasTime ? (
              <QueryTimeControls
                timeRange={timeRange}
                onTimeChange={setTimeRange}
                onRefresh={() => executeQuery('Refresh')}
                refreshInterval={refreshInterval}
                onIntervalChanged={setRefreshInterval}
                loading={loading}
              />
            ) : undefined
          }
        />

        <QueryProgress active={loading || volLoading} onCancel={cancelQueries} />

        {missingLinkView && (
          <Alert
            className={styles.notice}
            severity="warning"
            title="This link's data view isn't available in this browser"
            onRemove={() => setMissingLinkView(undefined)}
          >
            {`The link uses data view "${missingLinkView}". Personal data views are stored in the browser that created them, so this one can't be opened here. Showing "${activeView?.name ?? 'the default data view'}" instead; ask the sender to share the data view or use a shared one.`}
          </Alert>
        )}

        {/* Filter pills */}
        {queryState.filters.length > 0 && (
          <div className={styles.pills}>
            <FilterPills
              filters={queryState.filters}
              pinTable={tableKey(config.database, config.logsTable)}
              onChange={(f) => dispatch({ type: 'SET_FILTERS', filters: f })}
              loadValues={logsLoadValues}
            />
          </div>
        )}

        {/* SQL preview / edit */}
        <SqlInspectorBar
          queryState={{ ...queryState, columns: effectiveColumns }}
          timeRange={timeRange}
          activeViewId={activeView?.id}
          onLoadSaved={onLoadSaved}
          onSavedSearchSaved={openSavedSearch}
          addToDashboardBlocked={addToDashboardBlocked}
          onOpenAddToDashboard={() => setAddToDashboardOpen(true)}
          onToggleRawSql={onToggleRawSql}
          showSqlInspect={showSqlInspect}
          onToggleShowSqlInspect={() => setShowSqlInspect((v) => !v)}
          rawSqlDraft={rawSqlDraft}
          onRawSqlDraftChange={setRawSqlDraft}
          onRunRawSql={runRawSql}
          builderSql={builderSql}
          onOpenDiagnostics={() => setShowDiagnostics(true)}
          session={{ config, queryState: { ...queryState, columns: effectiveColumns }, rawColumns: queryState.columns, timeRange, index: fieldIndex, viewId: activeView?.id, viewName: activeView?.name }}
        />
        {showDiagnostics && <DiagnosticsDrawer onClose={() => setShowDiagnostics(false)} />}

        {/* Error banner */}
        {(error ?? volError) && (
          <div className={styles.error}>
            <strong>Query error:</strong> {error ?? volError}
          </div>
        )}

        {/* Two-pane: sidebar + results. The histogram now lives inside the results pane (below)
            instead of as a full-width row above it, so the sidebar spans the full height
            alongside it, rather than the sidebar only starting beneath the histogram. */}
        <div
          {...(sidebarCollapsed ? {} : bodySplitterProps)}
          className={cx(styles.body, !sidebarCollapsed && bodySplitterProps.className)}
        >
          {sidebarCollapsed ? (
            <div className={styles.sidebarRail}>
              <button
                className={styles.railBtn}
                title="Show fields"
                onClick={() => setSidebarCollapsed(false)}
              >
                <Icon name="angle-double-right" size="sm" />
              </button>
            </div>
          ) : (
            <>
              <div {...sidebarPaneProps} className={cx(sidebarPaneProps.className, styles.sidebarPane)}>
                <FieldSidebar
                  queryState={{ ...queryState, columns: effectiveColumns }}
                  timeRange={timeRange}
                  onToggleColumn={onToggleColumn}
                  onAddFilter={onAddFilter}
                  onCollapse={() => setSidebarCollapsed(true)}
                  onSetBreakdown={onSetFieldBreakdown}
                  onVisualize={onVisualizeField}
                />
              </div>
              <div {...splitterProps} className={cx(splitterProps.className, styles.splitterHandle)} />
            </>
          )}

          <div {...(sidebarCollapsed ? {} : resultsPaneProps)} className={cx(sidebarCollapsed ? undefined : resultsPaneProps.className, styles.results)}>
            <div className={styles.tableDetailSplit}>
              <div className={styles.tablePane} data-testid="results-pane" data-refreshing={isRefreshingRows(loading, rows.length) ? 'true' : 'false'}>
                {/* Histogram + toolbar live inside the table pane (not the results pane as a
                    whole) so they shrink along with the table when the detail panel opens,
                    instead of spanning the full width behind it. */}
                <LogsHistogramPanel
                  hasTime={caps.hasTime}
                  hasSeverity={caps.hasSeverity}
                  intervalMode={intervalMode}
                  onIntervalModeChange={setIntervalMode}
                  timeRange={timeRange}
                  breakdown={breakdown}
                  onBreakdownChange={chooseBreakdown}
                  volumeData={volumeData}
                  volLoading={volLoading}
                  volStatus={volStatus}
                  hasRows={rows.length > 0 && !fetchState.useRawSql}
                  onRetry={() => latestExecuteQuery.current('Retry')}
                  totalEvents={totalEvents}
                  resolvedInterval={resolvedInterval}
                  onSelectRange={onHistogramSelectRange}
                  breakdownTarget={histogramBreakdownTarget}
                  editVisualizationUrl={editVisualizationUrl}
                  onAddFilter={onAddFilter}
                  collapsed={histogramCollapsed}
                  onToggleCollapsed={() => setHistogramCollapsed((v) => !v)}
                  invalidQuery={!!invalidQuery}
                  breakdownNotice={breakdownNotice}
                  onDismissBreakdownNotice={() => setBreakdownNotice(undefined)}
                />
                <div className={styles.tableToolbar}>
                  <RadioButtonGroup<ResultsTab>
                    size="sm"
                    aria-label="Results view"
                    options={RESULTS_TABS}
                    value={resultsTab}
                    onChange={(tab) => {
                      setResultsTab(tab);
                      if (tab !== 'documents') {
                        setSelectedRow(null);
                        setDetailExpanded(false);
                      }
                    }}
                  />
                  {resultsTab === 'documents' && compareSelection.size >= 2 && (
                    <Button
                      variant="secondary"
                      size="sm"
                      icon="columns"
                      onClick={() => {
                        // Compare needs every field, not just the currently displayed columns —
                        // pageRows are the narrow grid projection. Hydrate the full rows for this
                        // page the same way opening the detail panel does.
                        hydratePage(currentPage);
                        setCompareOpen(true);
                      }}
                    >
                      Compare ({compareSelection.size})
                    </Button>
                  )}
                  {resultsTab === 'documents' && <GridDisplayOptions value={gridDisplay} onChange={setGridDisplay} />}
                  <div className={styles.headerSpacer} />
                </div>
                {resultsTab === 'fieldStats' && (
                  <FieldStatsTab
                    queryState={{ ...queryState, columns: effectiveColumns }}
                    timeRange={timeRange}
                    onAddFilter={onAddFilter}
                    onVisualize={onVisualizeField}
                  />
                )}
                {resultsTab === 'documents' && (
                  <>
                  <LogsTable
                    rows={invalidQuery ? [] : pageRows}
                    loading={showBlockingPlaceholder(loading, rowsStale, rows.length, !!invalidQuery)}
                    emptyState={
                      <NoResults
                        error={invalidQuery ?? logsError}
                        onSearchEntireRange={caps.hasTime ? searchEntireTimeRange : undefined}
                        onRetry={invalidQuery ? undefined : () => latestExecuteQuery.current('Retry')}
                      />
                    }
                    columns={effectiveColumns}
                    sort={queryState.sort}
                    onRowClick={(row) => {
                      if (selectedRow === row) {
                        setSelectedRow(null);
                        setDetailExpanded(false);
                      } else {
                        setSelectedRow(row);
                      }
                    }}
                    onSort={(col, dir) => dispatch({ type: 'SET_SORT', col, dir })}
                    onResizeColumn={(id, width) => dispatch({ type: 'SET_COLUMN_WIDTH', id, width, columns: effectiveColumns })}
                    onRemoveColumn={(col) => dispatch({ type: 'REMOVE_COLUMN', id: col.id, columns: effectiveColumns })}
                    onAddDocument={() => dispatch({ type: 'ADD_COLUMN', col: DOCUMENT_COLUMN, columns: effectiveColumns })}
                    onMoveColumn={(id, direction) => dispatch({ type: 'REORDER_COLUMN', id, direction, columns: effectiveColumns })}
                    onMoveColumnTo={(id, targetId) => dispatch({ type: 'MOVE_COLUMN_TO', id, targetId, columns: effectiveColumns })}
                    selectedRow={selectedRow}
                    display={gridDisplay}
                    onPageStep={onPageStep}
                    compareSelection={compareSelection}
                    onToggleCompare={onToggleCompare}
                    highlighterFor={highlighterFor}
                    onAddFilter={onAddFilter}
                    timeFilterable={!isConvertedTimestamp(config)}
                    onDropField={onDropField}
                  />
                  {!invalidQuery && (
                  <PaginationBar
                    page={currentPage}
                    pageSize={pageSize}
                    pageSizeOptions={PAGE_SIZE_OPTIONS}
                    totalLoaded={rows.length}
                    total={totalDocs}
                    onLoadAll={
                      totalDocs !== undefined && totalDocs <= LOAD_ALL_MAX && hasMore && !queryState.useRawSql
                        ? onLoadAll
                        : undefined
                    }
                    hasMore={hasMore}
                    fetchingMore={fetchingMore}
                    onPageChange={onPageChange}
                    onPageSizeChange={onPageSizeChange}
                  />
                  )}
                  </>
                )}
              </div>
              {selectedRow && (
                <>
                  <div className={cx(styles.detailPane, detailExpanded && styles.detailPaneExpanded)}>
                    <LogDetailDrawer
                      row={selectedRow}
                      detailRow={detailRow}
                      detailLoading={detailLoading}
                      fieldsLoading={fieldsState.loading}
                      fieldsError={fieldsState.error}
                      detailError={detailError}
                      onRetryHydrate={() => {
                        if (!selectedRow) {
                          return;
                        }
                        const key = logRowKey(selectedRow, config);
                        hydratedRowsRef.current.delete(key);
                        hydratingRowKeysRef.current.delete(key);
                        setDetailError(null);
                        hydrateRow(selectedRow);
                      }}
                      config={config}
                      fields={fieldsState.fields}
                      columns={effectiveColumns}
                      onClose={() => {
                        setSelectedRow(null);
                        setDetailExpanded(false);
                      }}
                      expanded={detailExpanded}
                      onToggleExpanded={() => setDetailExpanded((v) => !v)}
                      onAddFilter={onAddFilter}
                      onToggleColumn={onToggleColumn}
                      getTraceHref={config.columns.traceId ? getTraceHref : undefined}
                      apmSlot={<LogApmLinks row={detailRow ?? selectedRow} config={{ ...config, id: activeView?.id }} />}
                      onPrev={docNav.prev !== null ? () => goToDoc(docNav.prev!) : undefined}
                      onNext={docNav.next !== null ? () => goToDoc(docNav.next!) : undefined}
                      onFirst={docNav.first !== null ? () => goToDoc(docNav.first!) : undefined}
                      onLast={docNav.last !== null ? () => goToDoc(docNav.last!) : undefined}
                      navLabel={docNav.label}
                      onViewSurrounding={
                        !queryState.useRawSql && config.columns.timestamp && selectedRow
                          ? () => onViewSurrounding(selectedRow)
                          : undefined
                      }
                      onViewSingleDocument={
                        !queryState.useRawSql && config.columns.timestamp && selectedRow
                          ? () => onViewSingleDocument(selectedRow)
                          : undefined
                      }
                    />
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {compareOpen && compareSelection.size >= 2 && (
          <CompareLogsModal
            rows={[...compareSelection]
              .sort((a, b) => a - b)
              .map((i) => pageRows[i])
              .map((row) => hydratedRows.get(logRowKey(row, config)) ?? row)}
            config={config}
            onDismiss={() => setCompareOpen(false)}
          />
        )}

        <AddToDashboardModal
          isOpen={addToDashboardOpen}
          onDismiss={() => setAddToDashboardOpen(false)}
          config={config}
          queryState={{ ...queryState, columns: effectiveColumns }}
          breakdown={breakdown}
          caps={caps}
          timeRange={timeRange}
          totalDocs={totalDocs}
        />
      </div>
      </PluginPage>
    </FieldsContext.Provider>
  );
}

const overlayPane = (theme: GrafanaTheme2) => `
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 5;
  box-shadow: ${theme.shadows.z3};
`;

const getStyles = (theme: GrafanaTheme2) => ({
  container: css`
    display: flex;
    flex-direction: column;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
    height: 100%;
    padding: ${theme.spacing(2)};
    gap: ${theme.spacing(1)};
    background: ${theme.colors.background.canvas};
  `,
  headerSpacer: css`
    flex: 1;
  `,
  headerTimeGroup: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
    flex-shrink: 0;
  `,
  // Alert grows by default, which would take half of this full-height column.
  notice: css`
    flex: 0 0 auto;
    margin-bottom: 0;
  `,
  pills: css`
    min-height: 0;
  `,
  error: css`
    padding: ${theme.spacing(1)};
    background: ${theme.colors.error.transparent};
    border: 1px solid ${theme.colors.error.border};
    border-radius: ${theme.shape.radius.default};
    color: ${theme.colors.error.text};
    font-size: ${theme.typography.body.fontSize};
  `,
  body: css`
    flex: 1;
    min-height: 0;
    display: flex;
    overflow: hidden;
  `,
  sidebarPane: css`
    /* useSplitter sets an inline min-width: min-content on this pane, which floors it at
     * whatever its widest child (e.g. a long field name) needs — effectively locking the drag
     * handle in place well before the panel looks "small". Override with !important; the floor
     * is a usable width, so a wide grid (many columns) can never squeeze the field list into
     * one-letter names (PARITY-GRID) — the grid scrolls sideways instead. */
    min-width: ${SIDEBAR_MIN_WIDTH}px !important;
    overflow: hidden;
  `,
  splitterHandle: css`
    flex-shrink: 0;
  `,
  results: css`
    flex: 1;
    min-height: 0;
    /* !important beats useSplitter's inline min-width: min-content, which let the grid's natural
     * width (every column) push the sidebar to its minimum and clip the grid on the right. */
    min-width: 0 !important;
    position: relative;
    display: flex;
    flex-direction: column;
    /* A touch lighter than the field sidebar (which stays on the page's canvas bg) — the tonal
       split reads as a distinct panel without needing a border. */
    background: ${theme.colors.background.primary};
  `,
  tableToolbar: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1.5)};
    padding-bottom: ${theme.spacing(0.5)};
  `,
  tableDetailSplit: css`
    flex: 1;
    width: 100%;
    min-height: 0;
    display: flex;
    position: relative;
  `,
  tablePane: css`
    flex: 1;
    min-width: 0 !important;
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(1)};
    transition: opacity 120ms ease-out;
    /* Re-run over existing rows: keep them mounted and just dim slightly (progress bar is above).
       The dim starts only after a delay, so a fast re-run does not pulse the whole pane. */
    &[data-refreshing='true'] {
      opacity: 0.7;
      transition: opacity 150ms ease-in 400ms;
    }
  `,
  // The document panel pushes the histogram and the grid aside (Kibana's flyout on a wide page);
  // the grid scrolls sideways. On a narrow page there is no room for both: it goes over them.
  detailPane: css`
    position: relative;
    flex: 0 0 auto;
    width: 45%;
    margin-left: ${theme.spacing(1)};
    min-width: ${DETAIL_MIN_WIDTH}px;
    max-width: 100%;
    overflow: hidden;
    background: ${theme.colors.background.primary};
    border-left: 1px solid ${theme.colors.border.medium};
    @media (max-width: ${DETAIL_PUSH_MIN_PAGE}px) {
      ${overlayPane(theme)}
    }
  `,
  // Expanded, the panel takes most of the page: over the grid instead of squeezing it to a sliver.
  detailPaneExpanded: css`
    ${overlayPane(theme)}
    width: 88%;
  `,
  sidebarRail: css`
    width: 28px;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding-top: ${theme.spacing(0.5)};
    margin-right: ${theme.spacing(1.5)};
    border-right: 1px solid ${theme.colors.border.weak};
  `,
  railBtn: css`
    background: transparent;
    border: none;
    cursor: pointer;
    padding: ${theme.spacing(0.5)};
    color: ${theme.colors.text.secondary};
    border-radius: ${theme.shape.radius.default};
    display: flex;
    align-items: center;
    &:hover {
      color: ${theme.colors.text.primary};
      background: ${theme.colors.action.hover};
    }
  `,
});

/** URL form of the breakdown: the explicit choice, else a still-unresolved field from the URL. */
function breakdownToUrl(choice: BreakdownSel | null, pendingFieldId: string | undefined): BreakdownUrl | undefined {
  if (choice) {
    return choice.kind === 'field' ? { kind: 'field', fieldId: choice.field.id } : { kind: choice.kind };
  }
  return pendingFieldId ? { kind: 'field', fieldId: pendingFieldId } : undefined;
}
