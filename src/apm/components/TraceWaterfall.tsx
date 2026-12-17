/**
 * One trace as a waterfall (feature 4; behaviour-waterfall-errors.md APM-WATERFALL-01..05,
 * contracts/waterfall-errors.md). Hosts: the full trace page, transaction detail, errors.
 *
 * Grafana's own Traces panel was spiked first (docs/dev/pending/APM-WATERFALL.md): it has critical
 * path and search, but PanelRenderer gives no click callbacks, no controlled selection, no skew
 * correction, no error markers and no links out of the span details, all of which the host props
 * below and the spec need. So the rows, axis and critical path are drawn here; the flyout is
 * Grafana's Drawer.
 *
 * The props are the contract between the waterfall and its hosts: keep them stable, add optional
 * props only.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2, TimeRange } from '@grafana/data';
import { Alert, Badge, IconButton, Switch, useStyles2, useTheme2 } from '@grafana/ui';
import { useApm } from '../ApmContext';
import { APM_URL } from '../constants';
import { traceErrorsQuery, traceItemsQuery } from '../contracts/trace';
import { useContract } from '../contracts/useContract';
import { formatDuration } from '../format';
import { useTraceLogCounts } from '../state/useTraceLogCounts';
import { serviceColors } from './waterfall/colors';
import { criticalPath } from './waterfall/criticalPath';
import { SpanFlyout } from './waterfall/SpanFlyout';
import { pluralize } from './waterfall/spanInfo';
import { WaterfallRowView } from './waterfall/WaterfallRowView';
import { ancestorsOf, asyncSpanIds, buildWaterfall, foldableIds, visibleRows, WaterfallRow } from './waterfall/tree';

export interface TraceWaterfallProps {
  traceId: string;
  /** Range the trace is looked up in (widened by the waterfall itself as the contract says). */
  timeRange: TimeRange;
  /** The span the host is about (the sample's transaction): highlighted and its ancestors open. */
  focusSpanId?: string;
  /**
   * Scroll the focused span into view (the full trace page opened on a span). Off for waterfalls
   * embedded in a page (transaction, operation): the page would jump past its charts on load.
   */
  scrollToFocus?: boolean;
  /** Selected row (flyout open); controlled by the host so it can live in the URL (APM_URL.spanId). */
  selectedSpanId?: string;
  onSelectSpan?: (spanId: string | undefined) => void;
  /** Height cap in px; undefined = grow with the rows (Kibana does not cap). */
  maxHeight?: number;
  /** Reports whether the trace was looked up and has no spans (the host hides tabs that need a trace). */
  onEmpty?: (empty: boolean) => void;
}

/** With more rows than this only the first levels start open (Kibana's initial open state). */
const LARGE_TRACE_ROWS = 500;
const LARGE_TRACE_OPEN_DEPTH = 2;
const AXIS_TICKS = [0, 0.25, 0.5, 0.75, 1];
const PARTIAL_MESSAGE = 'The trace document is incomplete and not all spans have arrived yet. Try refreshing the page or adjusting the time range.';
const MISSING_ENTRY_MESSAGE = 'The selected transaction is missing from this waterfall. A different transaction from the same trace is shown instead.';

export function TraceWaterfall({
  traceId,
  timeRange,
  focusSpanId,
  scrollToFocus,
  selectedSpanId,
  onSelectSpan,
  maxHeight,
  onEmpty,
}: TraceWaterfallProps) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const { config, database, search, refreshNonce, setLoading } = useApm();
  const input = { database, tracesTable: config.logsTable, traceId };
  const range = useStableRange(timeRange, traceId, refreshNonce);
  const items = useContract(traceItemsQuery(input), config.datasourceUid, range, refreshNonce);
  const errors = useContract(traceErrorsQuery(input), config.datasourceUid, range, refreshNonce);
  const loadKey = `waterfall-${traceId}`;
  useEffect(() => setLoading(loadKey, items.loading || errors.loading), [items.loading, errors.loading, loadKey, setLoading]);
  useEffect(() => () => setLoading(loadKey, false), [loadKey, setLoading]);

  const waterfall = useMemo(() => buildWaterfall(items.data ?? [], errors.data ?? []), [items.data, errors.data]);
  const asyncIds = useMemo(() => asyncSpanIds(waterfall.rows), [waterfall.rows]);
  const isEmpty = items.data !== undefined && waterfall.state === 'empty';
  useEffect(() => onEmpty?.(isEmpty), [isEmpty, onEmpty]);
  const [ownSelected, setOwnSelected] = useState<string | undefined>();
  const controlled = onSelectSpan !== undefined;
  const selectedId = controlled ? selectedSpanId : ownSelected;
  const showPath = search.get(APM_URL.criticalPath) === '1';
  const colors = useMemo(() => serviceColors(theme, waterfall.services), [theme, waterfall.services]);
  const path = useMemo(() => (showPath ? criticalPath(waterfall.rows) : undefined), [showPath, waterfall.rows]);
  const markers = useMemo(() => groupMarks(waterfall.marks), [waterfall.marks]);
  // Logs of the trace per span (log glyph, "Logs (n)" flyout tab); nothing when no logs view is set.
  const traceStartMs = (waterfall.rows[0]?.timestampUs ?? 0) / 1000;
  const logCounts = useTraceLogCounts(waterfall.rows.length > 0 ? traceId : undefined, traceStartMs, traceStartMs + waterfall.axisUs / 1000).data?.bySpan;

  // Fold state: the initial one for this trace (and focus) until the user folds something.
  const foldKey = `${traceId}|${waterfall.rows.length}`;
  const initialFold = useMemo(() => initialCollapsed(waterfall.rows, focusSpanId), [waterfall.rows, focusSpanId]);
  const [userFold, setUserFold] = useState<{ key: string; set: ReadonlySet<string> } | undefined>();
  const collapsed = userFold?.key === foldKey ? userFold.set : initialFold;
  const setCollapsed = (set: ReadonlySet<string>) => setUserFold({ key: foldKey, set });

  const focusRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (scrollToFocus) {
      focusRef.current?.scrollIntoView?.({ block: 'center' });
    }
  }, [waterfall.rows, focusSpanId, scrollToFocus]);

  const visible = useMemo(() => visibleRows(waterfall.rows, collapsed), [waterfall.rows, collapsed]);
  const selected = waterfall.rows.find((r) => r.id === selectedId);
  const select = (id: string | undefined) => (controlled ? onSelectSpan?.(id) : setOwnSelected(id));
  const root = waterfall.rows[0];
  const allFolded = root !== undefined && collapsed.has(root.id);

  if (items.error) {
    return (
      <Alert severity="error" title="The trace could not be loaded">
        {items.error}
      </Alert>
    );
  }
  if (isEmpty) {
    return (
      <div className={styles.empty} data-testid="apm-waterfall-empty">
        No spans found for trace {traceId}. It may be older than the retention or outside the data view.
      </div>
    );
  }
  if (!items.data) {
    return <div className={styles.empty}>Loading trace…</div>;
  }

  return (
    <div className={items.loading ? styles.stale : undefined} data-testid="apm-waterfall">
      {waterfall.state === 'partial' && <Alert severity="warning" title={PARTIAL_MESSAGE} />}
      {waterfall.state === 'missingEntry' && <Alert severity="warning" title={MISSING_ENTRY_MESSAGE} />}
      <div className={styles.toolbar}>
        <label className={styles.switch}>
          <Switch
            value={showPath}
            data-testid="apm-critical-path"
            aria-label="Show critical path"
            onChange={(e) => search.setApm({ [APM_URL.criticalPath]: e.currentTarget.checked ? '1' : undefined })}
          />
          Show critical path
        </label>
        <div className={styles.legend} aria-label="Services">
          {waterfall.services.map((s) => (
            <span key={s} className={styles.legendItem}>
              <span className={styles.dot} style={{ background: colors.get(s) }} />
              {s}
            </span>
          ))}
        </div>
        <IconButton
          name={allFolded ? 'angle-double-down' : 'angle-double-up'}
          tooltip={allFolded ? 'Click to unfold the waterfall' : 'Click to fold the waterfall'}
          data-testid="apm-waterfall-fold"
          onClick={() => setCollapsed(allFolded ? new Set() : new Set(root ? [root.id] : foldableIds(waterfall.rows)))}
        />
      </div>
      <div className={styles.scroll} style={maxHeight ? { maxHeight } : undefined} role="tree" aria-label="Trace waterfall">
        <div className={styles.axis}>
          <div className={styles.nameCol}>
            <span className={styles.muted}>
              {waterfall.rows.length} spans{(errors.data?.length ?? 0) > 0 && <Badge color="red" text={pluralize(errors.data?.length ?? 0, 'error')} className={styles.errorBadge} />}
            </span>
          </div>
          <div className={styles.timeCol}>
            {AXIS_TICKS.map((t) => (
              <span key={t} className={styles.tick} style={{ left: `${t * 100}%`, transform: t === 1 ? 'translateX(-100%)' : t === 0 ? 'none' : 'translateX(-50%)' }}>
                {formatDuration((waterfall.axisUs * t) / 1000)}
              </span>
            ))}
          </div>
        </div>
        {visible.map((row) => (
          <div key={row.id} ref={row.id === focusSpanId ? focusRef : undefined}>
            <WaterfallRowView
              row={row}
              axisUs={waterfall.axisUs}
              color={colors.get(row.service) ?? theme.colors.primary.main}
              collapsed={collapsed.has(row.id)}
              selected={row.id === selectedId}
              focused={row.id === focusSpanId}
              segments={path?.get(row.id)}
              showPath={showPath}
              marks={markers.get(row.id)}
              logCount={logCounts?.get(row.id)}
              isAsync={asyncIds.has(row.id)}
              traceId={traceId}
              onToggle={() => setCollapsed(toggled(collapsed, row.id))}
              onSelect={() => select(row.id)}
            />
          </div>
        ))}
      </div>
      {selected && (
        <SpanFlyout
          traceId={traceId}
          row={selected}
          transaction={transactionOf(waterfall.rows, selected)}
          traceDurationUs={waterfall.axisUs}
          timeRange={range}
          errors={errors.data ?? []}
          logCount={logCounts ? (logCounts.get(selected.id) ?? 0) : undefined}
          onClose={() => select(undefined)}
        />
      )}
    </div>
  );
}

/**
 * The range the trace is looked up in, frozen while only other URL state changes. A relative range
 * (now-6h) resolves to a new `to` every time any URL key changes (the critical path switch, the
 * flyout tab), which would re-run every query of a purely visual change. It resolves again when the
 * trace, the refresh nonce or the picked range itself changes.
 */
function useStableRange(timeRange: TimeRange, traceId: string, refreshNonce: number): TimeRange {
  const rawKey = `${String(timeRange.raw.from)}|${String(timeRange.raw.to)}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => timeRange, [rawKey, traceId, refreshNonce]);
}

/** Large traces start with only the first levels open; the focused span's ancestors are always open. */
function initialCollapsed(rows: WaterfallRow[], focusSpanId: string | undefined): ReadonlySet<string> {
  if (rows.length <= LARGE_TRACE_ROWS) {
    return new Set();
  }
  const open = new Set(focusSpanId ? ancestorsOf(rows, focusSpanId) : []);
  return new Set(rows.filter((r) => r.depth >= LARGE_TRACE_OPEN_DEPTH - 1 && r.childIds.length > 0 && !open.has(r.id)).map((r) => r.id));
}

function toggled(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(set);
  if (!next.delete(id)) {
    next.add(id);
  }
  return next;
}

/** The nearest transaction at or above a row (Kibana's "Transaction" link in the span flyout). */
function transactionOf(rows: WaterfallRow[], row: WaterfallRow): WaterfallRow | undefined {
  if (row.isTransaction) {
    return row;
  }
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ancestorsOf(rows, row.id)
    .map((id) => byId.get(id))
    .find((r) => r?.isTransaction);
}

function groupMarks<T extends { spanId: string }>(marks: T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const m of marks) {
    out.set(m.spanId, [...(out.get(m.spanId) ?? []), m]);
  }
  return out;
}

function getStyles(theme: GrafanaTheme2) {
  return {
    empty: css({ padding: theme.spacing(4), textAlign: 'center', color: theme.colors.text.secondary }),
    stale: css({ opacity: 0.6 }),
    toolbar: css({ display: 'flex', alignItems: 'center', gap: theme.spacing(3), padding: theme.spacing(1, 0), flexWrap: 'wrap' }),
    switch: css({ display: 'flex', alignItems: 'center', gap: theme.spacing(1) }),
    legend: css({ display: 'flex', gap: theme.spacing(2), flexWrap: 'wrap', flex: 1, color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }),
    legendItem: css({ display: 'inline-flex', alignItems: 'center', gap: theme.spacing(0.5) }),
    dot: css({ width: 8, height: 8, borderRadius: '50%', display: 'inline-block' }),
    scroll: css({ overflow: 'auto', border: `1px solid ${theme.colors.border.weak}`, borderRadius: theme.shape.radius.default }),
    axis: css({
      display: 'grid',
      gridTemplateColumns: 'minmax(220px, 38%) 1fr',
      position: 'sticky',
      top: 0,
      zIndex: 2,
      background: theme.colors.background.primary,
      borderBottom: `1px solid ${theme.colors.border.weak}`,
      height: 28,
      alignItems: 'center',
    }),
    nameCol: css({ padding: theme.spacing(0, 1) }),
    timeCol: css({ position: 'relative', height: '100%', margin: theme.spacing(0, 2) }),
    tick: css({ position: 'absolute', top: 4, fontSize: theme.typography.bodySmall.fontSize, color: theme.colors.text.secondary, whiteSpace: 'nowrap' }),
    muted: css({ color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }),
    errorBadge: css({ marginLeft: theme.spacing(1) }),
  };
}

