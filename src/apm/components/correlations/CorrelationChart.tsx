/**
 * The chart above the correlation tables (APM-LIC-06/07): the group's latency distribution on the
 * same log-spaced bins and log count axis as the Latency distribution card, the `95p` marker, the
 * failed series (failure tab) and the overlay of the selected correlation's latency histogram.
 * The overlay is an outline with a faint fill: when a correlation covers every failure its bars
 * equal the failed ones, and a solid overlay would hide the failed series.
 * Custom SVG for the same reason as LatencyDistribution (log latency bins have no Grafana panel).
 */
import React, { useEffect, useRef, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { useStyles2, useTheme2 } from '@grafana/ui';
import { LatencyDistribution } from '../../contracts/transaction';
import { formatDuration } from '../../format';
import { logY, niceMax, positionOfMs } from '../distributionScale';

export interface Overlay {
  label: string;
  /** Transactions per distribution bin. */
  counts: number[];
}

interface Props {
  data: LatencyDistribution | undefined;
  loading: boolean;
  showFailed: boolean;
  overlay?: Overlay;
}

const HEIGHT = 200;
const MARGIN = { left: 44, right: 10, top: 14, bottom: 26 };
const X_TICKS = 6;
const DEFAULT_WIDTH = 600;

export function CorrelationChart({ data, loading, showFailed, overlay }: Props) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const wrapRef = useRef<HTMLDivElement>(null);
  const width = useWidth(wrapRef);
  const bins = data?.bins ?? [];
  const plotW = Math.max(10, width - MARGIN.left - MARGIN.right);
  const plotH = HEIGHT - MARGIN.top - MARGIN.bottom;
  const maxCount = Math.max(1, ...bins.map((b) => b.count), ...(overlay?.counts ?? []));
  const xOf = (pos: number) => MARGIN.left + (pos / Math.max(1, bins.length)) * plotW;
  const yOf = (count: number) => MARGIN.top + plotH * (1 - logY(count, maxCount));
  const barW = Math.max(1, plotW / Math.max(1, bins.length) - 0.5);
  const top = niceMax(maxCount);
  const yTicks = Array.from({ length: Math.round(Math.log10(top)) + 1 }, (_, i) => Math.pow(10, i));
  const xTicks = bins.length === 0 ? [] : Array.from({ length: X_TICKS }, (_, i) => Math.round((i / (X_TICKS - 1)) * (bins.length - 1)));
  const blue = theme.visualization.getColorByName('blue');
  const red = theme.visualization.getColorByName('red');
  const orange = theme.visualization.getColorByName('orange');

  if (data && data.total === 0) {
    return (
      <div className={styles.empty} data-testid="apm-correlation-chart">
        No data to display
      </div>
    );
  }
  return (
    <div ref={wrapRef} className={loading ? styles.stale : undefined} data-testid="apm-correlation-chart">
      <svg width="100%" height={HEIGHT} role="img" aria-label="Latency distribution of the correlation">
        {yTicks.map((t) => (
          <g key={t}>
            <line x1={MARGIN.left} x2={MARGIN.left + plotW} y1={yOf(t)} y2={yOf(t)} stroke={theme.colors.border.weak} />
            <text x={MARGIN.left - 6} y={yOf(t) + 4} textAnchor="end" className={styles.tick}>
              {t.toLocaleString('en-US')}
            </text>
          </g>
        ))}
        {bins.map((b, i) => (
          <g key={i}>
            {b.count > 0 && <rect x={xOf(i)} width={barW} y={yOf(b.count)} height={yOf(0) - yOf(b.count)} fill={blue} opacity={0.6} />}
            {showFailed && b.failed > 0 && <rect x={xOf(i)} width={barW} y={yOf(b.failed)} height={yOf(0) - yOf(b.failed)} fill={red} opacity={0.75} />}
            {overlay && (overlay.counts[i] ?? 0) > 0 && (
              <rect data-testid="apm-correlation-overlay" x={xOf(i)} width={barW} y={yOf(overlay.counts[i])} height={yOf(0) - yOf(overlay.counts[i])} fill={orange} fillOpacity={0.2} stroke={orange} strokeWidth={1.5} />
            )}
          </g>
        ))}
        {xTicks.map((i) => (
          <text key={i} x={xOf(i + 0.5)} y={HEIGHT - 8} textAnchor="middle" className={styles.tick}>
            {formatDuration(bins[i].fromMs)}
          </text>
        ))}
        {data && (
          <g>
            <line
              x1={xOf(positionOfMs(bins, data.p95Ms))}
              x2={xOf(positionOfMs(bins, data.p95Ms))}
              y1={MARGIN.top}
              y2={MARGIN.top + plotH}
              stroke={theme.colors.text.primary}
              strokeWidth={1.5}
              strokeDasharray="4 3"
            />
            <text x={xOf(positionOfMs(bins, data.p95Ms)) + 3} y={MARGIN.top + 10} className={styles.tick} fill={theme.colors.text.primary}>
              95p
            </text>
          </g>
        )}
      </svg>
      <div className={styles.keys}>
        <Key color={blue} label="All transactions" />
        {showFailed && <Key color={red} label="Failed transactions" />}
        {overlay && <Key color={orange} label={overlay.label} testId="apm-correlation-overlay-label" />}
      </div>
    </div>
  );
}

function Key({ color, label, testId }: { color: string; label: string; testId?: string }) {
  const styles = useStyles2(getStyles);
  return (
    <span data-testid={testId}>
      <i className={styles.swatch} style={{ background: color }} />
      {label}
    </span>
  );
}

function useWidth(ref: React.RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

const getStyles = (theme: GrafanaTheme2) => ({
  tick: css`
    fill: ${theme.colors.text.secondary};
    font-size: 10px;
  `,
  keys: css`
    display: flex;
    flex-wrap: wrap;
    gap: ${theme.spacing(2)};
    font-size: ${theme.typography.bodySmall.fontSize};
    color: ${theme.colors.text.secondary};
  `,
  swatch: css`
    display: inline-block;
    width: 10px;
    height: 10px;
    margin-right: ${theme.spacing(0.5)};
    border-radius: 2px;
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
