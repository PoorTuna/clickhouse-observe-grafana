/**
 * Log events drawn by Grafana's own Logs panel (PanelRenderer, vanilla Grafana first): level
 * colours, wrapping, expandable details and time column look and behave as in Explore.
 * Used by the service Logs tab and trace logs (APM-LOGS-02/05).
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { css } from '@emotion/css';
import { createDataFrame, FieldType, getDefaultTimeRange, LoadingState, PanelData, TimeRange } from '@grafana/data';
import { PanelRenderer } from '@grafana/runtime';
import { LogEvent } from '../contracts/logs';

interface Props {
  events: LogEvent[];
  timeRange?: TimeRange;
  /** Oldest first (trace logs) or newest first (service logs). */
  order: 'asc' | 'desc';
  height: number;
  /** Show the service of each line (trace logs span services). */
  showService?: boolean;
}

const LOGS_PANEL = 'logs';

export function LogsPanel({ events, timeRange, order, height, showService }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const width = useWidth(ref);
  const data = useMemo<PanelData>(() => toPanelData(events, timeRange, showService), [events, timeRange, showService]);
  const options = useMemo(
    () => ({
      showTime: true,
      showLabels: Boolean(showService),
      showCommonLabels: false,
      wrapLogMessage: true,
      prettifyLogMessage: false,
      enableLogDetails: true,
      dedupStrategy: 'none',
      sortOrder: order === 'asc' ? 'Ascending' : 'Descending',
    }),
    [order, showService]
  );
  return (
    <div ref={ref} className={css({ width: '100%', height })} data-testid="apm-logs-panel">
      {width > 0 && <PanelRenderer title="" pluginId={LOGS_PANEL} width={width} height={height} data={data} options={options} />}
    </div>
  );
}

/** One frame in Grafana's log shape: time, body, level, plus id columns shown in log details. */
export function toPanelData(events: LogEvent[], timeRange: TimeRange | undefined, withService?: boolean): PanelData {
  const frame = createDataFrame({
    meta: { preferredVisualisationType: 'logs' },
    fields: [
      { name: 'timestamp', type: FieldType.time, values: events.map((e) => e.time) },
      { name: 'body', type: FieldType.string, values: events.map((e) => e.body) },
      { name: 'level', type: FieldType.string, values: events.map((e) => e.level) },
      {
        name: 'labels',
        type: FieldType.other,
        values: events.map((e) => ({ ...(withService ? { service: e.service } : {}), ...(e.eventName ? { event: e.eventName } : {}), severity: e.severityText })),
      },
      { name: 'traceId', type: FieldType.string, values: events.map((e) => e.traceId) },
      { name: 'spanId', type: FieldType.string, values: events.map((e) => e.spanId) },
    ],
  });
  return { state: LoadingState.Done, series: [frame], timeRange: timeRange ?? getDefaultTimeRange() };
}

function useWidth(ref: React.RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) {
      return undefined;
    }
    const ro = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}
