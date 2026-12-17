/**
 * The table every dependency view shares (APM-DEPMAP-01/03/04/06): a name column, then latency,
 * throughput and failed-rate with a sparkline each, and the impact bar. Default sort: impact desc.
 * The name cell is supplied by the page (a link to a dependency, a service or an operation).
 */
import React, { useMemo } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Icon, InteractiveTable, Tooltip, useStyles2, useTheme2 } from '@grafana/ui';
import { DependencyRow, SeriesPoint } from '../contracts/dependencies';
import { compareSeries } from '../comparisonDelta';
import { formatDuration, formatRate, formatThroughput } from '../format';
import { MetricDelta } from './MetricDelta';
import { ROW_ACTIONS_COLUMN } from './RowActions';
import { Spark } from './Spark';

export const DEPENDENCY_PAGE_SIZE = 25;

const FAILED_HELP =
  'The percentage of failed calls: exit spans with status Error. HTTP 4xx responses are failures only when the instrumentation marks them as errors.';
const IMPACT_HELP = 'The most used and slowest dependencies. Calculated by multiplying latency by throughput, scaled 0 to 100.';

/** The previous period of a table (comparison on): its rows by name and its series, drawn dashed with a delta under each value. */
export interface PreviousDependencies {
  /** Seconds the previous period lies before the shown one. */
  seconds: number;
  rows: Map<string, DependencyRow>;
  series: Map<string, SeriesPoint[]> | undefined;
}

interface Props<T extends DependencyRow> {
  rows: T[];
  nameHeader: string;
  renderName: (row: T) => React.ReactNode;
  /** Series per row name (sparklines); missing = no sparkline yet. */
  series?: Map<string, SeriesPoint[]>;
  /** Bucket length of `series`, seconds (throughput per minute). */
  bucketSeconds: number;
  /** Row key: defaults to the name. */
  getRowId?: (row: T) => string;
  /** The row's actions menu (a last, narrow column); absent = no column. */
  renderActions?: (row: T) => React.ReactNode;
  /** Comparison: absent = off. */
  previous?: PreviousDependencies;
  /** Sort kept by the page (URL state): the rows arrive sorted and paged, the table only reports header clicks. */
  controlledSort?: { id: string; desc: boolean; onSort: (sortBy: Array<{ id: string; desc?: boolean }>) => void };
  'data-testid'?: string;
}

export function DependencyTable<T extends DependencyRow>({ rows, nameHeader, renderName, series, bucketSeconds, getRowId, renderActions, previous, controlledSort, ...rest }: Props<T>) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  // Built on its own (renderActions is stable): its cell keeps one identity when the other columns rebuild, so an
  // open row Actions menu is not remounted and closed.
  const actionsColumn = useMemo(
    () => (renderActions ? { ...ROW_ACTIONS_COLUMN, cell: ({ row }: { row: { original: T } }) => <>{renderActions(row.original)}</> } : undefined),
    [renderActions]
  );
  const columns = useMemo(() => {
    const points = (name: string, pick: (p: SeriesPoint) => number | null) => {
      const pts = series?.get(name) ?? [];
      return { times: pts.map((p) => p.time), values: pts.map(pick) };
    };
    const metric = (
      text: string,
      s: { times: number[]; values: Array<number | null> },
      color: string,
      row: T,
      pick: (p: SeriesPoint) => number | null,
      delta: { current: number | null; previous: number | null | undefined; higherIsWorse?: boolean }
    ) => (
      <div className={styles.metric}>
        <Spark times={s.times} values={s.values} color={color} compare={compareSeries(previous?.series?.get(row.name), previous?.seconds ?? 0, pick)} />
        <span className={styles.metricText}>
          {text}
          {previous && <MetricDelta {...delta} />}
        </span>
      </div>
    );
    const minutes = bucketSeconds / 60;
    const latencyOfPoint = (p: SeriesPoint) => (p.calls > 0 ? p.totalMs / p.calls : null);
    const throughputOfPoint = (p: SeriesPoint) => p.calls / minutes;
    const failureOfPoint = (p: SeriesPoint) => (p.calls > 0 ? p.failures / p.calls : null);
    return [
      {
        id: 'name',
        header: nameHeader,
        sortType: 'string' as const,
        cell: ({ row }: { row: { original: T } }) => renderName(row.original),
      },
      {
        id: 'latencyMs',
        header: 'Latency (avg.)',
        sortType: numberSort<T>('latencyMs'),
        sortDescFirst: true,
        cell: ({ row }: { row: { original: T } }) =>
          metric(
            formatDuration(row.original.latencyMs),
            points(row.original.name, latencyOfPoint),
            theme.visualization.getColorByName('blue'),
            row.original,
            latencyOfPoint,
            { current: row.original.latencyMs, previous: previous?.rows.get(row.original.name)?.latencyMs, higherIsWorse: true }
          ),
      },
      {
        id: 'throughput',
        header: 'Throughput',
        sortType: numberSort<T>('throughput'),
        sortDescFirst: true,
        cell: ({ row }: { row: { original: T } }) =>
          metric(
            formatThroughput(row.original.throughput),
            points(row.original.name, throughputOfPoint),
            theme.visualization.getColorByName('green'),
            row.original,
            throughputOfPoint,
            { current: row.original.throughput, previous: previous?.rows.get(row.original.name)?.throughput }
          ),
      },
      {
        id: 'failureRate',
        header: () => <HeaderHelp label="Failed transaction rate" help={FAILED_HELP} />,
        sortType: numberSort<T>('failureRate'),
        sortDescFirst: true,
        cell: ({ row }: { row: { original: T } }) =>
          metric(
            formatRate(row.original.failureRate),
            points(row.original.name, failureOfPoint),
            theme.visualization.getColorByName('red'),
            row.original,
            failureOfPoint,
            { current: row.original.failureRate, previous: previous?.rows.get(row.original.name)?.failureRate, higherIsWorse: true }
          ),
      },
      {
        id: 'impact',
        header: () => <HeaderHelp label="Impact" help={IMPACT_HELP} />,
        sortType: numberSort<T>('impact'),
        sortDescFirst: true,
        cell: ({ row }: { row: { original: T } }) => <ImpactBar impact={row.original.impact} />,
      },
      ...(actionsColumn
        ? [actionsColumn]
        : []),
    ];
  }, [series, bucketSeconds, nameHeader, renderName, actionsColumn, previous, styles, theme]);
  return (
    <InteractiveTable
      columns={columns}
      data={rows}
      getRowId={getRowId ?? ((r: T) => r.name)}
      pageSize={controlledSort ? undefined : DEPENDENCY_PAGE_SIZE}
      initialSortBy={[controlledSort ?? { id: 'impact', desc: true }].map(({ id, desc }) => ({ id, desc }))}
      fetchData={controlledSort ? ({ sortBy }) => controlledSort.onSort(sortBy) : undefined}
      {...rest}
    />
  );
}

/** Kibana's two-layer bar: a grey track, the blue fill is the impact. */
function ImpactBar({ impact }: { impact: number }) {
  const styles = useStyles2(getStyles);
  return (
    <div className={styles.track} role="meter" aria-label="Impact" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(impact)}>
      <div className={styles.fill} style={{ width: `${Math.max(0, Math.min(100, impact))}%` }} />
    </div>
  );
}

function HeaderHelp({ label, help }: { label: string; help: string }) {
  const styles = useStyles2(getStyles);
  return (
    <span className={styles.header}>
      {label}
      <Tooltip content={help}>
        <Icon name="info-circle" size="sm" aria-label={help} />
      </Tooltip>
    </span>
  );
}

/** Sort nulls last whatever the direction (react-table flips the result for descending). */
function numberSort<T extends DependencyRow>(key: 'latencyMs' | 'throughput' | 'failureRate' | 'impact') {
  return (a: { original: T }, b: { original: T }) => {
    const x = a.original[key] ?? -Infinity;
    const y = b.original[key] ?? -Infinity;
    return x === y ? 0 : x > y ? 1 : -1;
  };
}

const getStyles = (theme: GrafanaTheme2) => ({
  metric: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
  `,
  metricText: css`
    min-width: 72px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  `,
  track: css`
    width: 96px;
    height: 8px;
    border-radius: ${theme.shape.radius.pill};
    background: ${theme.colors.background.secondary};
    overflow: hidden;
  `,
  fill: css`
    height: 100%;
    background: ${theme.colors.primary.main};
  `,
  header: css`
    display: inline-flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
  `,
});
