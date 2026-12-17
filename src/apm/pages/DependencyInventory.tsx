/**
 * Dependencies inventory (feature 11; APM-DEPMAP-01): every backend the services call (database,
 * cache, queue, external host) with latency, throughput, failed rate and impact, a sparkline each.
 * A name opens the dependency page; Discover is one click away on the exit spans.
 */
import React, { useCallback, useEffect, useMemo } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Alert, Combobox, Icon, LoadingPlaceholder, Pagination, Tooltip, useStyles2 } from '@grafana/ui';
import { useLocation } from 'react-router-dom';
import { useApm } from '../ApmContext';
import { DependencyName } from '../components/DependencyName';
import { ComparisonSelect } from '../components/ComparisonSelect';
import { DependencyTable, PreviousDependencies } from '../components/DependencyTable';
import { RowActions } from '../components/RowActions';
import { dependencyInventoryQuery, dependencySeriesQuery, DependencyRow } from '../contracts/dependencies';
import { APPROXIMATE_NOTE, isProbeRange } from '../contracts/probe';
import { useContract } from '../contracts/useContract';
import { bucketSeconds, rangeSecondsOf, SPARKLINE_BUCKETS } from '../sql/buckets';
import { APM_URL } from '../constants';
import { DEFAULT_DEPENDENCY_SORT, DependencySortField, parseDependencySort, sortDependencies } from '../dependenciesTable';
import { DEFAULT_TRACE_PAGE_SIZE, parsePage, parsePageSize, TRACE_PAGE_SIZES } from '../tracesTable';
import { comparisonOf, shiftRange } from './ServicePage';
import { dependencyLink } from './dependencyLinks';

/** Sparklines are fetched for the highest-impact dependencies only. */
const SPARKLINE_DEPENDENCIES = 100;

export const DEPENDENCY_SOURCE_NOTE =
  'From raw spans: client and producer spans named by what they call. Spanmetrics have no destination, and the service graph cannot take filters or leave out browser spans.';

export function DependencyInventory() {
  const styles = useStyles2(getStyles);
  const location = useLocation();
  const { config, database, conditions, search, refreshNonce, setLoading } = useApm();
  const { timeRange } = search;
  const rangeSeconds = rangeSecondsOf(timeRange);
  const base = { database, tracesTable: config.logsTable, conditions };
  const table = useContract(dependencyInventoryQuery({ ...base, rangeSeconds }), config.datasourceUid, timeRange, refreshNonce);
  const byImpact = useMemo(() => sortDependencies(table.data ?? [], DEFAULT_DEPENDENCY_SORT), [table.data]);
  const sort = parseDependencySort(search.get(APM_URL.sortField), search.get(APM_URL.sortDirection));
  const rows = useMemo(() => sortDependencies(table.data ?? [], sort), [table.data, sort.field, sort.direction]); // eslint-disable-line react-hooks/exhaustive-deps
  const pageSize = parsePageSize(search.get(APM_URL.pageSize));
  const page = parsePage(search.get(APM_URL.page), rows.length, pageSize);
  const pageRows = useMemo(() => rows.slice(page * pageSize, (page + 1) * pageSize), [rows, page, pageSize]);
  const { setApm } = search;
  const onSort = useCallback(
    (sortBy: Array<{ id: string; desc?: boolean }>) => {
      const next = sortBy[0] ? { field: sortBy[0].id as DependencySortField, direction: sortBy[0].desc ? 'desc' : 'asc' } : DEFAULT_DEPENDENCY_SORT;
      if (next.field === sort.field && next.direction === sort.direction) {
        return;
      }
      const isDefault = next.field === DEFAULT_DEPENDENCY_SORT.field && next.direction === DEFAULT_DEPENDENCY_SORT.direction;
      setApm({
        [APM_URL.sortField]: isDefault ? undefined : next.field,
        [APM_URL.sortDirection]: isDefault ? undefined : next.direction,
        [APM_URL.page]: undefined,
      });
    },
    [setApm, sort.field, sort.direction]
  );
  const bucket = bucketSeconds(rangeSeconds, SPARKLINE_BUCKETS);
  const sourceNote = isProbeRange(rangeSeconds) ? DEPENDENCY_SOURCE_NOTE + APPROXIMATE_NOTE : DEPENDENCY_SOURCE_NOTE;
  const destinations = byImpact.slice(0, SPARKLINE_DEPENDENCIES).map((r) => r.name);
  const spark = useContract(
    destinations.length > 0
      ? dependencySeriesQuery({ ...base, bucketSeconds: bucket, by: 'dependency', scope: { destinations }, rangeSeconds })
      : null,
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  // The previous period: the same contracts on the shifted range (same duration, so the same probe mode); only when comparison is on.
  const comparison = comparisonOf(search.get(APM_URL.comparison), timeRange);
  const previousRange = useMemo(() => shiftRange(timeRange, comparison.seconds), [timeRange, comparison.seconds]);
  const previousTable = useContract(
    comparison.seconds > 0 ? dependencyInventoryQuery({ ...base, rangeSeconds }) : null,
    config.datasourceUid,
    previousRange,
    refreshNonce
  );
  const previousSpark = useContract(
    comparison.seconds > 0 && destinations.length > 0
      ? dependencySeriesQuery({ ...base, bucketSeconds: bucket, by: 'dependency', scope: { destinations }, rangeSeconds })
      : null,
    config.datasourceUid,
    previousRange,
    refreshNonce
  );
  const previous = useMemo<PreviousDependencies | undefined>(
    () =>
      comparison.seconds > 0
        ? { seconds: comparison.seconds, rows: new Map((previousTable.data ?? []).map((r) => [r.name, r])), series: previousSpark.data }
        : undefined,
    [comparison.seconds, previousTable.data, previousSpark.data]
  );
  const loading = table.loading || spark.loading || previousTable.loading || previousSpark.loading;
  useEffect(() => setLoading('dependencies', loading), [loading, setLoading]);
  useEffect(() => () => setLoading('dependencies', false), [setLoading]);

  const renderName = useMemo(
    () =>
      function Name(row: DependencyRow) {
        return (
          <span className={styles.nameCell}>
            <DependencyName name={row.name} type={row.type} subtype={row.subtype} to={dependencyLink(location.search, 'overview', row.name)} />
          </span>
        );
      },
    [location.search, styles]
  );
  const renderActions = useCallback((row: DependencyRow) => <RowActions target={{ kind: 'dependency', name: row.name }} />, []);

  if (table.error) {
    return (
      <Alert severity="error" title="Dependencies could not be loaded">
        {table.error}
      </Alert>
    );
  }
  if (!table.data) {
    return <LoadingPlaceholder text="Loading dependencies…" data-testid="apm-dependencies-loading" />;
  }
  if (rows.length === 0) {
    return (
      <div className={styles.empty} data-testid="apm-dependencies-empty">
        <strong>No dependencies found</strong>
        <div>Try another time range or reset the search filter.</div>
      </div>
    );
  }
  return (
    <div className={table.loading ? styles.stale : undefined} data-testid="apm-dependencies">
      <div className={styles.caption}>
        {rows.length} dependencies
        <Tooltip content={sourceNote}>
          <Icon name="info-circle" size="sm" aria-label={sourceNote} />
        </Tooltip>
        <span className={styles.comparison}>
          <ComparisonSelect />
        </span>
      </div>
      <DependencyTable
        previous={previous}
        rows={pageRows}
        nameHeader="Dependency"
        renderName={renderName}
        renderActions={renderActions}
        series={spark.data}
        bucketSeconds={bucket}
        controlledSort={{ id: sort.field, desc: sort.direction === 'desc', onSort }}
      />
      <div className={styles.pager} data-testid="apm-dependencies-pager">
        <span>Rows per page</span>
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
          numberOfPages={Math.max(1, Math.ceil(rows.length / pageSize))}
          onNavigate={(p) => setApm({ [APM_URL.page]: p > 1 ? String(p - 1) : undefined })}
          hideWhenSinglePage
        />
      </div>
    </div>
  );
}

export const getStyles = (theme: GrafanaTheme2) => ({
  caption: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    margin-bottom: ${theme.spacing(1)};
  `,
  comparison: css`
    margin-left: auto;
  `,
  pager: css`
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: ${theme.spacing(1)};
    margin-top: ${theme.spacing(1)};
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  nameCell: css`
    display: inline-flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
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
});
