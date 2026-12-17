/**
 * Latency distribution of one operation (APM-DEPMAP-05, DC-DEP-11): spans per log-scale latency
 * bucket (all spans, failed spans on top), the 95th percentile marker and a click-and-drag range
 * selection that filters the trace samples. The count axis is logarithmic, as in Kibana.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { useStyles2, useTheme2 } from '@grafana/ui';
import { Distribution } from '../contracts/dependencyDetail';
import { formatDuration } from '../format';

export interface LatencySelection {
  fromMs: number;
  toMs: number;
}

interface Props {
  distribution: Distribution;
  selection: LatencySelection | undefined;
  onSelect: (selection: LatencySelection | undefined) => void;
}

/** Used until the container is measured. */
const DEFAULT_WIDTH = 600;
const HEIGHT = 140;
const PAD = { left: 36, right: 8, top: 8, bottom: 22 };
/** A drag shorter than this many pixels is a click (clears the selection). */
const MIN_DRAG_PX = 3;
const X_TICKS = 5;

export function OperationLatencyDistribution({ distribution, selection, onSelect }: Props) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const svgRef = useRef<SVGSVGElement>(null);
  const [wrap, width] = useWidth();
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const { buckets, p95Ms } = distribution;
  const plotWidth = width - PAD.left - PAD.right;
  const plotHeight = HEIGHT - PAD.top - PAD.bottom;
  const first = buckets[0]?.fromMs ?? 0;
  const last = buckets[buckets.length - 1]?.toMs ?? 1;
  // The buckets are uniform on a log scale: x is linear in log(latency).
  const logFirst = Math.log10(Math.max(first, 1e-6));
  const logSpan = Math.max(Math.log10(Math.max(last, 1e-6)) - logFirst, 1e-6);
  const xOf = (ms: number) => PAD.left + ((Math.log10(Math.max(ms, 1e-6)) - logFirst) / logSpan) * plotWidth;
  const msOfX = (x: number) => 10 ** (logFirst + ((x - PAD.left) / plotWidth) * logSpan);
  const maxLog = useMemo(() => Math.log10(Math.max(1, ...buckets.map((b) => b.all)) + 1), [buckets]);
  const barY = (n: number) => PAD.top + plotHeight * (1 - Math.log10(n + 1) / maxLog);

  const localX = (e: React.PointerEvent) => {
    const rect = svgRef.current!.getBoundingClientRect();
    return ((e.clientX - rect.left) / rect.width) * width;
  };
  const onDown = (e: React.PointerEvent) => {
    svgRef.current?.setPointerCapture(e.pointerId);
    const x = localX(e);
    setDrag({ from: x, to: x });
  };
  const onMove = (e: React.PointerEvent) => drag && setDrag({ ...drag, to: localX(e) });
  const onUp = () => {
    if (!drag) {
      return;
    }
    const [a, b] = [Math.min(drag.from, drag.to), Math.max(drag.from, drag.to)];
    setDrag(null);
    onSelect(b - a < MIN_DRAG_PX ? undefined : { fromMs: msOfX(Math.max(a, PAD.left)), toMs: msOfX(Math.min(b, width - PAD.right)) });
  };

  const shown = drag
    ? { from: Math.min(drag.from, drag.to), to: Math.max(drag.from, drag.to) }
    : selection
      ? { from: xOf(selection.fromMs), to: xOf(selection.toMs) }
      : null;
  const ticks = Array.from({ length: X_TICKS }, (_, i) => first * (last / first) ** (i / (X_TICKS - 1)));
  const barWidth = buckets.length > 0 ? plotWidth / buckets.length : 0;

  return (
    <div className={styles.wrap} ref={wrap}>
      <svg
        ref={svgRef}
        className={styles.svg}
        viewBox={`0 0 ${width} ${HEIGHT}`}
        role="img"
        aria-label="Latency distribution. Click and drag to select a range."
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        data-testid="apm-latency-distribution"
      >
        {buckets.map((b, i) => {
          const x = PAD.left + i * barWidth;
          return (
            <g key={b.fromMs}>
              <rect
                x={x}
                y={barY(b.all)}
                width={Math.max(barWidth - 1, 1)}
                height={PAD.top + plotHeight - barY(b.all)}
                fill={theme.visualization.getColorByName('blue')}
                opacity={0.7}
              >
                <title>{`${formatDuration(b.fromMs)} - ${formatDuration(b.toMs)}: ${b.all} spans, ${b.failed} failed`}</title>
              </rect>
              {b.failed > 0 && (
                <rect
                  x={x}
                  y={barY(b.failed)}
                  width={Math.max(barWidth - 1, 1)}
                  height={PAD.top + plotHeight - barY(b.failed)}
                  fill={theme.visualization.getColorByName('red')}
                  opacity={0.85}
                />
              )}
            </g>
          );
        })}
        <line x1={PAD.left} x2={width - PAD.right} y1={PAD.top + plotHeight} y2={PAD.top + plotHeight} stroke={theme.colors.border.medium} />
        {ticks.map((t) => (
          <text key={t} x={xOf(t)} y={HEIGHT - 6} textAnchor="middle" fontSize={10} fill={theme.colors.text.secondary}>
            {formatDuration(t)}
          </text>
        ))}
        {[1, 10, 100, 1000, 10000, 100000]
          .filter((n) => Math.log10(n + 1) <= maxLog)
          .map((n) => (
            <text key={n} x={PAD.left - 4} y={barY(n) + 3} textAnchor="end" fontSize={10} fill={theme.colors.text.secondary}>
              {n.toLocaleString('en-US')}
            </text>
          ))}
        {p95Ms !== null && (
          <g>
            <line x1={xOf(p95Ms)} x2={xOf(p95Ms)} y1={PAD.top} y2={PAD.top + plotHeight} stroke={theme.colors.text.primary} strokeDasharray="3 3" />
            <text x={xOf(p95Ms) + 3} y={PAD.top + 9} fontSize={10} fill={theme.colors.text.primary}>
              95p
            </text>
          </g>
        )}
        {shown && (
          <rect
            x={shown.from}
            y={PAD.top}
            width={shown.to - shown.from}
            height={plotHeight}
            fill={theme.colors.text.primary}
            fillOpacity={0.2}
            stroke={theme.colors.text.primary}
            strokeWidth={1}
            pointerEvents="none"
            data-testid="apm-latency-selection-overlay"
          />
        )}
      </svg>
      <div className={styles.legend}>
        <span className={styles.all}>All spans</span>
        <span className={styles.failed}>Failed spans</span>
        {selection && (
          <span data-testid="apm-latency-selection">
            Selection: {formatDuration(selection.fromMs)} - {formatDuration(selection.toMs)}
          </span>
        )}
      </div>
    </div>
  );
}

/** The container's width, tracked with a ResizeObserver; the chart draws at that width so it fills the card. */
function useWidth(): [(el: HTMLDivElement | null) => void, number] {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  useEffect(() => {
    if (!el) {
      return undefined;
    }
    const obs = new ResizeObserver(() => el.clientWidth > 0 && setWidth(el.clientWidth));
    obs.observe(el);
    return () => obs.disconnect();
  }, [el]);
  return [setEl, width];
}

const getStyles = (theme: GrafanaTheme2) => ({
  wrap: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(0.5)};
  `,
  svg: css`
    width: 100%;
    height: auto;
    cursor: crosshair;
    touch-action: none;
    user-select: none;
  `,
  legend: css`
    display: flex;
    gap: ${theme.spacing(2)};
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  all: css`
    &::before {
      content: '';
      display: inline-block;
      width: 10px;
      height: 10px;
      margin-right: ${theme.spacing(0.5)};
      background: ${theme.visualization.getColorByName('blue')};
    }
  `,
  failed: css`
    &::before {
      content: '';
      display: inline-block;
      width: 10px;
      height: 10px;
      margin-right: ${theme.spacing(0.5)};
      background: ${theme.visualization.getColorByName('red')};
    }
  `,
});
