/**
 * Overview "Dependencies" panel (APM-OVR-10): what the service calls, from the Dependencies tab's
 * contracts (same SQL, so the same latency, throughput, failed rate and impact). Latency,
 * throughput, failed rate and impact sort, five rows a page; sparklines come from the tab's series
 * contract, for the visible page only.
 */
import React, { useMemo, useState } from 'react';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { useStyles2, useTheme2 } from '@grafana/ui';
import { useLocation } from 'react-router-dom';
import { prefixRoute } from '../../../utils/utils.routing';
import { useApm } from '../../ApmContext';
import { APM_ROUTE } from '../../constants';
import {
  DependencyRow,
  dependencySeriesQuery,
  mergeSeries,
  SeriesPoint,
  serviceDependenciesQuery,
} from '../../contracts/dependencies';
import { pending, useContract } from '../../contracts/useContract';
import { formatDuration, formatRate, formatThroughput } from '../../format';
import { dependencyLink, serviceLink } from '../../pages/dependencyLinks';
import { shiftRange } from '../../pages/ServicePage';
import { bucketSeconds, rangeSecondsOf, SPARKLINE_BUCKETS } from '../../sql/buckets';
import { DependencyName } from '../DependencyName';
import { Spark } from '../Spark';
import { getPanelStyles, LOADING_TEXT, OverviewPanel } from './OverviewPanel';
import { Pager, SortHead } from './OverviewTable';
import { byImpact, nextSort, pageOf, sortRows, TableSort } from './overviewRows';

type DependencySortKey = 'latencyMs' | 'throughput' | 'failureRate' | 'impact';
const DEFAULT_SORT: TableSort<DependencySortKey> = { key: 'impact', direction: 'desc' };
/** Sparkline size in the three metric columns (the panel is a third of the page). */
const METRIC_SPARK_WIDTH = 60;
const METRIC_SPARK_HEIGHT = 18;

interface Metric {
  key: DependencySortKey;
  label: string;
  format: (row: DependencyRow) => string;
  color: string;
  /** One sparkline value of a bucket. */
  at: (p: SeriesPoint, minutes: number) => number | null;
}

const METRICS: Metric[] = [
  {
    key: 'latencyMs',
    label: 'Latency',
    format: (r) => formatDuration(r.latencyMs),
    color: 'blue',
    at: (p) => (p.calls > 0 ? p.totalMs / p.calls : null),
  },
  {
    key: 'throughput',
    label: 'Throughput',
    format: (r) => formatThroughput(r.throughput),
    color: 'green',
    at: (p, minutes) => p.calls / minutes,
  },
  {
    key: 'failureRate',
    label: 'Failed',
    format: (r) => formatRate(r.failureRate),
    color: 'red',
    at: (p) => (p.calls > 0 ? p.failures / p.calls : null),
  },
];

export function DependenciesPanel({ service, comparisonSeconds = 0 }: { service: string; comparisonSeconds?: number }) {
  const styles = useStyles2(getPanelStyles);
  const own = useStyles2(getStyles);
  const theme = useTheme2();
  const location = useLocation();
  const { config, database, conditions, search, refreshNonce } = useApm();
  const { timeRange } = search;
  const rangeSeconds = rangeSecondsOf(timeRange);
  const base = { database, tracesTable: config.logsTable, conditions };
  const [sort, setSort] = useState(DEFAULT_SORT);
  const [page, setPage] = useState(1);

  const table = useContract(
    serviceDependenciesQuery({ ...base, service, rangeSeconds }),
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  // Stable sort over the tab's order (impact, then time spent), so ties keep it.
  const view = useMemo(
    () =>
      table.data
        ? pageOf(
            sortRows(byImpact(table.data), (r) => r[sort.key], sort.direction),
            page
          )
        : undefined,
    [table.data, sort, page]
  );
  const rows = view?.rows;

  const rowBucket = bucketSeconds(rangeSeconds, SPARKLINE_BUCKETS);
  const keys = (rows ?? []).flatMap((r) => r.destinations);
  const seriesInput =
    keys.length > 0
      ? dependencySeriesQuery({ ...base, bucketSeconds: rowBucket, by: 'dependency', scope: { service }, keys })
      : null;
  const sparks = useContract(seriesInput, config.datasourceUid, timeRange, refreshNonce);
  const comparisonRange = useMemo(() => shiftRange(timeRange, comparisonSeconds), [timeRange, comparisonSeconds]);
  const previous = useContract(
    comparisonSeconds > 0 ? seriesInput : null,
    config.datasourceUid,
    comparisonRange,
    refreshNonce
  );
  const nameOf = useMemo(() => {
    const byDestination = new Map((table.data ?? []).flatMap((r) => r.destinations.map((d) => [d, r.name] as const)));
    return (destination: string) => byDestination.get(destination) ?? destination;
  }, [table.data]);
  const current = useMemo(() => mergeSeries(sparks.data ?? new Map(), nameOf), [sparks.data, nameOf]);
  const before = useMemo(() => mergeSeries(previous.data ?? new Map(), nameOf), [previous.data, nameOf]);

  const empty = !table.data
    ? table.loading
      ? LOADING_TEXT
      : undefined
    : table.data.length === 0
      ? 'No dependencies found'
      : undefined;
  const toDependency = (r: DependencyRow) =>
    r.isService ? serviceLink(location.search, r.name) : dependencyLink(location.search, 'overview', r.name);
  const onSort = (key: DependencySortKey) => {
    setSort(nextSort(sort, key));
    setPage(1);
  };
  const direction = (key: DependencySortKey) => (sort.key === key ? sort.direction : undefined);
  const minutes = rowBucket / 60;

  return (
    <OverviewPanel
      data-testid="apm-overview-dependencies"
      title="Dependencies"
      viewAll={{
        label: 'View dependencies',
        to: {
          pathname: prefixRoute(`${APM_ROUTE}/services/${encodeURIComponent(service)}/dependencies`),
          search: location.search,
        },
      }}
      loading={pending(table)}
      error={table.error}
      empty={empty}
    >
      <div className={cx(styles.head, own.grid)}>
        <span>Dependency</span>
        {METRICS.map((m) => (
          <SortHead
            key={m.key}
            label={m.label}
            direction={direction(m.key)}
            onSort={() => onSort(m.key)}
            data-testid={`apm-overview-dependencies-sort-${m.key}`}
          />
        ))}
        <SortHead
          label="Impact"
          direction={direction('impact')}
          onSort={() => onSort('impact')}
          data-testid="apm-overview-dependencies-sort-impact"
        />
      </div>
      {(rows ?? []).map((r) => (
        <div className={cx(styles.row, own.grid)} key={r.name} data-testid="apm-overview-dependency-row">
          <div className={styles.label}>
            <DependencyName
              name={r.name}
              type={r.type}
              subtype={r.subtype}
              isService={r.isService}
              to={toDependency(r)}
            />
          </div>
          {METRICS.map((m) => {
            const pts = current.get(r.name) ?? [];
            const prev = before.get(r.name) ?? [];
            const shiftMs = comparisonSeconds * 1000;
            return (
              <div className={own.metric} key={m.key}>
                <span className={styles.figure}>{m.format(r)}</span>
                <Spark
                  times={pts.map((p) => p.time)}
                  values={pts.map((p) => m.at(p, minutes))}
                  compare={
                    comparisonSeconds > 0 && prev.length > 0
                      ? { times: prev.map((p) => p.time + shiftMs), values: prev.map((p) => m.at(p, minutes)) }
                      : undefined
                  }
                  color={theme.visualization.getColorByName(m.color)}
                  width={METRIC_SPARK_WIDTH}
                  height={METRIC_SPARK_HEIGHT}
                />
              </div>
            );
          })}
          <div
            className={own.impactTrack}
            role="meter"
            aria-label="Impact"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(r.impact)}
          >
            <div className={own.impactBar} style={{ width: `${Math.max(1, Math.min(100, r.impact))}%` }} />
          </div>
        </div>
      ))}
      {view && <Pager page={view.page} pages={view.pages} onChange={setPage} />}
    </OverviewPanel>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  grid: css`
    display: grid;
    /* The impact column fits its "Impact" header and sort arrow (44 px let it run into "Failed"). */
    grid-template-columns: minmax(0, 1fr) repeat(3, 64px) 60px;
    align-items: center;
    gap: ${theme.spacing(1)};
  `,
  metric: css`
    display: flex;
    flex-direction: column;
    align-items: flex-end;
  `,
  impactTrack: css`
    height: 6px;
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.background.secondary};
  `,
  impactBar: css`
    height: 100%;
    border-radius: ${theme.shape.radius.default};
    background: ${theme.visualization.getColorByName('blue')};
  `,
});
