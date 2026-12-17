/**
 * Service Dependencies tab (feature 11; APM-DEPMAP-06): a stacked "Time spent by dependency" chart
 * and the table of what the service calls. Instrumented services link to their overview, backends
 * to the dependency page.
 */
import React, { useEffect, useMemo } from 'react';
import { css } from '@emotion/css';
import { dateTime, GrafanaTheme2 } from '@grafana/data';
import { Alert, useStyles2, useTheme2 } from '@grafana/ui';
import { useLocation } from 'react-router-dom';
import { useApm } from '../ApmContext';
import { ApmChart, ApmSeries } from '../components/ApmChart';
import { DependencyName } from '../components/DependencyName';
import { DependencyTable } from '../components/DependencyTable';
import { dependencySeriesQuery, DependencyRow, mergeSeries, serviceDependenciesQuery } from '../contracts/dependencies';
import { useContract } from '../contracts/useContract';
import { bucketSeconds, CHART_BUCKETS, rangeSecondsOf, SPARKLINE_BUCKETS } from '../sql/buckets';
import { DEPENDENCY_SOURCE_NOTE } from './DependencyInventory';
import { dependencyLink, serviceLink } from './dependencyLinks';

/** Series in the stacked chart: the dependencies that take the most time (Kibana: 20). */
export const TIME_SPENT_SERIES = 20;

/**
 * Series colours in an order where neighbours differ in hue (the theme palette lists several greens
 * and yellows in a row, which made two dependencies look like one).
 */
const SERIES_COLORS = ['blue', 'orange', 'green', 'purple', 'red', 'yellow', '#14b8a6', '#ec4899', '#a16207', '#64748b', 'light-blue', 'dark-green'];

export function ServiceDependenciesTab({ service }: { service: string }) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const location = useLocation();
  const { config, database, conditions, search, refreshNonce, setLoading } = useApm();
  const { timeRange } = search;
  const rangeSeconds = rangeSecondsOf(timeRange);
  const base = { database, tracesTable: config.logsTable, conditions };
  const rowBucket = bucketSeconds(rangeSeconds, SPARKLINE_BUCKETS);
  const chartBucket = bucketSeconds(rangeSeconds, CHART_BUCKETS);

  const table = useContract(serviceDependenciesQuery({ ...base, service, rangeSeconds }), config.datasourceUid, timeRange, refreshNonce);
  const scope = { service };
  const sparks = useContract(
    table.data ? dependencySeriesQuery({ ...base, bucketSeconds: rowBucket, by: 'dependency', scope }) : null,
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  const timeSpent = useContract(
    table.data ? dependencySeriesQuery({ ...base, bucketSeconds: chartBucket, by: 'dependency', scope }) : null,
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  const loading = table.loading || sparks.loading || timeSpent.loading;
  useEffect(() => setLoading('service-dependencies', loading), [loading, setLoading]);
  useEffect(() => () => setLoading('service-dependencies', false), [setLoading]);

  const rows = useMemo(() => [...(table.data ?? [])].sort((a, b) => b.impact - a.impact), [table.data]);
  const nameOf = useMemo(() => {
    const byDestination = new Map(rows.flatMap((r) => r.destinations.map((d) => [d, r.name] as const)));
    return (destination: string) => byDestination.get(destination) ?? destination;
  }, [rows]);
  const rowSeries = useMemo(() => mergeSeries(sparks.data ?? new Map(), nameOf), [sparks.data, nameOf]);
  const stacked = useMemo(() => mergeSeries(timeSpent.data ?? new Map(), nameOf), [timeSpent.data, nameOf]);
  const lines: ApmSeries[] = useMemo(
    () => timeSpentSeries(rows, stacked, (i) => theme.visualization.getColorByName(SERIES_COLORS[i % SERIES_COLORS.length])),
    [rows, stacked, theme]
  );
  const renderName = useMemo(
    () =>
      function Name(row: DependencyRow) {
        const to = row.isService ? serviceLink(location.search, row.name) : dependencyLink(location.search, 'overview', row.name);
        return <DependencyName name={row.name} type={row.type} subtype={row.subtype} isService={row.isService} to={to} />;
      },
    [location.search]
  );

  if (table.error) {
    return (
      <Alert severity="error" title="Dependencies could not be loaded">
        {table.error}
      </Alert>
    );
  }
  const onBrush = (from: number, to: number) => {
    const f = dateTime(from);
    const t = dateTime(to);
    search.setTimeRange({ from: f, to: t, raw: { from: f, to: t } });
  };
  return (
    <div className={styles.page} data-testid="apm-service-dependencies">
      <ApmChart
        partialWarning
        data-testid="apm-time-spent"
        title="Time spent by dependency"
        series={lines}
        format="duration"
        chartType="area"
        timeRange={timeRange}
        bucketMs={chartBucket * 1000}
        onBrush={onBrush}
        loading={loading}
        note={`Total time of the calls in each bucket (latency x throughput). ${DEPENDENCY_SOURCE_NOTE}`}
      />
      {table.data && rows.length === 0 ? (
        <div className={styles.empty}>
          <strong>No dependencies found</strong>
          <div>Try another time range or reset the search filter.</div>
        </div>
      ) : (
        <div className={table.loading ? styles.stale : undefined} data-testid="apm-service-dependencies-table">
          <DependencyTable rows={rows} nameHeader="Dependency" renderName={renderName} series={rowSeries} bucketSeconds={rowBucket} />
        </div>
      )}
    </div>
  );
}

/** One series per dependency (the top ones by total time), values in ms of call time per bucket. */
export function timeSpentSeries(
  rows: DependencyRow[],
  series: Map<string, Array<{ time: number; totalMs: number }>>,
  colorAt: (index: number) => string
): ApmSeries[] {
  return [...rows]
    .sort((a, b) => b.totalMs - a.totalMs)
    .slice(0, TIME_SPENT_SERIES)
    .map((r, i) => ({
      name: r.name,
      color: colorAt(i),
      points: (series.get(r.name) ?? []).map((p) => ({ time: p.time, value: p.totalMs })),
    }));
}

const getStyles = (theme: GrafanaTheme2) => ({
  page: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(2)};
  `,
  empty: css`
    padding: ${theme.spacing(4)};
    text-align: center;
    color: ${theme.colors.text.secondary};
  `,
  stale: css`
    opacity: 0.6;
    transition: opacity 0.2s;
  `,
});
