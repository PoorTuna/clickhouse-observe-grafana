/**
 * Latency, throughput and failed-rate charts of one dependency, or of one of its operations
 * (DC-DEP-07, APM-DEPMAP-03/05), with the comparison overlay. A brush on a chart zooms the range.
 */
import React, { useEffect, useMemo } from 'react';
import { css } from '@emotion/css';
import { dateTime, GrafanaTheme2 } from '@grafana/data';
import { IconButton, useStyles2, useTheme2 } from '@grafana/ui';
import { locationService } from '@grafana/runtime';
import { useApm } from '../ApmContext';
import { dependencySeriesQuery, mergeSeries, SeriesPoint } from '../contracts/dependencies';
import { pending, useContract } from '../contracts/useContract';
import { dependencyDiscoverUrl } from '../dependencyHandoff';
import { ApmScope } from '../handoff';
import { COMPARISONS, comparisonOf, shiftRange } from '../pages/ServicePage';
import { bucketSeconds, CHART_BUCKETS, rangeSecondsOf } from '../sql/buckets';
import { APM_URL } from '../constants';
import { ApmChart, ApmSeries, ApmValueFormat } from './ApmChart';

interface Props {
  /** The raw destination. */
  name: string;
  /** Limit to one operation. */
  spanName?: string;
  /** Loading key for the shell's progress bar. */
  loadingKey: string;
}

const SOURCE_NOTE = 'From raw spans (client and producer spans named by their destination).';

export function DependencyCharts({ name, spanName, loadingKey }: Props) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const { config, view, database, conditions, search, refreshNonce, setLoading } = useApm();
  const { timeRange } = search;
  const bucket = bucketSeconds(rangeSecondsOf(timeRange), CHART_BUCKETS);
  const comparison = comparisonOf(search.get(APM_URL.comparison), timeRange);
  const comparisonLabel = COMPARISONS.find((c) => c.seconds === comparison.seconds && c.seconds > 0)?.label;
  const query = dependencySeriesQuery({
    database,
    tracesTable: config.logsTable,
    conditions,
    bucketSeconds: bucket,
    by: 'dependency',
    scope: { destinations: [name], spanName, aliases: true },
  });
  const current = useContract(query, config.datasourceUid, timeRange, refreshNonce);
  const comparisonRange = useMemo(() => shiftRange(timeRange, comparison.seconds), [timeRange, comparison.seconds]);
  const previous = useContract(comparison.seconds > 0 ? query : null, config.datasourceUid, comparisonRange, refreshNonce);
  useEffect(() => setLoading(loadingKey, current.loading || previous.loading), [current.loading, previous.loading, loadingKey, setLoading]);
  useEffect(() => () => setLoading(loadingKey, false), [loadingKey, setLoading]);

  // The name may be a map / service graph alias: every destination it matched folds into one series.
  const points = foldSeries(current.data, name);
  const before = foldSeries(previous.data, name).map((p) => ({ ...p, time: p.time + comparison.seconds * 1000 }));
  const scope: ApmScope = { view, search: search.search, filters: search.filters, timeRange };
  const onBrush = (from: number, to: number) => {
    const f = dateTime(from);
    const t = dateTime(to);
    search.setTimeRange({ from: f, to: t, raw: { from: f, to: t } });
  };
  const minutes = bucket / 60;
  const chart = (id: string, title: string, format: ApmValueFormat, color: string, pick: (p: SeriesPoint) => number | null) => {
    const lines: ApmSeries[] = [{ name: title, color, points: points.map((p) => ({ time: p.time, value: pick(p) })) }];
    if (comparisonLabel) {
      lines.push({
        name: comparisonLabel,
        color: theme.colors.text.disabled,
        points: before.map((p) => ({ time: p.time, value: pick(p) })),
      });
    }
    return (
      <ApmChart
        partialWarning
        data-testid={`apm-dep-chart-${id}`}
        title={title}
        series={lines}
        format={format}
        timeRange={timeRange}
        bucketMs={bucket * 1000}
        onBrush={onBrush}
        loading={pending(current)}
        note={SOURCE_NOTE}
        actions={
          <IconButton
            name="compass"
            size="sm"
            tooltip="Open the exit spans in Discover"
            onClick={() => locationService.push(dependencyDiscoverUrl(scope, name, spanName))}
          />
        }
      />
    );
  };
  return (
    <div className={styles.charts}>
      {chart('latency', 'Latency', 'duration', theme.visualization.getColorByName('blue'), (p) => (p.calls > 0 ? p.totalMs / p.calls : null))}
      {chart('throughput', 'Throughput (tpm)', 'tpm', theme.visualization.getColorByName('green'), (p) => p.calls / minutes)}
      {chart('failureRate', 'Failed transaction rate', 'percent', theme.visualization.getColorByName('red'), (p) =>
        p.calls > 0 ? p.failures / p.calls : null
      )}
    </div>
  );
}

function foldSeries(series: Map<string, SeriesPoint[]> | undefined, name: string): SeriesPoint[] {
  return series ? (mergeSeries(series, () => name).get(name) ?? []) : [];
}

const getStyles = (theme: GrafanaTheme2) => ({
  charts: css`
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
    gap: ${theme.spacing(2)};
  `,
});
