/**
 * One trace's logs (APM-LOGS-05/06/09), oldest first so they read top-down with the waterfall.
 * Hosts: the transaction detail's sample Logs tab and the span flyout (with `spanId`).
 * Looked up in [trace start - 5 min, trace end + 5 min] (traceToLogsLink's padding).
 */
import React, { useEffect, useRef, useState } from 'react';
import { css } from '@emotion/css';
import { dateTime, GrafanaTheme2 } from '@grafana/data';
import { locationService } from '@grafana/runtime';
import { Alert, Button, useStyles2 } from '@grafana/ui';
import { makeFilter } from '../../sql/filters';
import { buildAppPageUrl } from '../../state/sharedSearch';
import { DataView } from '../../types';
import { LOG_SPAN_ID, TRACE_LOGS_PAD_MS, traceLogsQuery } from '../contracts/logs';
import { useContract } from '../contracts/useContract';
import { useApm } from '../ApmContext';
import { useLogsScope } from '../state/useLogsScope';
import { LogsPanel } from './LogsPanel';

export interface TraceLogsProps {
  traceId: string;
  /** Trace start / end, ms (from the waterfall's trace window). */
  start: number;
  end: number;
  /** Only this span's logs ("Logs for this span"). */
  spanId?: string;
  height?: number;
  /** Size to the logs, up to the room left below the list in the window (the trace page's Logs tab). */
  fit?: boolean;
}

const DEFAULT_HEIGHT = 420;
/** Estimated height of one (wrapped) log line, and the least / bottom margin of a fitted list. */
const LOG_ROW_PX = 44;
const FIT_MIN_HEIGHT = 200;
const FIT_BOTTOM_MARGIN = 24;

export function TraceLogs({ traceId, start, end, spanId, height = DEFAULT_HEIGHT, fit }: TraceLogsProps) {
  const styles = useStyles2(getStyles);
  const listRef = useRef<HTMLDivElement>(null);
  const { refreshNonce } = useApm();
  const { view, roles } = useLogsScope();
  const range = traceLogsRange(start, end);
  const logs = useContract(view ? traceLogsQuery(view, traceId, spanId, roles) : null, view?.datasourceUid ?? '', range, refreshNonce);
  const room = useRoomBelow(listRef, Boolean(fit), logs.data?.length);
  if (!view) {
    return null;
  }
  const listHeight = fit ? fittedHeight(logs.data?.length ?? 0, room) : height;
  if (logs.error) {
    return (
      <Alert severity="error" title="Trace logs could not be loaded">
        {logs.error}
      </Alert>
    );
  }
  return (
    <div className={styles.wrap} data-testid="apm-trace-logs">
      <div className={styles.header}>
        <span className={styles.count}>{logs.data ? `${logs.data.length} log${logs.data.length === 1 ? '' : 's'}` : ''}</span>
        <Button size="sm" variant="secondary" icon="compass" onClick={() => locationService.push(traceLogsDiscoverUrl(view, traceId, start, end, spanId, roles.spanId))}>
          Trace logs in Discover
        </Button>
      </div>
      {logs.data && logs.data.length === 0 ? (
        <div className={styles.empty}>{spanId ? 'No logs for this span.' : 'No logs for this trace. Some services may not export logs.'}</div>
      ) : (
        <div ref={listRef}>
          <LogsPanel events={logs.data ?? []} timeRange={range} order="asc" height={listHeight} showService />
        </div>
      )}
    </div>
  );
}

/** The list height: its content, but at most the room left in the window (then it scrolls). */
export function fittedHeight(count: number, room: number): number {
  return Math.max(FIT_MIN_HEIGHT, Math.min(count * LOG_ROW_PX, room));
}

/** Pixels between the top of the element and the bottom of the window (updates on resize). */
function useRoomBelow(ref: React.RefObject<HTMLDivElement | null>, enabled: boolean, count?: number): number {
  const [room, setRoom] = useState(DEFAULT_HEIGHT);
  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    const update = () => {
      const top = ref.current?.getBoundingClientRect().top;
      setRoom(top === undefined ? DEFAULT_HEIGHT : Math.floor(window.innerHeight - top - FIT_BOTTOM_MARGIN));
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [ref, enabled, count]);
  return room;
}

/** The padded lookup window of a trace's logs. */
export function traceLogsRange(start: number, end: number) {
  const from = dateTime(start - TRACE_LOGS_PAD_MS);
  const to = dateTime(end + TRACE_LOGS_PAD_MS);
  return { from, to, raw: { from, to } };
}

/** Discover on the logs view, pills on the trace (and span) id, padded trace window (APM-LOGS-06). */
export function traceLogsDiscoverUrl(view: DataView, traceId: string, start: number, end: number, spanId?: string, spanIdColumn = LOG_SPAN_ID): string {
  const filters = [makeFilter(view.columns.traceId, traceId, '=')];
  if (spanId) {
    filters.push(makeFilter(spanIdColumn, spanId, '='));
  }
  return buildAppPageUrl('logs', { search: '', filters, timeRange: traceLogsRange(start, end), viewId: view.id, columns: [] });
}

const getStyles = (theme: GrafanaTheme2) => ({
  wrap: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(1)};
  `,
  header: css`
    display: flex;
    align-items: center;
    justify-content: space-between;
  `,
  count: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  empty: css`
    padding: ${theme.spacing(3)};
    text-align: center;
    color: ${theme.colors.text.secondary};
  `,
});
