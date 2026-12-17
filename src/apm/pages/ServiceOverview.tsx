/**
 * Service overview tab (features 2, 3, 6; behaviour-service-overview.md APM-OVR-04..08, 12, 13):
 * Latency (avg / p95 / p99), Throughput and Failed transaction rate charts with the comparison
 * overlay, then the service's transaction groups with sparklines. Every panel hands off to
 * Discover (the spans) and the charts to Visualize (the same chart on raw spans).
 *
 * Loading follows APM-OVR-13: nothing renders until the source probe answers (it decides
 * spanmetrics vs raw spans), then all panels load in parallel and keep their old data while a new
 * request runs.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { css } from '@emotion/css';
import { dateTime, GrafanaTheme2, SelectableValue } from '@grafana/data';
import { Alert, Checkbox, Combobox, IconButton, Input, InteractiveTable, Tooltip, useStyles2, useTheme2 } from '@grafana/ui';
import { locationService } from '@grafana/runtime';
import { Link, useLocation } from 'react-router-dom';
import { prefixRoute } from '../../utils/utils.routing';
import { useApm } from '../ApmContext';
import { BaselineMetric } from '../baseline/model';
import { bandSeries, BAND_LABEL } from '../baseline/band';
import { useBaseline } from '../baseline/useBaseline';
import { ApmChart, ApmChartGroup, ApmSeries, ApmValueFormat } from '../components/ApmChart';
import { OverviewLogCharts } from '../components/OverviewLogCharts';
import { useDeployments } from '../components/useDeployments';
import { AnnotationsPanel } from '../annotations/AnnotationsPanel';
import { mergeAnnotations, STORED_ANNOTATION_COLOR } from '../annotations/model';
import { useStoredAnnotations } from '../annotations/useStoredAnnotations';
import { InstancesPanel } from '../components/InstancesPanel';
import { ROW_ACTIONS_COLUMN, RowActions } from '../components/RowActions';
import { OverviewPanels } from '../components/overview/OverviewPanels';
import { Spark, SPARK_COMPACT_WIDTH } from '../components/Spark';
import { compareSeries } from '../comparisonDelta';
import { APM_ROUTE, APM_URL } from '../constants';
import {
  rootProbeQuery,
  serviceTimeseriesQuery,
  TimePoint,
  transactionGroupSparklinesQuery,
  transactionGroupsQuery,
  TransactionGroup,
} from '../contracts/serviceOverview';
import { pending, useContract } from '../contracts/useContract';
import { formatDuration, formatRate, formatThroughput } from '../format';
import { useApmSettings } from '../settings';
import { ApmChartKind, ApmScope, discoverSpansUrl, visualizeChartUrl } from '../handoff';
import { bucketSeconds, CHART_BUCKETS, rangeSecondsOf, SPARKLINE_BUCKETS } from '../sql/buckets';
import { SpanSource } from '../sql/source';
import { COMPARISONS, shiftRange } from './ServicePage';

interface Props {
  service: string;
  transactionType: string;
  comparisonSeconds: number;
}

/** Charts that can show the baseline's expected range. */
const BAND_METRIC: Partial<Record<ApmChartKind, BaselineMetric>> = { latency: 'latency', throughput: 'throughput', failureRate: 'failureRate' };

type LatencyAgg = 'avg' | 'p95' | 'p99';

const LATENCY_AGGS: Array<SelectableValue<LatencyAgg> & { value: LatencyAgg; column: string }> = [
  { value: 'avg', label: 'Average', column: 'Latency (avg.)' },
  { value: 'p95', label: '95th percentile', column: 'Latency (95th)' },
  { value: 'p99', label: '99th percentile', column: 'Latency (99th)' },
];

const TXN_PAGE_SIZE = 5;
/** Sparklines are fetched for at most this many groups (the highest-impact ones). */
const SPARKLINE_GROUPS = 50;

const THROUGHPUT_HELP = 'Throughput is measured in transactions per minute (tpm).';
const FAILED_HELP =
  'The percentage of failed transactions for the selected service: spans with status Error. HTTP 4xx responses are failures only when the instrumentation marks them as errors.';
const IMPACT_HELP = 'The most used and slowest endpoints in your service. Calculated by multiplying latency by throughput.';

export function ServiceOverview({ service, transactionType, comparisonSeconds }: Props) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const { config, view, database, conditions, search, refreshNonce, setLoading } = useApm();
  const settings = useApmSettings();
  const { timeRange } = search;
  const rangeSeconds = rangeSecondsOf(timeRange);
  const chartBucket = bucketSeconds(rangeSeconds, CHART_BUCKETS);
  const [showBand, setShowBand] = useState(false);
  const baseline = useBaseline(showBand);
  const latencyAgg = (LATENCY_AGGS.find((a) => a.value === search.get(APM_URL.latencyAgg)) ?? LATENCY_AGGS[0]).value;

  const probe = useContract(
    rootProbeQuery({ database, tracesTable: config.logsTable, service }),
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  const ready = probe.data !== undefined;
  const base = { database, tracesTable: config.logsTable, service, transactionType, conditions, hasNonSmRoots: probe.data ?? false };

  const series = useContract(
    ready ? serviceTimeseriesQuery({ ...base, bucketSeconds: chartBucket }) : null,
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  const deployments = useDeployments(service);
  const stored = useStoredAnnotations(service);
  const [showAnnotations, setShowAnnotations] = useState(false);
  const latencyMarkers = useMemo(() => mergeAnnotations(deployments, stored.items, STORED_ANNOTATION_COLOR), [deployments, stored.items]);
  const storedMarkers = useMemo(() => mergeAnnotations([], stored.items, STORED_ANNOTATION_COLOR), [stored.items]);
  const comparisonRange = useMemo(() => shiftRange(timeRange, comparisonSeconds), [timeRange, comparisonSeconds]);
  const previous = useContract(
    ready && comparisonSeconds > 0 ? serviceTimeseriesQuery({ ...base, bucketSeconds: chartBucket }) : null,
    config.datasourceUid,
    comparisonRange,
    refreshNonce
  );
  const groups = useContract(
    ready ? transactionGroupsQuery({ ...base, bucketSeconds: chartBucket, rangeSeconds }) : null,
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  const sparkNames = (groups.data ?? []).slice(0, SPARKLINE_GROUPS).map((g) => g.name);
  const spark = useContract(
    ready && sparkNames.length > 0
      ? transactionGroupSparklinesQuery({ ...base, bucketSeconds: bucketSeconds(rangeSeconds, SPARKLINE_BUCKETS), names: sparkNames })
      : null,
    config.datasourceUid,
    timeRange,
    refreshNonce
  );

  const previousSpark = useContract(
    ready && comparisonSeconds > 0 && sparkNames.length > 0
      ? transactionGroupSparklinesQuery({ ...base, bucketSeconds: bucketSeconds(rangeSeconds, SPARKLINE_BUCKETS), names: sparkNames })
      : null,
    config.datasourceUid,
    comparisonRange,
    refreshNonce
  );

  const loading = probe.loading || series.loading || previous.loading || groups.loading || spark.loading || previousSpark.loading;
  useEffect(() => setLoading('overview', loading), [loading, setLoading]);
  useEffect(() => () => setLoading('overview', false), [setLoading]);
  // The Instances panel reports through `onLoading`; clear its key when the overview goes away mid-load.
  useEffect(() => () => setLoading('instances', false), [setLoading]);

  const scope: ApmScope = { view, search: search.search, filters: search.filters, timeRange, service, transactionsOnly: true };
  const comparisonLabel = COMPARISONS.find((c) => c.seconds === comparisonSeconds && c.seconds > 0)?.label;
  const current = series.data ?? [];
  const before = comparisonSeconds > 0 ? (previous.data ?? []).map((p) => ({ ...p, time: p.time + comparisonSeconds * 1000 })) : [];
  const onBrush = (from: number, to: number) => {
    const f = dateTime(from);
    const t = dateTime(to);
    search.setTimeRange({ from: f, to: t, raw: { from: f, to: t } });
  };

  const error = probe.error ?? series.error ?? groups.error;
  if (error) {
    return (
      <Alert severity="error" title="The service overview could not be loaded">
        {error}
      </Alert>
    );
  }
  if (!ready) {
    return null;
  }

  const chart = (kind: ApmChartKind, title: string, format: ApmValueFormat, pick: (p: TimePoint) => number | null, name: string, color: string, help?: string) => {
    const lines: ApmSeries[] = [{ name, color, points: current.map((p) => ({ time: p.time, value: pick(p) })) }];
    if (comparisonLabel) {
      lines.push({ name: comparisonLabel, color: theme.colors.text.disabled, dashed: true, points: before.map((p) => ({ time: p.time, value: pick(p) })) });
    }
    // Baseline deviation's expected range (off by default); the latency band is the average's, so only on the average.
    const bandMetric = BAND_METRIC[kind];
    if (showBand && bandMetric && (kind !== 'latency' || latencyAgg === 'avg')) {
      lines.push(...bandSeries(baseline.get(service), bandMetric, current.map((p) => p.time), theme.colors.text.secondary));
    }
    return (
      <ApmChart
        partialWarning
        data-testid={`apm-chart-${kind}`}
        title={title}
        series={lines}
        format={format}
        timeRange={timeRange}
        bucketMs={chartBucket * 1000}
        onBrush={onBrush}
        loading={pending(series)}
        annotations={kind === 'latency' ? latencyMarkers : storedMarkers}
        note={[help, sourceNote(series.source)].filter(Boolean).join(' ')}
        actions={<HandoffButtons scope={scope} kind={kind} />}
      />
    );
  };
  const latencyPick = (p: TimePoint) => (latencyAgg === 'p95' ? p.p95Ms : latencyAgg === 'p99' ? p.p99Ms : p.avgMs);
  const latencyName = LATENCY_AGGS.find((a) => a.value === latencyAgg)!.label!;

  return (
    <div className={styles.page} data-testid="apm-service-overview">
      <div className={styles.latencyBar}>
        <label className={styles.label} htmlFor="apm-latency-agg">
          Latency metric
        </label>
        <Combobox
          id="apm-latency-agg"
          width={22}
          value={latencyAgg}
          options={LATENCY_AGGS.map(({ value, label }) => ({ value, label }))}
          onChange={(o) => search.setApm({ [APM_URL.latencyAgg]: o.value === 'avg' ? undefined : o.value })}
        />
        <Checkbox
          label={BAND_LABEL}
          value={showBand}
          data-testid="apm-band-toggle"
          onChange={(e) => setShowBand(e.currentTarget.checked)}
        />
        <Checkbox
          label="Annotations"
          value={showAnnotations}
          data-testid="apm-annotations-toggle"
          onChange={(e) => setShowAnnotations(e.currentTarget.checked)}
        />
      </div>
      {showAnnotations && (
        <AnnotationsPanel service={service} environment={stored.environment} items={stored.items} onChanged={stored.reload} />
      )}
      <ApmChartGroup className={styles.charts}>
        {chart('latency', 'Latency', 'duration', latencyPick, latencyName, theme.visualization.getColorByName('blue'))}
        {chart('throughput', 'Throughput (tpm)', 'tpm', (p) => p.tpm, 'Throughput', theme.visualization.getColorByName('green'), THROUGHPUT_HELP)}
        {chart(
          'failureRate',
          'Failed transaction rate',
          'percent',
          (p) => p.failureRate,
          'Failed transaction rate (avg.)',
          theme.visualization.getColorByName('red'),
          FAILED_HELP
        )}
      </ApmChartGroup>
      {settings.logsOverviewCharts && <OverviewLogCharts service={service} />}
      <OverviewPanels service={service} comparisonSeconds={comparisonSeconds} />
      <TransactionsPanel
        groups={groups.data}
        loading={groups.loading}
        source={groups.source}
        spark={spark.data}
        previousSpark={previousSpark.data}
        comparisonSeconds={comparisonSeconds}
        latencyAgg={latencyAgg}
        transactionType={transactionType}
        service={service}
        scope={scope}
      />
      <InstancesPanel
        service={service}
        transactionType={transactionType}
        hasNonSmRoots={probe.data ?? false}
        latencyAgg={latencyAgg}
        latencyLabel={LATENCY_AGGS.find((a) => a.value === latencyAgg)!.column}
        scope={scope}
        onLoading={(l) => setLoading('instances', l)}
      />
    </div>
  );
}

function HandoffButtons({ scope, kind }: { scope: ApmScope; kind?: ApmChartKind }) {
  return (
    <>
      {kind && <IconButton name="chart-line" size="sm" tooltip="Edit in Visualize" onClick={() => go(visualizeChartUrl(scope, kind))} />}
      <IconButton name="compass" size="sm" tooltip="Open traces in Discover" onClick={() => go(discoverSpansUrl(scope))} />
    </>
  );
}

interface TransactionsProps {
  groups: TransactionGroup[] | undefined;
  loading: boolean;
  source: SpanSource | undefined;
  spark: Map<string, TimePoint[]> | undefined;
  /** Comparison: the previous period's sparkline points (dashed behind the current ones) and how far back it lies; 0 = off. */
  previousSpark?: Map<string, TimePoint[]> | undefined;
  comparisonSeconds: number;
  latencyAgg: LatencyAgg;
  transactionType: string;
  service: string;
  scope: ApmScope;
}

/** APM-OVR-08: transaction groups, impact desc, client-side name search, page size 5. */
function TransactionsPanel(p: TransactionsProps) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const location = useLocation();
  const [query, setQuery] = useState('');
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (p.groups ?? []).filter((g) => !q || g.name.toLowerCase().includes(q));
  }, [p.groups, query]);
  const latencyColumn = LATENCY_AGGS.find((a) => a.value === p.latencyAgg)!.column;
  const transactionsPath = `${APM_ROUTE}/services/${encodeURIComponent(p.service)}/transactions`;

  const columns = useMemo(() => {
    const series = (name: string, pick: (t: TimePoint) => number | null) => {
      const pts = p.spark?.get(name) ?? [];
      return { times: pts.map((t) => t.time), values: pts.map(pick) };
    };
    const metric = (
      text: string,
      s: { times: number[]; values: Array<number | null> },
      color: string,
      name: string,
      pick: (t: TimePoint) => number | null
    ) => (
      <div className={styles.metric}>
        <Spark
          times={s.times}
          values={s.values}
          color={color}
          width={SPARK_COMPACT_WIDTH}
          compare={compareSeries(p.previousSpark?.get(name), p.comparisonSeconds, pick)}
        />
        <span className={styles.metricText}>{text}</span>
      </div>
    );
    const latencyOf = (g: TransactionGroup) => (p.latencyAgg === 'p95' ? g.p95Ms : p.latencyAgg === 'p99' ? g.p99Ms : g.avgMs);
    return [
      {
        id: 'name',
        header: 'Name',
        sortType: 'string' as const,
        cell: ({ row }: { row: { original: TransactionGroup } }) => {
          const params = new URLSearchParams(location.search);
          params.set(APM_URL.transactionName, row.original.name);
          params.set(APM_URL.transactionType, p.transactionType);
          return (
            <Link className={styles.name} to={{ pathname: prefixRoute(`${transactionsPath}/view`), search: params.toString() }}>
              {row.original.name}
            </Link>
          );
        },
      },
      {
        id: 'avgMs',
        header: latencyColumn,
        sortType: numberSort((g) => latencyOf(g)),
        sortDescFirst: true,
        cell: ({ row }: { row: { original: TransactionGroup } }) =>
          metric(formatDuration(latencyOf(row.original)), series(row.original.name, (t) => t.avgMs), theme.visualization.getColorByName('blue'), row.original.name, (t) => t.avgMs),
      },
      {
        id: 'tpm',
        header: 'Throughput',
        sortType: numberSort((g) => g.tpm),
        sortDescFirst: true,
        cell: ({ row }: { row: { original: TransactionGroup } }) =>
          metric(formatThroughput(row.original.tpm), series(row.original.name, (t) => t.tpm), theme.visualization.getColorByName('green'), row.original.name, (t) => t.tpm),
      },
      {
        id: 'failureRate',
        header: 'Failed transaction rate',
        sortType: numberSort((g) => g.failureRate),
        sortDescFirst: true,
        cell: ({ row }: { row: { original: TransactionGroup } }) =>
          metric(formatRate(row.original.failureRate), series(row.original.name, (t) => t.failureRate), theme.visualization.getColorByName('red'), row.original.name, (t) => t.failureRate),
      },
      {
        id: 'impact',
        header: (
          <Tooltip content={IMPACT_HELP}>
            <span>Impact</span>
          </Tooltip>
        ),
        sortType: numberSort((g) => g.impact),
        sortDescFirst: true,
        cell: ({ row }: { row: { original: TransactionGroup } }) => (
          <div className={styles.impactTrack} aria-label={`Impact ${Math.round(row.original.impact)} of 100`}>
            <div className={styles.impactBar} style={{ width: `${Math.max(1, row.original.impact)}%` }} />
          </div>
        ),
      },
      {
        ...ROW_ACTIONS_COLUMN,
        cell: ({ row }: { row: { original: TransactionGroup } }) => (
          <RowActions
            target={{ kind: 'transaction', service: p.scope.service ?? '', name: row.original.name, transactionType: p.transactionType }}
          />
        ),
      },
    ];
  }, [p.spark, p.previousSpark, p.comparisonSeconds, p.latencyAgg, p.transactionType, p.scope, latencyColumn, transactionsPath, location.search, styles, theme]);

  return (
    <div className={styles.panel} data-testid="apm-transactions">
      <div className={styles.panelHeader}>
        <h3 className={styles.panelTitle}>Transactions</h3>
        {p.source && (
          <Tooltip content={sourceNote(p.source)}>
            <span className={styles.source}>{p.source === 'sm' ? 'spanmetrics' : 'raw spans'}</span>
          </Tooltip>
        )}
        <Link className={styles.viewAll} to={{ pathname: prefixRoute(transactionsPath), search: location.search }}>
          View transactions
        </Link>
      </div>
      <Input
        className={styles.search}
        placeholder="Search transactions by name"
        value={query}
        onChange={(e) => setQuery(e.currentTarget.value)}
        data-testid="apm-transactions-search"
      />
      <div className={p.loading ? styles.stale : undefined}>
        {p.groups && rows.length === 0 ? (
          <div className={styles.empty}>No transactions found</div>
        ) : (
          <InteractiveTable
            columns={columns}
            data={rows}
            getRowId={(g: TransactionGroup) => g.name}
            pageSize={TXN_PAGE_SIZE}
            initialSortBy={[{ id: 'impact', desc: true }]}
          />
        )}
      </div>
    </div>
  );
}

/** Same tab, without a page reload, like Observe's own hand-offs. */
function go(url: string) {
  locationService.push(url);
}

/** Sort nulls last whatever the direction (react-table flips the result for descending). */
function numberSort(pick: (g: TransactionGroup) => number | null) {
  return (a: { original: TransactionGroup }, b: { original: TransactionGroup }) => {
    const x = pick(a.original) ?? -Infinity;
    const y = pick(b.original) ?? -Infinity;
    return x === y ? 0 : x > y ? 1 : -1;
  };
}

function sourceNote(source: SpanSource | undefined): string {
  if (source === 'sm') {
    return 'From the collector’s spanmetrics (about a minute behind; percentiles interpolated from histogram buckets).';
  }
  if (source === 'raw') {
    return 'From raw spans: the filters use span fields spanmetrics do not have, the buckets are under a minute, or the service has root spans spanmetrics cannot see.';
  }
  return '';
}

const getStyles = (theme: GrafanaTheme2) => ({
  page: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(2)};
    padding-top: ${theme.spacing(1)};
  `,
  latencyBar: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
  `,
  label: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    margin: 0;
  `,
  charts: css`
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: ${theme.spacing(2)};
    @media (max-width: 1200px) {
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
  source: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  viewAll: css`
    margin-left: auto;
    color: ${theme.colors.text.link};
    &:hover {
      text-decoration: underline;
    }
  `,
  search: css`
    margin-bottom: ${theme.spacing(1)};
  `,
  name: css`
    color: ${theme.colors.text.link};
    font-weight: ${theme.typography.fontWeightMedium};
    &:hover {
      text-decoration: underline;
    }
  `,
  metric: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
  `,
  metricText: css`
    white-space: nowrap;
    min-width: 64px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  `,
  impactTrack: css`
    width: 72px;
    height: 8px;
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.background.secondary};
  `,
  impactBar: css`
    height: 100%;
    border-radius: ${theme.shape.radius.default};
    background: ${theme.visualization.getColorByName('blue')};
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
