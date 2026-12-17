/**
 * One Metrics tab chart: runs the panel's series query and draws it with ApmChart (Visualize's own
 * XY chart), with the hand-off buttons into Visualize and Discover (APM-MET-06, 18).
 */
import React, { useMemo } from 'react';
import { css } from '@emotion/css';
import { dateTime, GrafanaTheme2 } from '@grafana/data';
import { locationService } from '@grafana/runtime';
import { Badge, IconButton, Spinner, useStyles2, useTheme2 } from '@grafana/ui';
import { useApm } from '../ApmContext';
import { panelQuery, PanelSeries } from '../contracts/metrics';
import { useContract } from '../contracts/useContract';
import { ESTIMATED_NOTE, isEstimated, PanelDef } from '../metrics/panels';
import { discoverMetricUrl, FIDELITY_NOTE, MetricsHandoffScope, missingViewHint, visualizeMetricUrl } from '../metrics/handoff';
import { MAX_SPLIT_INSTANCES, MetricsScope } from '../sql/metrics';
import { ApmChart, ApmSeries } from './ApmChart';

/** Most series a panel draws (APM-MET-06). */
export const MAX_SERIES = 10;
const SOURCE_NOTE = 'From the exporter metric tables (otel_metrics_*).';

interface Props {
  def: PanelDef;
  scope: MetricsScope;
  handoff: MetricsHandoffScope;
  height?: number;
}

export function MetricPanel({ def, scope, handoff, height }: Props) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const { config, search, refreshNonce } = useApm();
  const { timeRange } = search;
  const res = useContract(panelQuery(scope, def), config.datasourceUid, timeRange, refreshNonce);
  const palette = theme.visualization.palette;
  const series: ApmSeries[] = useMemo(
    () => toApmSeries(res.data ?? [], (i) => theme.visualization.getColorByName(palette[i % palette.length])),
    [res.data, palette, theme]
  );
  // The first request has not started on the first render: no data and no error yet still means loading.
  const pending = res.data === undefined && !res.error;
  const extra = (res.data?.length ?? 0) - series.length;
  const visualize = visualizeMetricUrl(handoff, def.series);
  const discover = discoverMetricUrl(handoff, def.series);
  const hint = missingViewHint(def.series[0].table);
  const onBrush = (from: number, to: number) => {
    const f = dateTime(from);
    const t = dateTime(to);
    search.setTimeRange({ from: f, to: t, raw: { from: f, to: t } });
  };

  return (
    <div data-testid={`apm-metric-${def.id}`} className={styles.wrap}>
      <ApmChart
        partialWarning
        title={def.title}
        series={series}
        format={def.format}
        chartType={def.chartType}
        timeRange={timeRange}
        bucketMs={scope.bucketSeconds * 1000}
        onBrush={onBrush}
        loading={res.loading || pending}
        height={height}
        note={`${def.note} ${SOURCE_NOTE}`}
        actions={
          <>
            {isEstimated(def) && <Badge text="estimated" color="orange" tooltip={ESTIMATED_NOTE} data-testid="apm-metric-estimated" />}
            <IconButton
              name="chart-line"
              size="sm"
              tooltip={visualize ? `Edit in Visualize. ${FIDELITY_NOTE[visualize.fidelity]}` : hint}
              disabled={!visualize}
              onClick={() => visualize && locationService.push(visualize.url)}
            />
            <IconButton
              name="compass"
              size="sm"
              tooltip={discover ? 'Explore the points in Discover' : hint}
              disabled={!discover}
              onClick={() => discover && locationService.push(discover)}
            />
          </>
        }
      />
      {pending && <Spinner className={styles.spinner} aria-label="Loading" />}
      {res.error && <div className={styles.error}>{res.error}</div>}
      {extra > 0 && <div className={styles.footer}>{`+${extra} more series not drawn`}</div>}
      {scope.split && scope.instances.length >= MAX_SPLIT_INSTANCES && (
        <div className={styles.footer}>{`Showing ${MAX_SPLIT_INSTANCES} instances. Select instances to narrow.`}</div>
      )}
    </div>
  );
}

/** Series of the query as chart lines: largest series first, at most MAX_SERIES. */
export function toApmSeries(data: PanelSeries[], color: (i: number) => string): ApmSeries[] {
  return [...data]
    .sort((a, b) => peak(b) - peak(a))
    .slice(0, MAX_SERIES)
    .map((s, i) => ({ name: s.key, color: color(i), points: s.points }));
}

function peak(s: PanelSeries): number {
  return s.points.reduce((m, p) => Math.max(m, p.value ?? 0), 0);
}

const getStyles = (theme: GrafanaTheme2) => ({
  wrap: css`
    position: relative;
    min-width: 0;
    /* The chart legend draws below the panel border. */
    margin-bottom: ${theme.spacing(3)};
  `,
  spinner: css`
    position: absolute;
    top: 50%;
    left: 50%;
  `,
  error: css`
    color: ${theme.colors.error.text};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  footer: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
});
