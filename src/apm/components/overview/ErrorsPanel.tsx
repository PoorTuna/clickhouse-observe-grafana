/**
 * Overview "Errors" panel (APM-OVR-09): a table of the service's error groups from the Errors tab's
 * own contracts (same SQL, so the same numbers) plus the error logs that are not already a span
 * group. Occurrences and last seen sort, the search filters by message or type, five rows a page;
 * sparklines are fetched for the visible page only.
 */
import React, { useMemo, useState } from 'react';
import { css, cx } from '@emotion/css';
import { dateTime, GrafanaTheme2 } from '@grafana/data';
import { Icon, Input, useStyles2, useTheme2 } from '@grafana/ui';
import { Link, useLocation } from 'react-router-dom';
import { prefixRoute } from '../../../utils/utils.routing';
import { useApm } from '../../ApmContext';
import { APM_ROUTE } from '../../constants';
import {
  errorGroupSparklinesQuery,
  errorGroupsQuery,
  ErrorPoint,
  fillBuckets,
  spanErrorKeysQuery,
} from '../../contracts/errors';
import { dedupeLogErrors, errorLogGroupsQuery } from '../../contracts/logs';
import { pending, useContract } from '../../contracts/useContract';
import { traceSearch } from '../../pages/ErrorsTab';
import { shiftRange } from '../../pages/ServicePage';
import { bucketSeconds, rangeSecondsOf, SPARKLINE_BUCKETS } from '../../sql/buckets';
import { useLogsScope } from '../../state/useLogsScope';
import { Spark, SPARK_COMPACT_WIDTH } from '../Spark';
import { getPanelStyles, LOADING_TEXT, OverviewPanel } from './OverviewPanel';
import { Pager, SortHead } from './OverviewTable';
import { ErrorRow, nextSort, pageOf, searchErrorRows, sortRows, TableSort, topErrorRows } from './overviewRows';

type ErrorSortKey = 'occurrences' | 'lastSeen';
const DEFAULT_SORT: TableSort<ErrorSortKey> = { key: 'occurrences', direction: 'desc' };
const SEARCH_PLACEHOLDER = 'Search errors by message or type';

export function ErrorsPanel({ service, comparisonSeconds = 0 }: { service: string; comparisonSeconds?: number }) {
  const styles = useStyles2(getPanelStyles);
  const own = useStyles2(getStyles);
  const theme = useTheme2();
  const location = useLocation();
  const { config, database, conditions, search, refreshNonce } = useApm();
  const { timeRange } = search;
  const base = { database, tracesTable: config.logsTable, service, conditions };
  const [sort, setSort] = useState(DEFAULT_SORT);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);

  const groups = useContract(errorGroupsQuery(base), config.datasourceUid, timeRange, refreshNonce);
  const logsScope = useLogsScope();
  const logsView = logsScope.view;
  const logGroups = useContract(
    logsView
      ? errorLogGroupsQuery({ view: logsView, conditions: logsScope.conditions, service, roles: logsScope.roles })
      : null,
    logsView?.datasourceUid ?? config.datasourceUid,
    timeRange,
    refreshNonce
  );
  const spanKeys = useContract(
    logGroups.data
      ? spanErrorKeysQuery({
          database,
          tracesTable: config.logsTable,
          traceIds: logGroups.data.map((g) => g.sampleTraceId),
        })
      : null,
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  const all = useMemo(() => {
    if (!groups.data) {
      return undefined;
    }
    // Log groups wait for their dedupe: a log error that is also a span group must not show twice.
    const logsOnly = logsView && spanKeys.data ? dedupeLogErrors(logGroups.data ?? [], spanKeys.data).kept : [];
    return topErrorRows(groups.data, logsOnly, Infinity);
  }, [groups.data, logGroups.data, spanKeys.data, logsView]);
  const view = useMemo(
    () =>
      all
        ? pageOf(
            sortRows(searchErrorRows(all, query), (r) => r[sort.key], sort.direction),
            page
          )
        : undefined,
    [all, query, sort, page]
  );
  const rows = view?.rows;

  const sparkBucket = bucketSeconds(rangeSecondsOf(timeRange), SPARKLINE_BUCKETS);
  const groupIds = (rows ?? []).flatMap((r) => (r.groupId ? [r.groupId] : []));
  const sparkInput =
    groupIds.length > 0 ? errorGroupSparklinesQuery({ ...base, groupIds, bucketSeconds: sparkBucket }) : null;
  const spark = useContract(sparkInput, config.datasourceUid, timeRange, refreshNonce);
  const comparisonRange = useMemo(() => shiftRange(timeRange, comparisonSeconds), [timeRange, comparisonSeconds]);
  const previous = useContract(
    comparisonSeconds > 0 ? sparkInput : null,
    config.datasourceUid,
    comparisonRange,
    refreshNonce
  );

  const errorsPath = `${APM_ROUTE}/services/${encodeURIComponent(service)}/errors`;
  const link = (r: ErrorRow) =>
    r.groupId
      ? { pathname: prefixRoute(`${errorsPath}/${r.groupId}`), search: location.search }
      : r.traceId
        ? {
            pathname: prefixRoute(`${APM_ROUTE}/traces/${r.traceId}`),
            search: traceSearch(location.search, r.spanId ?? ''),
          }
        : undefined;
  const onSort = (key: ErrorSortKey) => {
    setSort(nextSort(sort, key));
    setPage(1);
  };
  const direction = (key: ErrorSortKey) => (sort.key === key ? sort.direction : undefined);

  const loading = pending(groups) || logGroups.loading || spanKeys.loading;
  const empty = !all ? (loading ? LOADING_TEXT : undefined) : all.length === 0 ? 'No errors found' : undefined;
  return (
    <OverviewPanel
      data-testid="apm-overview-errors"
      title="Errors"
      viewAll={{ label: 'View errors', to: { pathname: prefixRoute(errorsPath), search: location.search } }}
      loading={loading}
      error={groups.error}
      empty={empty}
    >
      <Input
        className={own.search}
        prefix={<Icon name="search" />}
        value={query}
        placeholder={SEARCH_PLACEHOLDER}
        aria-label={SEARCH_PLACEHOLDER}
        data-testid="apm-overview-errors-search"
        onChange={(e) => {
          setQuery(e.currentTarget.value);
          setPage(1);
        }}
      />
      <div className={cx(styles.head, own.grid)}>
        <span>Error message</span>
        <SortHead
          label="Occurrences"
          direction={direction('occurrences')}
          onSort={() => onSort('occurrences')}
          data-testid="apm-overview-errors-sort-occurrences"
        />
        <SortHead
          label="Last seen"
          direction={direction('lastSeen')}
          onSort={() => onSort('lastSeen')}
          data-testid="apm-overview-errors-sort-lastSeen"
        />
      </div>
      {(rows ?? []).length === 0 && <div className={styles.empty}>No errors match the search</div>}
      {(rows ?? []).map((r) => {
        const to = link(r);
        const points = (data?: Map<string, ErrorPoint[]>, shiftMs = 0) => {
          const range = shiftMs ? comparisonRange : timeRange;
          const pts = fillBuckets(
            data?.get(r.groupId ?? '') ?? [],
            range.from.valueOf(),
            range.to.valueOf(),
            sparkBucket * 1000
          );
          return { times: pts.map((p) => p.time + shiftMs), values: pts.map((p) => p.count) };
        };
        const current = points(spark.data);
        const compare =
          comparisonSeconds > 0 && previous.data ? points(previous.data, comparisonSeconds * 1000) : undefined;
        return (
          <div className={cx(styles.row, own.grid)} key={r.key} data-testid="apm-overview-error-row">
            <div className={styles.label}>
              {to ? (
                <Link className={styles.link} to={to} title={r.title}>
                  {r.title}
                </Link>
              ) : (
                <span className={styles.link} title={r.title}>
                  {r.title}
                </span>
              )}
              <span className={styles.sub} title={r.type}>
                {[r.type, r.source === 'log' ? 'log' : undefined].filter(Boolean).join(' · ')}
              </span>
            </div>
            <div className={own.occurrences}>
              <span className={styles.figure}>{r.occurrences.toLocaleString('en-US')} occ.</span>
              {r.groupId && (
                <Spark
                  times={current.times}
                  values={current.values}
                  compare={compare}
                  color={theme.visualization.getColorByName('red')}
                  width={SPARK_COMPACT_WIDTH}
                />
              )}
            </div>
            <span className={styles.figure} title={dateTime(r.lastSeen).format()}>
              {dateTime(r.lastSeen).fromNow()}
            </span>
          </div>
        );
      })}
      {view && <Pager page={view.page} pages={view.pages} onChange={setPage} />}
    </OverviewPanel>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  search: css`
    margin-bottom: ${theme.spacing(1)};
  `,
  grid: css`
    display: grid;
    grid-template-columns: minmax(0, 1fr) 80px 76px;
    align-items: center;
    gap: ${theme.spacing(1)};
  `,
  occurrences: css`
    display: flex;
    flex-direction: column;
    align-items: flex-end;
  `,
});
