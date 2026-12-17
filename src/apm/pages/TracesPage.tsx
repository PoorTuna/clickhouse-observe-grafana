/**
 * Top-level Traces page (feature 16; behaviour-transactions-traces.md APM-TRACES-01, DC-INV-03):
 * root transactions of every service grouped by originating service + name, impact descending.
 * Name opens the transaction detail of that group, the service its overview; "Explore traces"
 * and the row action hand off to Discover with the same search context.
 */
import React, { useCallback, useEffect, useMemo } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { locationService } from '@grafana/runtime';
import { Alert, Button, Icon, Combobox, InteractiveTable, Pagination, Tooltip, useStyles2, useTheme2 } from '@grafana/ui';
import { Link, useLocation } from 'react-router-dom';
import { prefixRoute } from '../../utils/utils.routing';
import { useApm } from '../ApmContext';
import { CellActions } from '../components/CellActions';
import { APM_ROUTE, APM_URL } from '../constants';
import { TraceGroup, traceGroupKey, traceSparklinesQuery, TraceSparkPoint, tracesListQuery } from '../contracts/traces';
import { useContract } from '../contracts/useContract';
import { formatDuration, formatThroughput } from '../format';
import { exploreTracesUrl } from '../tracesHandoff';
import {
  DEFAULT_TRACE_PAGE_SIZE,
  DEFAULT_TRACE_SORT,
  parsePage,
  parsePageSize,
  parseTraceSort,
  runtimeOf,
  sortTraceGroups,
  TRACE_PAGE_SIZES,
  TRACE_SORT_FIELD_OF_COLUMN,
  TraceSort,
} from '../tracesTable';
import { ROW_ACTIONS_COLUMN, RowActions } from '../components/RowActions';
import { RuntimeIcon } from '../components/RuntimeIcon';
import { bucketSeconds, rangeSecondsOf, SPARKLINE_BUCKETS } from '../sql/buckets';
import { Spark, SPARK_COMPACT_WIDTH } from '../components/Spark';
import { compareSeries } from '../comparisonDelta';
import { comparisonOf, shiftRange } from './ServicePage';

const IMPACT_HELP = 'The most used and slowest root transactions. Calculated from their total time, scaled 0-100 across the list.';
const SOURCE_NOTE = 'From raw spans: root spans (no parent) of every service. Spanmetrics have no parent, so this page always reads spans.';

export function TracesPage() {
  const styles = useStyles2(getStyles);
  const { config, view, database, conditions, queryError, search, refreshNonce, setLoading } = useApm();
  const { timeRange } = search;
  const rangeSeconds = rangeSecondsOf(timeRange);
  const list = useContract(
    tracesListQuery({ database, tracesTable: config.logsTable, conditions, rangeSeconds }),
    config.datasourceUid,
    timeRange,
    refreshNonce
  );

  const sort = parseTraceSort(search.get(APM_URL.sortField), search.get(APM_URL.sortDirection));
  const pageSize = parsePageSize(search.get(APM_URL.pageSize));
  const sorted = useMemo(() => sortTraceGroups(list.data ?? [], sort), [list.data, sort.field, sort.direction]); // eslint-disable-line react-hooks/exhaustive-deps
  const page = parsePage(search.get(APM_URL.page), sorted.length, pageSize);
  const rows = useMemo(() => sorted.slice(page * pageSize, (page + 1) * pageSize), [sorted, page, pageSize]);

  // Sparklines of the visible page; with a comparison on, the same query over the shifted range (GLOBAL-06).
  const comparison = comparisonOf(search.get(APM_URL.comparison), timeRange);
  const comparisonRange = useMemo(() => shiftRange(timeRange, comparison.seconds), [timeRange, comparison.seconds]);
  const sparkInput = useMemo(
    () =>
      rows.length > 0
        ? traceSparklinesQuery({
            database,
            tracesTable: config.logsTable,
            conditions,
            groups: rows,
            bucketSeconds: bucketSeconds(rangeSeconds, SPARKLINE_BUCKETS),
          })
        : null,
    [rows, database, config.logsTable, conditions, rangeSeconds]
  );
  const spark = useContract(sparkInput, config.datasourceUid, timeRange, refreshNonce);
  const previousSpark = useContract(comparison.seconds > 0 ? sparkInput : null, config.datasourceUid, comparisonRange, refreshNonce);
  const previous = useMemo(
    () => (comparison.seconds > 0 ? { seconds: comparison.seconds, spark: previousSpark.data } : undefined),
    [comparison.seconds, previousSpark.data]
  );
  useEffect(() => setLoading('traces', list.loading), [list.loading, setLoading]);
  useEffect(() => () => setLoading('traces', false), [setLoading]);

  const { setApm } = search;
  const onSort = useCallback(
    ({ sortBy }: { sortBy: Array<{ id: string; desc?: boolean }> }) => {
      const next: TraceSort = sortBy[0]
        ? { field: TRACE_SORT_FIELD_OF_COLUMN[sortBy[0].id] ?? DEFAULT_TRACE_SORT.field, direction: sortBy[0].desc ? 'desc' : 'asc' }
        : DEFAULT_TRACE_SORT;
      if (next.field === sort.field && next.direction === sort.direction) {
        return;
      }
      const isDefault = next.field === DEFAULT_TRACE_SORT.field && next.direction === DEFAULT_TRACE_SORT.direction;
      setApm({
        [APM_URL.sortField]: isDefault ? undefined : next.field,
        [APM_URL.sortDirection]: isDefault ? undefined : next.direction,
        [APM_URL.page]: undefined,
      });
    },
    [setApm, sort.field, sort.direction]
  );
  const columns = useTraceColumns(spark.data, previous);
  const initialSort = useMemo(
    () => [{ id: Object.keys(TRACE_SORT_FIELD_OF_COLUMN).find((k) => TRACE_SORT_FIELD_OF_COLUMN[k] === sort.field)!, desc: sort.direction === 'desc' }],
    [] // eslint-disable-line react-hooks/exhaustive-deps
  );

  const scope = { view, search: search.search, filters: search.filters, timeRange };
  if (list.error && !queryError) {
    return (
      <Alert severity="error" title="Traces could not be loaded">
        {list.error}
      </Alert>
    );
  }
  // An invalid query shows the empty state, like Kibana; the shell keeps the last good conditions.
  const empty = Boolean(queryError) || (list.data !== undefined && list.data.length === 0);
  return (
    <div className={list.loading ? styles.stale : undefined} data-testid="apm-traces">
      <div className={styles.caption}>
        <span>{list.data && !queryError ? `${list.data.length} trace groups` : ''}</span>
        <Tooltip content={SOURCE_NOTE}>
          <Icon name="info-circle" size="sm" className={styles.info} aria-label={SOURCE_NOTE} />
        </Tooltip>
        <Button
          className={styles.explore}
          size="sm"
          variant="secondary"
          icon="compass"
          onClick={() => locationService.push(exploreTracesUrl(scope))}
        >
          Explore traces
        </Button>
      </div>
      {empty ? (
        <div className={styles.empty} data-testid="apm-traces-empty">
          <p className={styles.emptyTitle}>No traces found for this query</p>
          <p>Try another time range or reset the search filter.</p>
        </div>
      ) : (
        <>
          <InteractiveTable
            columns={columns}
            data={rows}
            getRowId={(g: TraceGroup) => `${g.service}\u0000${g.name}`}
            fetchData={onSort}
            initialSortBy={initialSort}
          />
          <div className={styles.pager} data-testid="apm-traces-pager">
            <span className={styles.pagerLabel}>Rows per page</span>
            <Combobox
              aria-label="Rows per page"
              width={8}
              value={pageSize}
              options={TRACE_PAGE_SIZES.map((n) => ({ label: String(n), value: n }))}
              onChange={(o) => setApm({ [APM_URL.pageSize]: o.value === DEFAULT_TRACE_PAGE_SIZE ? undefined : String(o.value), [APM_URL.page]: undefined })}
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
  );
}

/** The previous period (comparison on): its sparkline points by group and how far they are shifted. */
interface PreviousTraces {
  seconds: number;
  spark: Map<string, TraceSparkPoint[]> | undefined;
}

function useTraceColumns(spark: Map<string, TraceSparkPoint[]> | undefined, previous: PreviousTraces | undefined) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const { search } = useApm();
  const location = useLocation();
  return useMemo(() => {
    const servicePath = (service: string) => `${APM_ROUTE}/services/${encodeURIComponent(service)}`;
    const metric = (g: TraceGroup, text: React.ReactNode, color: string, pick: (p: TraceSparkPoint) => number | null) => {
      const key = traceGroupKey(g.service, g.name);
      const pts = spark?.get(key) ?? [];
      return (
        <div className={styles.metric}>
          <Spark
            times={pts.map((p) => p.time)}
            values={pts.map(pick)}
            color={color}
            width={SPARK_COMPACT_WIDTH}
            compare={compareSeries(previous?.spark?.get(key), previous?.seconds ?? 0, pick)}
          />
          {text}
        </div>
      );
    };
    return [
      {
        id: 'name',
        sortType: 'basic' as const, // sorting itself is done on the URL state (tracesTable.ts)
        header: 'Name',
        cell: ({ row }: { row: { original: TraceGroup } }) => {
          const g = row.original;
          const params = new URLSearchParams(location.search);
          params.set(APM_URL.transactionName, g.name);
          params.set(APM_URL.transactionType, g.transactionType);
          return (
            <Link className={styles.link} to={{ pathname: prefixRoute(`${servicePath(g.service)}/transactions/view`), search: params.toString() }}>
              {g.name}
            </Link>
          );
        },
      },
      {
        id: 'service',
        sortType: 'basic' as const, // sorting itself is done on the URL state (tracesTable.ts)
        header: 'Originating service',
        cell: ({ row }: { row: { original: TraceGroup } }) => {
          const g = row.original;
          return (
            <CellActions field="ServiceName" fieldLabel="Service" value={g.service} addFilter={(p) => search.addFilters([p])}>
              <RuntimeIcon runtime={runtimeOf(g)} />
              <Link className={styles.link} to={{ pathname: prefixRoute(`${servicePath(g.service)}/overview`), search: location.search }}>
                {g.service}
              </Link>
            </CellActions>
          );
        },
      },
      {
        id: 'avgMs',
        sortType: 'basic' as const, // sorting itself is done on the URL state (tracesTable.ts)
        sortDescFirst: true,
        header: 'Latency (avg.)',
        cell: ({ row }: { row: { original: TraceGroup } }) =>
          metric(
            row.original,
            <span className={styles.num}>{formatDuration(row.original.avgMs)}</span>,
            theme.visualization.getColorByName('blue'),
            (p) => p.latencyMs
          ),
      },
      {
        id: 'tpm',
        sortType: 'basic' as const, // sorting itself is done on the URL state (tracesTable.ts)
        sortDescFirst: true,
        header: 'Traces per minute',
        cell: ({ row }: { row: { original: TraceGroup } }) =>
          metric(
            row.original,
            <span className={styles.num} aria-label={`${row.original.tpm.toFixed(1)} traces per minute`}>
              {formatThroughput(row.original.tpm)}
            </span>,
            theme.visualization.getColorByName('green'),
            (p) => p.tpm
          ),
      },
      {
        id: 'impact',
        sortType: 'basic' as const, // sorting itself is done on the URL state (tracesTable.ts)
        sortDescFirst: true,
        header: (
          <Tooltip content={IMPACT_HELP}>
            <span>Impact</span>
          </Tooltip>
        ),
        cell: ({ row }: { row: { original: TraceGroup } }) => (
          <div className={styles.impactTrack} aria-label={`Impact ${Math.round(row.original.impact)} of 100`}>
            <div
              className={styles.impactBar}
              style={{ width: `${Math.max(1, row.original.impact)}%`, background: theme.visualization.getColorByName('blue') }}
            />
          </div>
        ),
      },
      {
        ...ROW_ACTIONS_COLUMN,
        cell: ({ row }: { row: { original: TraceGroup } }) => {
          const g = row.original;
          return <RowActions target={{ kind: 'transaction', service: g.service, name: g.name, transactionType: g.transactionType }} />;
        },
      },
    ];
  }, [styles, theme, search, location.search, spark, previous]);
}

const getStyles = (theme: GrafanaTheme2) => ({
  caption: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    margin-bottom: ${theme.spacing(1)};
  `,
  info: css`
    color: ${theme.colors.text.secondary};
  `,
  explore: css`
    margin-left: auto;
  `,
  stale: css`
    opacity: 0.6;
    transition: opacity 0.2s;
  `,
  empty: css`
    padding: ${theme.spacing(4)};
    text-align: center;
    color: ${theme.colors.text.secondary};
  `,
  emptyTitle: css`
    color: ${theme.colors.text.primary};
    font-weight: ${theme.typography.fontWeightMedium};
  `,
  link: css`
    color: ${theme.colors.text.link};
    font-weight: ${theme.typography.fontWeightMedium};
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
  pagerLabel: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  num: css`
    font-variant-numeric: tabular-nums;
  `,
  metric: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
  `,
  impactTrack: css`
    width: 96px;
    height: 8px;
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.background.secondary};
  `,
  impactBar: css`
    height: 100%;
    border-radius: ${theme.shape.radius.default};
  `,
});
