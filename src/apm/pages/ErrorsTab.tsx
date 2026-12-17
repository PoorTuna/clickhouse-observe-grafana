/**
 * Service Errors tab (feature 9; behaviour-waterfall-errors.md APM-ERRORS-01): the failed
 * transaction rate and the error occurrences charts, the error groups table with sparklines and
 * search, and the errors from logs when a logs view is configured (logs.md APM-LOGS-11).
 */
import React, { useCallback, useEffect, useMemo } from 'react';
import { css } from '@emotion/css';
import { dateTime, GrafanaTheme2 } from '@grafana/data';
import { Alert, Badge, Combobox, IconButton, Input, InteractiveTable, Pagination, useStyles2, useTheme2 } from '@grafana/ui';
import { locationService } from '@grafana/runtime';
import { Link, useLocation } from 'react-router-dom';
import { prefixRoute } from '../../utils/utils.routing';
import { buildAppPageUrl } from '../../state/sharedSearch';
import { makeFilter } from '../../sql/filters';
import { useApm } from '../ApmContext';
import { ApmChart, ApmSeries } from '../components/ApmChart';
import { Spark, SPARK_COMPACT_WIDTH } from '../components/Spark';
import { APM_ROUTE, APM_URL } from '../constants';
import {
  errorDistributionQuery,
  errorGroupSparklinesQuery,
  errorGroupsQuery,
  spanErrorKeysQuery,
  ERROR_GROUP_LIMIT,
  ErrorGroup,
  failedRateQuery,
  fillBuckets,
  messageTitle,
  parseErrorSort,
  shortGroupId,
  DEFAULT_ERROR_SORT,
  ErrorSort,
  ErrorSortField,
  sortErrorGroups,
  traceScopeConditions,
} from '../contracts/errors';
import { dedupeLogErrors, ErrorLogGroup, errorLogGroupsQuery, LOG_ERROR_SEVERITY } from '../contracts/logs';
import { pending, useContract } from '../contracts/useContract';
import { ApmScope, discoverSpansUrl } from '../handoff';
import { bucketSeconds, CHART_BUCKETS, rangeSecondsOf, SPARKLINE_BUCKETS } from '../sql/buckets';
import { shiftPoints } from '../comparisonDelta';
import { useLogsScope } from '../state/useLogsScope';
import { COMPARISONS, comparisonOf, shiftRange } from './ServicePage';
import { DEFAULT_TRACE_PAGE_SIZE, parsePage, parsePageSize, TRACE_PAGE_SIZES } from '../tracesTable';

/** Rows per page of the error logs table (the groups table has the selectable page size). */
const GROUP_PAGE_SIZE = 10;
/** Groups-table column ids that sort (the ids are the URL sortField values). */
const SORTABLE: ErrorSortField[] = ['groupId', 'type', 'message', 'lastSeen', 'occurrences'];
/** Keys of this tab that mean nothing on another page (trace page, transaction page). */
const ERRORS_TAB_KEYS: string[] = [
  APM_URL.sampleIndex,
  APM_URL.errorId,
  APM_URL.detailTab,
  APM_URL.traceId,
  APM_URL.spanId,
  APM_URL.sortField,
  APM_URL.sortDirection,
  APM_URL.page,
  APM_URL.pageSize,
  APM_URL.errorQuery,
];
/** Sparklines are fetched for at most this many groups. */
const SPARKLINE_GROUPS = 50;
/** Bars on the occurrences chart (Kibana draws a few dozen). */
const OCCURRENCE_BUCKETS = 30;
const FAILED_ONLY = 'StatusCode:Error';

const FAILED_HELP =
  'The percentage of failed transactions for the service: spans with status Error. HTTP 4xx responses are failures only when the instrumentation marks them as errors.';
const GROUP_ID_HELP =
  'The first characters of the error group id. A group is every exception with the same type and the same stack frames (function names, no line numbers).';
const SOURCE_NOTE =
  'Errors are the exception events of raw spans (spanmetrics carry none). Spans that fail without recording an exception are failed transactions, not error groups.';

export function ErrorsTab({ service }: { service: string }) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const { config, view, database, conditions, search, refreshNonce, setLoading } = useApm();
  const { timeRange } = search;
  const rangeSeconds = rangeSecondsOf(timeRange);
  const chartBucket = bucketSeconds(rangeSeconds, OCCURRENCE_BUCKETS);
  const traceId = search.get(APM_URL.traceId);
  const spanId = search.get(APM_URL.spanId);
  const scopeConditions = useMemo(() => traceScopeConditions(traceId, spanId), [traceId, spanId]);
  const base = { database, tracesTable: config.logsTable, service, conditions: [...conditions, ...scopeConditions] };

  const groups = useContract(errorGroupsQuery(base), config.datasourceUid, timeRange, refreshNonce);
  const groupIds = (groups.data ?? []).slice(0, SPARKLINE_GROUPS).map((g) => g.groupId);
  const sparkBucket = bucketSeconds(rangeSeconds, SPARKLINE_BUCKETS);
  const spark = useContract(
    groupIds.length > 0 ? errorGroupSparklinesQuery({ ...base, groupIds, bucketSeconds: sparkBucket }) : null,
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  const occurrences = useContract(
    errorDistributionQuery({ ...base, bucketSeconds: chartBucket }),
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  const failed = useContract(
    failedRateQuery({ ...base, bucketSeconds: bucketSeconds(rangeSeconds, CHART_BUCKETS) }),
    config.datasourceUid,
    timeRange,
    refreshNonce
  );

  // Previous period (ERRORS-01), only when the comparison is on: the same queries over the shifted range.
  const comparison = comparisonOf(search.get(APM_URL.comparison), timeRange);
  const comparisonRange = useMemo(() => shiftRange(timeRange, comparison.seconds), [timeRange, comparison.seconds]);
  const comparing = comparison.seconds > 0;
  const previousOccurrences = useContract(
    comparing ? errorDistributionQuery({ ...base, bucketSeconds: chartBucket }) : null,
    config.datasourceUid,
    comparisonRange,
    refreshNonce
  );
  const previousFailed = useContract(
    comparing ? failedRateQuery({ ...base, bucketSeconds: bucketSeconds(rangeSeconds, CHART_BUCKETS) }) : null,
    config.datasourceUid,
    comparisonRange,
    refreshNonce
  );

  const loading = groups.loading || spark.loading || occurrences.loading || failed.loading;
  useEffect(() => setLoading('errors', loading), [loading, setLoading]);
  useEffect(() => () => setLoading('errors', false), [setLoading]);

  const scope = errorScope({ view, search: search.search, filters: search.filters, timeRange, service });
  const onBrush = (from: number, to: number) => {
    const f = dateTime(from);
    const t = dateTime(to);
    search.setTimeRange({ from: f, to: t, raw: { from: f, to: t } });
  };
  const bars = fillBuckets(
    occurrences.data ?? [],
    timeRange.from.valueOf(),
    timeRange.to.valueOf(),
    chartBucket * 1000
  );
  const previousBars = comparing
    ? fillBuckets(
        previousOccurrences.data ?? [],
        comparisonRange.from.valueOf(),
        comparisonRange.to.valueOf(),
        chartBucket * 1000
      )
    : [];
  const comparisonLabel = COMPARISONS.find((c) => c.seconds === comparison.seconds && c.seconds > 0)?.label;
  const compareSeries = (points: Array<{ time: number; value: number | null }>): ApmSeries[] =>
    comparisonLabel
      ? [
          {
            name: comparisonLabel,
            color: theme.colors.text.disabled,
            dashed: true,
            points: shiftPoints(points, comparison.seconds),
          },
        ]
      : [];
  const total = (occurrences.data ?? []).reduce((a, p) => a + p.count, 0);
  const discover = (
    <IconButton
      name="compass"
      size="sm"
      tooltip="Open failed spans in Discover"
      onClick={() => go(discoverSpansUrl(scope))}
    />
  );

  const error = groups.error ?? occurrences.error ?? failed.error;
  if (error) {
    return (
      <Alert severity="error" title="The errors could not be loaded">
        {error}
      </Alert>
    );
  }
  return (
    <div className={styles.page} data-testid="apm-errors">
      {scopeConditions.length > 0 && traceId && (
        <TraceScopeChip
          traceId={traceId}
          spanId={spanId}
          onRemove={() => search.setApm({ [APM_URL.traceId]: undefined, [APM_URL.spanId]: undefined })}
        />
      )}
      <div className={styles.charts}>
        <ApmChart
          partialWarning
          data-testid="apm-chart-failed-rate"
          title="Failed transaction rate"
          series={[
            {
              name: 'Failed transaction rate (avg.)',
              color: theme.visualization.getColorByName('red'),
              points: (failed.data ?? []).map((p) => ({ time: p.time, value: p.rate })),
            },
            ...compareSeries((previousFailed.data ?? []).map((p) => ({ time: p.time, value: p.rate }))),
          ]}
          format="percent"
          timeRange={timeRange}
          bucketMs={bucketSeconds(rangeSeconds, CHART_BUCKETS) * 1000}
          onBrush={onBrush}
          loading={pending(failed)}
          note={FAILED_HELP}
          actions={discover}
        />
        <ApmChart
          partialWarning
          data-testid="apm-chart-error-occurrences"
          title={total > 0 ? `Error occurrences (${total.toLocaleString('en-US')})` : 'Error occurrences'}
          chartType="bar"
          series={[
            {
              name: 'Occurrences',
              color: theme.visualization.getColorByName('red'),
              points: bars.map((p) => ({ time: p.time, value: p.count })),
            },
            ...compareSeries(previousBars.map((p) => ({ time: p.time, value: p.count }))),
          ]}
          format="count"
          timeRange={timeRange}
          bucketMs={chartBucket * 1000}
          onBrush={onBrush}
          loading={pending(occurrences)}
          note={SOURCE_NOTE}
          actions={discover}
        />
      </div>
      <GroupsPanel
        groups={groups.data}
        loading={groups.loading}
        spark={spark.data}
        sparkBucketMs={sparkBucket * 1000}
        service={service}
      />
      <ErrorLogsPanel service={service} />
    </div>
  );
}

interface GroupsProps {
  groups: ErrorGroup[] | undefined;
  loading: boolean;
  spark: Map<string, Array<{ time: number; count: number }>> | undefined;
  sparkBucketMs: number;
  service: string;
}

/** The trace (and span) the list is scoped to, from the waterfall's "View error"; removable. */
function TraceScopeChip({ traceId, spanId, onRemove }: { traceId: string; spanId?: string; onRemove: () => void }) {
  const styles = useStyles2(getStyles);
  return (
    <div className={styles.chip} data-testid="apm-errors-trace-chip">
      <span>
        Errors of trace <code>{traceId.slice(0, 8)}</code>
        {spanId ? (
          <>
            {' '}
            span <code>{spanId.slice(0, 8)}</code>
          </>
        ) : null}
      </span>
      <IconButton name="times" size="sm" tooltip="Show all errors of the service" onClick={onRemove} data-testid="apm-errors-trace-chip-remove" />
    </div>
  );
}

/**
 * APM-ERRORS-01: groups, occurrences desc by default. Sort, page, page size and the search on
 * message and type are URL state (sortField / sortDirection / page / pageSize / eq).
 */
function GroupsPanel({ groups, loading, spark, sparkBucketMs, service }: GroupsProps) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const location = useLocation();
  const { search } = useApm();
  const { timeRange, setApm } = search;
  const query = search.get(APM_URL.errorQuery) ?? '';
  const sort = parseErrorSort(search.get(APM_URL.sortField), search.get(APM_URL.sortDirection));
  const pageSize = parsePageSize(search.get(APM_URL.pageSize));
  const filtered = useMemo(() => filterGroups(groups ?? [], query), [groups, query]);
  const sorted = useMemo(() => sortErrorGroups(filtered.slice(0, ERROR_GROUP_LIMIT), sort), [filtered, sort.field, sort.direction]); // eslint-disable-line react-hooks/exhaustive-deps
  const page = parsePage(search.get(APM_URL.page), sorted.length, pageSize);
  const rows = useMemo(() => sorted.slice(page * pageSize, (page + 1) * pageSize), [sorted, page, pageSize]);
  const setQuery = useCallback(
    (value: string) => setApm({ [APM_URL.errorQuery]: value || undefined, [APM_URL.page]: undefined }),
    [setApm]
  );
  const onSort = useCallback(
    ({ sortBy }: { sortBy: Array<{ id: string; desc?: boolean }> }) => {
      const id = sortBy[0]?.id as ErrorSortField | undefined;
      const next: ErrorSort =
        id && SORTABLE.includes(id) ? { field: id, direction: sortBy[0].desc ? 'desc' : 'asc' } : DEFAULT_ERROR_SORT;
      if (next.field === sort.field && next.direction === sort.direction) {
        return;
      }
      const isDefault = next.field === DEFAULT_ERROR_SORT.field && next.direction === DEFAULT_ERROR_SORT.direction;
      setApm({
        [APM_URL.sortField]: isDefault ? undefined : next.field,
        [APM_URL.sortDirection]: isDefault ? undefined : next.direction,
        [APM_URL.page]: undefined,
      });
    },
    [setApm, sort.field, sort.direction]
  );
  const initialSort = useMemo(() => [{ id: sort.field, desc: sort.direction === 'desc' }], [sort.field, sort.direction]);
  const errorsPath = `${APM_ROUTE}/services/${encodeURIComponent(service)}/errors`;

  const columns = useMemo(() => {
    type Cell = { row: { original: ErrorGroup } };
    return [
      {
        id: 'groupId',
        header: 'Group ID',
        sortType: 'string' as const,
        cell: ({ row }: Cell) => (
          <Link
            className={styles.link}
            to={{ pathname: prefixRoute(`${errorsPath}/${row.original.groupId}`), search: location.search }}
            data-testid="apm-error-group-link"
          >
            {shortGroupId(row.original.groupId)}
          </Link>
        ),
      },
      {
        id: 'type',
        header: 'Type',
        sortType: 'string' as const,
        cell: ({ row }: Cell) =>
          row.original.type ? (
            <button
              type="button"
              className={styles.typeLink}
              title={`Show only ${row.original.type} errors`}
              onClick={() => setQuery(row.original.type)}
              data-testid="apm-error-type-link"
            >
              {row.original.type}
            </button>
          ) : (
            <span>–</span>
          ),
      },
      {
        id: 'message',
        header: 'Error message',
        sortType: 'basic' as const,
        disableGrow: false,
        cell: ({ row }: Cell) => (
          <Link
            className={styles.message}
            to={{ pathname: prefixRoute(`${errorsPath}/${row.original.groupId}`), search: location.search }}
            title={row.original.message}
          >
            {messageTitle(row.original.message)}
          </Link>
        ),
      },
      {
        id: 'unhandled',
        header: 'Unhandled',
        cell: ({ row }: Cell) =>
          row.original.handled ? null : <Badge text="Unhandled" color="red" data-testid="apm-error-unhandled" />,
      },
      {
        id: 'lastSeen',
        header: 'Last seen',
        sortType: (a: { original: ErrorGroup }, b: { original: ErrorGroup }) =>
          a.original.lastSeen - b.original.lastSeen,
        sortDescFirst: true,
        cell: ({ row }: Cell) => (
          <span className={styles.nowrap} title={dateTime(row.original.lastSeen).format()}>{dateTime(row.original.lastSeen).fromNow()}</span>
        ),
      },
      {
        id: 'occurrences',
        header: 'Occurrences',
        sortType: (a: { original: ErrorGroup }, b: { original: ErrorGroup }) =>
          a.original.occurrences - b.original.occurrences,
        sortDescFirst: true,
        cell: ({ row }: Cell) => {
          const pts = fillBuckets(
            spark?.get(row.original.groupId) ?? [],
            timeRange.from.valueOf(),
            timeRange.to.valueOf(),
            sparkBucketMs
          );
          return (
            <div className={styles.metric}>
              <Spark
                times={pts.map((p) => p.time)}
                values={pts.map((p) => p.count)}
                color={theme.visualization.getColorByName('red')}
                width={SPARK_COMPACT_WIDTH}
              />
              <span className={styles.nowrap}>{row.original.occurrences.toLocaleString('en-US')} occ.</span>
            </div>
          );
        },
      },
    ];
  }, [spark, sparkBucketMs, timeRange, errorsPath, location.search, styles, theme, setQuery]);

  return (
    <div className={styles.panel} data-testid="apm-error-groups">
      <div className={styles.panelHeader}>
        <h3 className={styles.panelTitle}>Errors</h3>
        <IconButton name="info-circle" size="sm" tooltip={GROUP_ID_HELP} />
        {groups && groups.length > ERROR_GROUP_LIMIT && (
          <span className={styles.note}>Showing the first {ERROR_GROUP_LIMIT} groups</span>
        )}
      </div>
      <Input
        className={styles.search}
        placeholder="Search errors by message or type"
        value={query}
        onChange={(e) => setQuery(e.currentTarget.value)}
        data-testid="apm-errors-search"
      />
      <div className={loading ? styles.stale : undefined}>
        {groups && rows.length === 0 ? (
          <div className={styles.empty}>No errors found</div>
        ) : (
          <>
            <InteractiveTable columns={columns} data={rows} getRowId={(g: ErrorGroup) => g.groupId} fetchData={onSort} initialSortBy={initialSort} />
            <div className={styles.pager} data-testid="apm-errors-pager">
              <span className={styles.note}>Rows per page</span>
              <Combobox
                aria-label="Rows per page"
                width={8}
                value={pageSize}
                options={TRACE_PAGE_SIZES.map((n) => ({ label: String(n), value: n }))}
                onChange={(o) =>
                  setApm({ [APM_URL.pageSize]: o.value === DEFAULT_TRACE_PAGE_SIZE ? undefined : String(o.value), [APM_URL.page]: undefined })
                }
              />
              <Pagination
                currentPage={page + 1}
                numberOfPages={Math.max(1, Math.ceil(sorted.length / pageSize))}
                onNavigate={(p) => setApm({ [APM_URL.page]: p > 1 ? String(p - 1) : undefined })}
                hideWhenSinglePage
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * APM-LOGS-11: error logs of the service grouped by exception type (contracts/logs.ts), shown only
 * when a logs view is set. Groups whose sample trace already has that exception are "Log + span
 * event": they are the same failure as a group above, not a second one.
 */
function ErrorLogsPanel({ service }: { service: string }) {
  const styles = useStyles2(getStyles);
  const location = useLocation();
  const { config, database, search, refreshNonce } = useApm();
  const logsScope = useLogsScope();
  const logsView = logsScope.view;
  const groups = useContract(
    logsView ? errorLogGroupsQuery({ view: logsView, conditions: logsScope.conditions, service, roles: logsScope.roles }) : null,
    logsView?.datasourceUid ?? config.datasourceUid,
    search.timeRange,
    refreshNonce
  );
  const spanKeys = useContract(
    groups.data
      ? spanErrorKeysQuery({
          database,
          tracesTable: config.logsTable,
          traceIds: groups.data.map((g) => g.sampleTraceId),
        })
      : null,
    config.datasourceUid,
    search.timeRange,
    refreshNonce
  );
  const split = useMemo(() => dedupeLogErrors(groups.data ?? [], spanKeys.data ?? new Set()), [groups.data, spanKeys.data]);
  if (!logsView) {
    return null;
  }
  const discoverUrl = buildAppPageUrl('logs', {
    search: `${logsScope.roles.severityNumber} >= ${LOG_ERROR_SEVERITY}`,
    filters: [makeFilter(logsView.columns.serviceName, service, '=')],
    timeRange: search.timeRange,
    viewId: logsView.id,
    columns: [],
  });
  const rows = [...split.kept, ...split.both];
  const alsoSpan = new Set(split.both);
  return (
    <div className={styles.panel} data-testid="apm-error-logs">
      <div className={styles.panelHeader}>
        <h3 className={styles.panelTitle}>Errors from logs</h3>
        <span className={styles.note}>
          Logs at severity ERROR or above, or with an exception type, grouped by type. Groups flagged “Log + span event” are
          already counted in the groups above.
        </span>
        <IconButton name="compass" size="sm" tooltip="Open in Discover" onClick={() => go(discoverUrl)} />
      </div>
      {groups.error ? (
        <Alert severity="error" title="The error logs could not be loaded">
          {groups.error}
        </Alert>
      ) : rows.length === 0 ? (
        <div className={styles.empty}>{groups.loading ? '' : 'No errors from logs found'}</div>
      ) : (
        <InteractiveTable
          columns={[
            {
              id: 'message',
              header: 'Exception message',
              cell: ({ row }: { row: { original: ErrorLogGroup } }) => {
                const text = row.original.message || row.original.type;
                return <span title={text}>{messageTitle(text)}</span>;
              },
            },
            {
              id: 'type',
              header: 'Type',
              cell: ({ row }: { row: { original: ErrorLogGroup } }) => <span title={row.original.type}>{row.original.type || '–'}</span>,
            },
            {
              id: 'count',
              header: 'Occurrences',
              cell: ({ row }: { row: { original: ErrorLogGroup } }) => <span>{row.original.count}</span>,
            },
            {
              id: 'source',
              header: 'Source',
              cell: ({ row }: { row: { original: ErrorLogGroup } }) => <span>{alsoSpan.has(row.original) ? 'Log + span event' : 'Log'}</span>,
            },
            {
              id: 'time',
              header: 'Last seen',
              cell: ({ row }: { row: { original: ErrorLogGroup } }) =>
                row.original.sampleTraceId ? (
                  <Link
                    className={styles.link}
                    to={{
                      pathname: prefixRoute(`${APM_ROUTE}/traces/${row.original.sampleTraceId}`),
                      search: traceSearch(location.search, row.original.sampleSpanId),
                    }}
                  >
                    {dateTime(row.original.lastSeen).format('YYYY-MM-DD HH:mm:ss')}
                  </Link>
                ) : (
                  <span>{dateTime(row.original.lastSeen).format('YYYY-MM-DD HH:mm:ss')}</span>
                ),
            },
          ]}
          data={rows}
          getRowId={(g: ErrorLogGroup) => `${g.service}-${g.type}`}
          pageSize={GROUP_PAGE_SIZE}
        />
      )}
    </div>
  );
}

/** Groups matching the search text in their message or type (case-insensitive). */
export function filterGroups(groups: ErrorGroup[], query: string): ErrorGroup[] {
  const q = query.trim().toLowerCase();
  return q ? groups.filter((g) => `${g.message} ${g.type}`.toLowerCase().includes(q)) : groups;
}

/** Scope of the failed spans of a service: the user's search narrowed to status Error. */
export function errorScope(scope: Omit<ApmScope, 'transactionsOnly'>): ApmScope {
  const user = scope.search.trim();
  return { ...scope, search: user ? `(${user}) and ${FAILED_ONLY}` : FAILED_ONLY };
}

/**
 * The current query string with the span to open on the trace page. The Errors tab's own keys
 * (sample, tab, sort, page, search, trace scope) are dropped: they mean nothing on the trace page.
 */
export function traceSearch(search: string, spanId: string): string {
  const params = withoutErrorsTabKeys(search);
  if (spanId) {
    params.set(APM_URL.spanId, spanId);
  }
  return params.toString();
}

/** The query string without the Errors tab's own keys. */
export function withoutErrorsTabKeys(search: string): URLSearchParams {
  const params = new URLSearchParams(search);
  ERRORS_TAB_KEYS.forEach((k) => params.delete(k));
  return params;
}

function go(url: string) {
  locationService.push(url);
}

export const getStyles = (theme: GrafanaTheme2) => ({
  page: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(2)};
    padding-top: ${theme.spacing(1)};
  `,
  charts: css`
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: ${theme.spacing(2)};
    @media (max-width: 1000px) {
      grid-template-columns: minmax(0, 1fr);
    }
  `,
  panel: css`
    padding: ${theme.spacing(2)};
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.background.primary};
    overflow-x: auto;
  `,
  panelHeader: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
    margin-bottom: ${theme.spacing(1)};
  `,
  panelTitle: css`
    margin: 0;
    font-size: ${theme.typography.h6.fontSize};
    font-weight: ${theme.typography.fontWeightMedium};
  `,
  note: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  search: css`
    margin-bottom: ${theme.spacing(1)};
    max-width: 420px;
  `,
  link: css`
    color: ${theme.colors.text.link};
    font-family: ${theme.typography.fontFamilyMonospace};
  `,
  message: css`
    color: ${theme.colors.text.link};
    display: block;
    max-width: 360px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  `,
  metric: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
    white-space: nowrap;
  `,
  chip: css`
    display: inline-flex;
    align-items: center;
    align-self: flex-start;
    gap: ${theme.spacing(1)};
    padding: ${theme.spacing(0.5, 1)};
    border: 1px solid ${theme.colors.border.medium};
    border-radius: ${theme.shape.radius.pill};
    background: ${theme.colors.background.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  typeLink: css`
    background: none;
    border: 0;
    padding: 0;
    cursor: pointer;
    color: ${theme.colors.text.link};
    font: inherit;
    text-align: left;
    &:hover {
      text-decoration: underline;
    }
  `,
  pager: css`
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: ${theme.spacing(1)};
    margin-top: ${theme.spacing(1)};
  `,
  nowrap: css`
    white-space: nowrap;
  `,
  stale: css`
    opacity: 0.6;
    transition: opacity 0.2s;
  `,
  empty: css`
    padding: ${theme.spacing(3)};
    text-align: center;
    color: ${theme.colors.text.secondary};
  `,
});
