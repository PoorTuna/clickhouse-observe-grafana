/**
 * Log volume by normalised level as stacked bars (APM-LOGS-02), and the error-log line of the
 * overview (APM-LOGS-12). Shared by the service Logs tab and the service overview.
 */
import React, { useMemo } from 'react';
import { dateTime } from '@grafana/data';
import { useTheme2 } from '@grafana/ui';
import { useApm } from '../ApmContext';
import { LevelPoint, LOG_LEVELS, LogLevel } from '../contracts/logs';
import { ApmChart, ApmSeries } from './ApmChart';

/** Grafana's log-level colours (as the Logs panel draws them). */
const LEVEL_COLORS: Record<LogLevel, string> = {
  fatal: 'purple',
  error: 'red',
  warn: 'yellow',
  info: 'green',
  debug: 'blue',
  trace: 'light-blue',
  unknown: 'gray',
};

interface Props {
  points?: LevelPoint[];
  loading: boolean;
  bucketSeconds: number;
  title?: string;
  /** 'errors' draws one line of error + fatal logs instead of stacked levels. */
  kind?: 'levels' | 'errors';
  actions?: React.ReactNode;
}

export function LogVolumeChart({ points, loading, bucketSeconds: bucket, title, kind = 'levels', actions }: Props) {
  const theme = useTheme2();
  const { search } = useApm();
  const series = useMemo<ApmSeries[]>(() => {
    if (kind === 'errors') {
      return [{ name: 'Error logs', color: theme.visualization.getColorByName(LEVEL_COLORS.error), points: errorPoints(points ?? []) }];
    }
    const byLevel = new Map<LogLevel, Array<{ time: number; value: number }>>();
    for (const p of points ?? []) {
      byLevel.set(p.level, [...(byLevel.get(p.level) ?? []), { time: p.time, value: p.count }]);
    }
    return LOG_LEVELS.filter((l) => byLevel.has(l)).map((l) => ({
      name: l,
      color: theme.visualization.getColorByName(LEVEL_COLORS[l]),
      points: byLevel.get(l)!,
    }));
  }, [points, theme, kind]);
  return (
    <ApmChart
      partialWarning
      data-testid={kind === 'errors' ? 'apm-logs-errors-chart' : 'apm-logs-volume'}
      title={title ?? (kind === 'errors' ? 'Error logs' : 'Log volume')}
      note={
        kind === 'errors'
          ? 'Logs at level error or fatal per bucket.'
          : 'Logs per bucket by level: the OTel severity number, or the severity text when the SDK sends none.'
      }
      chartType={kind === 'errors' ? 'line' : 'bar'}
      series={series}
      format="count"
      timeRange={search.timeRange}
      bucketMs={bucket * 1000}
      loading={loading}
      actions={actions}
      onBrush={(from, to) => {
        const f = dateTime(from);
        const t = dateTime(to);
        search.setTimeRange({ from: f, to: t, raw: { from: f, to: t } });
      }}
    />
  );
}

/** Error + fatal logs summed per bucket. */
export function errorPoints(points: LevelPoint[]): Array<{ time: number; value: number }> {
  const byTime = new Map<number, number>();
  for (const p of points) {
    if (p.level === 'error' || p.level === 'fatal') {
      byTime.set(p.time, (byTime.get(p.time) ?? 0) + p.count);
    }
  }
  return [...byTime.entries()].sort((x, y) => x[0] - y[0]).map(([time, value]) => ({ time, value }));
}
