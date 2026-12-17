/**
 * An APM time-series panel (latency, throughput, failed rate...): Visualize's own XY chart, so APM
 * charts look, hover and brush-zoom exactly like Visualize's. A panel = title, optional source
 * note, actions (Edit in Visualize, Open in Discover), and the chart.
 */
import React, { createContext, useContext, useMemo, useState } from 'react';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2, TimeRange } from '@grafana/data';
import { Icon, Tooltip, useStyles2, useTheme2 } from '@grafana/ui';
import { LensResult } from '../../lens/compile';
import { CursorSync, XyChart } from '../../lens/render/XyChart';
import { MetricDim } from '../../lens/state';
import { ValueFormat } from '../../lens/metricOptions';

export type ApmValueFormat = 'duration' | 'tpm' | 'percent' | 'count' | 'bytes' | 'seconds' | 'number';

export interface ApmSeries {
  name: string;
  color: string;
  points: Array<{ time: number; value: number | null }>;
  /** Drawn dashed (the comparison period). */
  dashed?: boolean;
}

export interface ApmAnnotation {
  time: number;
  text: string;
  /** A range (stored annotations): the marker spans time..end. */
  end?: number;
  /** Theme colour name; default is the derived-marker green. */
  color?: string;
  /** Stored annotation id (keeps two markers with the same time and text apart). */
  id?: number;
}

interface Props {
  title: string;
  series: ApmSeries[];
  format: ApmValueFormat;
  timeRange: TimeRange;
  bucketMs: number;
  onBrush: (from: number, to: number) => void;
  /** Shown as an info icon next to the title (which table the numbers come from). */
  note?: string;
  /** Panel actions, right-aligned in the header (links into Visualize / Discover). */
  actions?: React.ReactNode;
  loading?: boolean;
  height?: number;
  /** Line (default), bars (counts, e.g. error occurrences) or stacked area (time-spent charts). */
  chartType?: 'line' | 'bar' | 'area';
  /** Vertical markers (deployments): drawn by Visualize's own annotation layer. */
  annotations?: ApmAnnotation[];
  /** Opt-in: the last bucket's tooltip warns that it is incomplete (APM-OVR-04); pass PARTIAL_BUCKET_NOTE. */
  partialWarning?: boolean;
  'data-testid'?: string;
}

/** Visualize's XY plot is never shorter than this (XyChart HEIGHT_MIN); smaller heights would overflow. */
const PLOT_MIN_HEIGHT = 200;
/** Room for the legend Visualize's XY chart appends under the plot: one row, two for many series. */
const LEGEND_ROW = 22;
const LEGEND_PAD = 6;
const ONE_ROW_SERIES = 4;
const LEGEND_MAX_ROWS = 2;
/** Tooltip warning on the last, still incomplete bucket (Kibana's "last bucket may be incomplete"). */
export const PARTIAL_BUCKET_NOTE = 'The last bucket is not complete yet: its value may still change.';
const ANNOTATION_COLOR = 'dark-green';

const FORMATS: Record<ApmValueFormat, ValueFormat> = {
  duration: { id: 'duration', durationUnit: 'ms' },
  // No unit on the axis: Visualize's Y gutter is a fixed 52 px ("1,000.0 tpm" is cut); the title says tpm.
  tpm: { id: 'custom', pattern: '0.0a' },
  count: { id: 'custom', pattern: '0,0' },
  percent: { id: 'percent', decimals: 1 },
  // Metrics tab (runtime dashboards): bytes (1024), a duration in seconds, a plain number.
  bytes: { id: 'bytes', decimals: 1 },
  seconds: { id: 'duration', durationUnit: 's' },
  number: { id: 'custom', pattern: '0,0.##' },
};

/** Charts inside share one hover cursor: the crosshair and tooltip follow across them (APM-OVR-04). */
export function ApmChartGroup({ className, children }: { className?: string; children: React.ReactNode }) {
  const [time, setTime] = useState<number | null>(null);
  const sync = useMemo(() => ({ time, onTime: setTime }), [time]);
  return (
    <CursorContext.Provider value={sync}>
      <div className={className}>{children}</div>
    </CursorContext.Provider>
  );
}

const CursorContext = createContext<CursorSync | undefined>(undefined);

export function ApmChart(p: Props) {
  const styles = useStyles2(getStyles);
  const cursorSync = useContext(CursorContext);
  const dashedSeries = useMemo(() => p.series.filter((s) => s.dashed).map((s) => s.name), [p.series]);
  const { result, metrics } = useMemo(() => toLensResult(withData(p.series), p.format), [p.series, p.format]);
  const theme = useTheme2();
  const layers = useMemo(
    () => ({
      lines: [],
      events: (p.annotations ?? []).map((a) => ({
        key: `${a.id ?? ''}-${a.time}-${a.text}`,
        time: a.time,
        end: a.end,
        text: a.text,
        color: theme.visualization.getColorByName(a.color ?? ANNOTATION_COLOR),
      })),
    }),
    [p.annotations, theme]
  );
  return (
    <div className={styles.panel} data-testid={p['data-testid']}>
      <div className={styles.header}>
        <h3 className={styles.title}>{p.title}</h3>
        {p.note && (
          <Tooltip content={p.note}>
            <Icon name="info-circle" size="sm" className={styles.info} aria-label={p.note} />
          </Tooltip>
        )}
        <div className={styles.actions}>{p.actions}</div>
      </div>
      <div className={p.loading ? styles.stale : undefined}>
        <div className={cx(styles.chart, css({ height: Math.max(PLOT_MIN_HEIGHT, p.height ?? 0) + legendSpace(p.series.length) }))}>
          {result.xs.length > 0 ? (
            <XyChart
              chartType={p.chartType ?? 'line'}
              result={result}
              metrics={metrics}
              bucketMs={p.bucketMs}
              onBrush={p.onBrush}
              layers={layers}
              cursorSync={cursorSync}
              dashedSeries={dashedSeries}
              partialLastNote={p.partialWarning ? PARTIAL_BUCKET_NOTE : undefined}
              timeRange={{ from: p.timeRange.from.valueOf(), to: p.timeRange.to.valueOf() }}
            />
          ) : (
            <div className={styles.empty}>{p.loading ? 'Loading…' : 'No data in this time range'}</div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Legend rows reserved under the plot; more rows scroll inside the legend (never over the next panel). */
function legendSpace(seriesCount: number): number {
  return (seriesCount > ONE_ROW_SERIES ? LEGEND_MAX_ROWS : 1) * LEGEND_ROW + LEGEND_PAD;
}

/** Series with at least one value: an empty comparison (no "Day before" data yet) gets no legend entry. */
export function withData(series: ApmSeries[]): ApmSeries[] {
  return series.filter((s) => s.points.some((pt) => pt.value !== null && Number.isFinite(pt.value)));
}

/** APM series -> the chart result Visualize draws: one metric per series (own colour and format). */
export function toLensResult(series: ApmSeries[], format: ApmValueFormat): { result: LensResult; metrics: MetricDim[] } {
  const xs = [...new Set(series.flatMap((s) => s.points.map((p) => p.time)))].sort((a, b) => a - b);
  const result: LensResult = {
    xs,
    xLabels: xs.map(String),
    xSynthetic: xs.map(() => false),
    xIsTime: true,
    series: series.map((s, i) => ({
      name: s.name,
      metricIndex: i,
      zeroFill: false,
      points: new Map(s.points.filter((p) => p.value !== null).map((p) => [p.time, p.value as number])),
    })),
    table: { columns: [], rows: [] },
  };
  const metrics = series.map(
    (s, i) => ({ kind: 'metric', id: `apm-${i}`, op: 'avg', name: s.name, color: s.color, format: FORMATS[format] }) as MetricDim
  );
  return { result, metrics };
}

const getStyles = (theme: GrafanaTheme2) => ({
  panel: css`
    display: flex;
    flex-direction: column;
    min-width: 0;
    padding: ${theme.spacing(1, 1.5)};
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.background.primary};
  `,
  header: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
    margin-bottom: ${theme.spacing(1)};
  `,
  title: css`
    margin: 0;
    font-size: ${theme.typography.h6.fontSize};
    font-weight: ${theme.typography.fontWeightMedium};
  `,
  info: css`
    color: ${theme.colors.text.secondary};
  `,
  actions: css`
    margin-left: auto;
    display: flex;
    gap: ${theme.spacing(0.5)};
  `,
  chart: css`
    position: relative;
    width: 100%;
    [aria-label='Legend'] {
      max-height: ${LEGEND_MAX_ROWS * LEGEND_ROW}px;
      overflow-y: auto;
    }
  `,
  stale: css`
    opacity: 0.6;
    transition: opacity 0.2s;
  `,
  empty: css`
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
    color: ${theme.colors.text.secondary};
  `,
});
