/**
 * Table sparkline (Kibana's SparkPlot in APM tables): Grafana's own Sparkline, so it draws like a
 * Grafana table sparkline cell. Empty buckets are gaps, not zeros.
 */
import React, { useMemo } from 'react';
import { css } from '@emotion/css';
import { FieldColorModeId, FieldSparkline, FieldType } from '@grafana/data';
import { Sparkline, useTheme2 } from '@grafana/ui';

interface Props {
  times: number[];
  values: Array<number | null>;
  /** Series colour; defaults to the theme's primary text-ish blue used by Observe charts. */
  color?: string;
  width?: number;
  height?: number;
  /** Previous period (comparison), drawn dashed on the same scale; its times are already shifted onto this range. */
  compare?: { times: number[]; values: Array<number | null> };
}

export const SPARK_WIDTH = 96;
export const SPARK_HEIGHT = 24;
/** Narrower sparkline for tables with several metric columns, so they fit a 1280 px page without scrolling. */
export const SPARK_COMPACT_WIDTH = 72;

export function Spark({ times, values, color, width = SPARK_WIDTH, height = SPARK_HEIGHT, compare }: Props) {
  const theme = useTheme2();
  const fill = color ?? theme.visualization.getColorByName('blue');
  // Grafana's Sparkline reads each field's precomputed range (state.range), like the table panel
  // sets it before drawing a sparkline cell.
  const sparkline = useMemo<FieldSparkline>(
    () => ({
      x: { name: 'time', type: FieldType.time, values: times, config: {}, state: { range: rangeOf(times) } },
      y: {
        name: 'value',
        type: FieldType.number,
        values,
        config: { color: { mode: FieldColorModeId.Fixed, fixedColor: fill } },
        state: { range: rangeOf(values) },
      },
    }),
    [times, values, fill]
  );
  if (compare && compare.values.some((v) => v !== null)) {
    return <CompareSpark times={times} values={values} compare={compare} color={fill} width={width} height={height} />;
  }
  if (values.every((v) => v === null)) {
    return <span className={css({ display: 'inline-block', width, height })} />;
  }
  return (
    <Sparkline
      width={width}
      height={height}
      sparkline={sparkline}
      theme={theme}
      config={{ custom: { lineWidth: 1, fillOpacity: 16, spanNulls: false } }}
    />
  );
}

/** Min / max / delta of the non-null values; a flat series gets a delta of 1 so it draws mid-height. */
function rangeOf(values: Array<number | null>): { min: number; max: number; delta: number } {
  const nums = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (nums.length === 0) {
    return { min: 0, max: 1, delta: 1 };
  }
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  return { min, max, delta: max - min || 1 };
}

const COMPARE_COLOR = '#8e8e8e';
const COMPARE_DASH = '3 2';
const SPARK_PAD = 2;

interface CompareProps extends Required<Pick<Props, 'times' | 'values' | 'width' | 'height' | 'compare'>> {
  color: string;
}

/** Both series as plain SVG on one shared scale (Grafana's Sparkline draws a single series). */
function CompareSpark({ times, values, compare, color, width, height }: CompareProps) {
  const current = sparkPath({ times, values }, compare, width, height);
  return (
    <svg width={width} height={height} role="img" aria-label="Sparkline with the previous period">
      <path d={current.previous} fill="none" stroke={COMPARE_COLOR} strokeWidth={1} strokeDasharray={COMPARE_DASH} />
      <path d={current.main} fill="none" stroke={color} strokeWidth={1} />
    </svg>
  );
}

type Series = { times: number[]; values: Array<number | null> };

/** SVG path data of two series on a shared time and value scale; null values break the line. */
export function sparkPath(
  main: Series,
  previous: Series,
  width: number,
  height: number
): { main: string; previous: string } {
  const nums = [...main.values, ...previous.values].filter((v): v is number => v !== null && Number.isFinite(v));
  const times = [...main.times, ...previous.times];
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const t0 = Math.min(...times);
  const tSpan = Math.max(...times) - t0 || 1;
  const vSpan = max - min || 1;
  const x = (t: number) => SPARK_PAD + ((t - t0) / tSpan) * (width - 2 * SPARK_PAD);
  const y = (v: number) => height - SPARK_PAD - ((v - min) / vSpan) * (height - 2 * SPARK_PAD);
  const draw = (s: Series) => {
    let d = '';
    let pen = false;
    s.values.forEach((v, i) => {
      if (v === null || !Number.isFinite(v)) {
        pen = false;
        return;
      }
      d += `${pen ? 'L' : 'M'}${x(s.times[i]).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  return { main: draw(main), previous: draw(previous) };
}
