/**
 * Latency, Throughput and Failed transaction rate charts (APM-TXN-02..04) for a service's transactions
 * of one type, optionally one transaction group (the detail page). Each chart brush-zooms the shared
 * range and hands off to Visualize / Discover.
 */
import React, { useEffect, useMemo } from 'react';
import { css } from '@emotion/css';
import { dateTime, GrafanaTheme2, SelectableValue } from '@grafana/data';
import { Combobox, useStyles2, useTheme2 } from '@grafana/ui';
import { useApm } from '../ApmContext';
import { APM_URL } from '../constants';
import { serviceTimeseriesQuery, TimePoint } from '../contracts/serviceOverview';
import { pending, useContract } from '../contracts/useContract';
import { ApmChartKind, ApmScope } from '../handoff';
import { bucketSeconds, CHART_BUCKETS, rangeSecondsOf } from '../sql/buckets';
import { SpanSource } from '../sql/source';
import { COMPARISONS, shiftRange } from '../pages/ServicePage';
import { ApmChart, ApmChartGroup, ApmSeries, ApmValueFormat } from './ApmChart';
import { useDeployments } from './useDeployments';
import { HandoffButtons } from './HandoffButtons';

export type LatencyAgg = 'avg' | 'p95' | 'p99';

export const LATENCY_AGGS: Array<SelectableValue<LatencyAgg> & { value: LatencyAgg; column: string }> = [
  { value: 'avg', label: 'Average', column: 'Latency (avg.)' },
  { value: 'p95', label: '95th percentile', column: 'Latency (95th)' },
  { value: 'p99', label: '99th percentile', column: 'Latency (99th)' },
];

const THROUGHPUT_HELP = 'Throughput is measured in transactions per minute (tpm).';
const FAILED_HELP =
  'The percentage of failed transactions: spans with status Error. HTTP 4xx responses are failures only when the instrumentation marks them as errors.';

interface Props {
  service: string;
  transactionType: string;
  transactionName?: string;
  comparisonSeconds: number;
  hasNonSmRoots: boolean;
  /** Reports the charts' loading state to the page. */
  onLoading?: (loading: boolean) => void;
}

export function latencyAggOf(value: string | undefined): LatencyAgg {
  return (LATENCY_AGGS.find((a) => a.value === value) ?? LATENCY_AGGS[0]).value;
}

export function TransactionCharts({ service, transactionType, transactionName, comparisonSeconds, hasNonSmRoots, onLoading }: Props) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const { config, view, database, conditions, search, refreshNonce } = useApm();
  const { timeRange } = search;
  const chartBucket = bucketSeconds(rangeSecondsOf(timeRange), CHART_BUCKETS);
  const latencyAgg = latencyAggOf(search.get(APM_URL.latencyAgg));
  const input = { database, tracesTable: config.logsTable, service, transactionType, transactionName, conditions, hasNonSmRoots, bucketSeconds: chartBucket };

  const series = useContract(serviceTimeseriesQuery(input), config.datasourceUid, timeRange, refreshNonce);
  const deployments = useDeployments(service);
  const comparisonRange = useMemo(() => shiftRange(timeRange, comparisonSeconds), [timeRange, comparisonSeconds]);
  const previous = useContract(
    comparisonSeconds > 0 ? serviceTimeseriesQuery(input) : null,
    config.datasourceUid,
    comparisonRange,
    refreshNonce
  );
  const loading = series.loading || previous.loading;
  useEffect(() => onLoading?.(loading), [loading, onLoading]);

  const scope: ApmScope = { view, search: search.search, filters: search.filters, timeRange, service, transactionName, transactionsOnly: true };
  const comparisonLabel = COMPARISONS.find((c) => c.seconds === comparisonSeconds && c.seconds > 0)?.label;
  const current = series.data ?? [];
  const before = comparisonSeconds > 0 ? (previous.data ?? []).map((p) => ({ ...p, time: p.time + comparisonSeconds * 1000 })) : [];
  const onBrush = (from: number, to: number) => {
    const f = dateTime(from);
    const t = dateTime(to);
    search.setTimeRange({ from: f, to: t, raw: { from: f, to: t } });
  };
  const latencyPick = (p: TimePoint) => (latencyAgg === 'p95' ? p.p95Ms : latencyAgg === 'p99' ? p.p99Ms : p.avgMs);
  const latencyName = LATENCY_AGGS.find((a) => a.value === latencyAgg)!.label!;

  const chart = (kind: ApmChartKind, title: string, format: ApmValueFormat, pick: (p: TimePoint) => number | null, name: string, color: string, help?: string) => {
    const lines: ApmSeries[] = [{ name, color, points: current.map((p) => ({ time: p.time, value: pick(p) })) }];
    if (comparisonLabel) {
      lines.push({ name: comparisonLabel, color: theme.colors.text.disabled, dashed: true, points: before.map((p) => ({ time: p.time, value: pick(p) })) });
    }
    return (
      <ApmChart
        data-testid={`apm-chart-${kind}`}
        title={title}
        series={lines}
        format={format}
        timeRange={timeRange}
        bucketMs={chartBucket * 1000}
        onBrush={onBrush}
        loading={pending(series)}
        annotations={kind === 'latency' ? deployments : undefined}
        partialWarning
        note={[help, sourceNote(series.source)].filter(Boolean).join(' ')}
        actions={<HandoffButtons scope={scope} kind={kind} />}
      />
    );
  };

  return (
    <div className={styles.wrap}>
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
      </div>
      <ApmChartGroup className={styles.charts}>
        {chart('latency', 'Latency', 'duration', latencyPick, latencyName, theme.visualization.getColorByName('blue'))}
        {chart('throughput', 'Throughput (tpm)', 'tpm', (p) => p.tpm, 'Throughput', theme.visualization.getColorByName('green'), THROUGHPUT_HELP)}
        {chart('failureRate', 'Failed transaction rate', 'percent', (p) => p.failureRate, 'Failed transaction rate (avg.)', theme.visualization.getColorByName('red'), FAILED_HELP)}
      </ApmChartGroup>
    </div>
  );
}

export function sourceNote(source: SpanSource | undefined): string {
  if (source === 'sm') {
    return 'From the collector spanmetrics (about a minute behind; percentiles interpolated from histogram buckets).';
  }
  if (source === 'raw') {
    return 'From raw spans: the filters use span fields spanmetrics do not have, the buckets are under a minute, or the service has root spans spanmetrics cannot see.';
  }
  return '';
}

const getStyles = (theme: GrafanaTheme2) => ({
  wrap: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(1)};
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
});
