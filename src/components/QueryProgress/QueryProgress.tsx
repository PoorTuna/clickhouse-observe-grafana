/**
 * SHARED-PERF-01 loading cue: a thin indeterminate bar under a page's toolbar while its queries
 * run, plus a "Still running · 4s" chip once a query is slow. With `onCancel`, the chip offers
 * Cancel, which stops this tab waiting for the response. It does not kill the query on
 * ClickHouse (see RunQueryOptions.signal in data/runQuery.ts), and the tooltip says so.
 *
 * The root is zero-height (with a negative top margin that cancels the parent's flex gap), so
 * showing or hiding the cue never shifts the layout.
 */
import React, { useEffect, useState } from 'react';
import { css, keyframes } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Button, Icon, useStyles2 } from '@grafana/ui';

/** Default delay before the "Still running" chip appears. */
export const SLOW_QUERY_MS = 2000;

/** "4s", "1m 05s". */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) {
    return `${s}s`;
  }
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

export interface QueryProgressProps {
  /** True while any of the page's queries is running. */
  active: boolean;
  /** Stops waiting for the running queries. Omit to show no Cancel button. */
  onCancel?: () => void;
  /** Delay before the "Still running" chip appears. */
  slowAfterMs?: number;
  /**
   * `overlay` (default): bar + chip floating under the toolbar. `bar`: the bar only. `inline`: the chip
   * only, in the normal flow (a toolbar row places it where it covers nothing).
   */
  variant?: 'overlay' | 'bar' | 'inline';
}

export function QueryProgress({ active, onCancel, slowAfterMs = SLOW_QUERY_MS, variant = 'overlay' }: QueryProgressProps) {
  const styles = useStyles2(getStyles);
  // Whole seconds since this run started; reset on every idle ↔ running edge (adjusted during
  // render, React's "storing information from previous renders" pattern).
  const [prevActive, setPrevActive] = useState(active);
  const [seconds, setSeconds] = useState(0);
  const [cancelled, setCancelled] = useState(false);
  if (prevActive !== active) {
    setPrevActive(active);
    setSeconds(0);
    if (active) {
      setCancelled(false);
    }
  }

  useEffect(() => {
    if (!active) {
      return;
    }
    const id = window.setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [active]);

  const elapsed = seconds * 1000;
  const slow = active && elapsed >= slowAfterMs && variant !== 'bar';
  const inline = variant === 'inline';

  return (
    <div className={inline ? styles.inlineRoot : styles.root}>
      {active && !inline && (
        <div className={styles.bar} role="progressbar" aria-label="Loading results" data-testid="query-progress-bar">
          <div className={styles.barFill} />
        </div>
      )}
      {slow && (
        <div className={inline ? styles.inlineChip : styles.chip} role="status" data-testid="query-progress-slow">
          <Icon name="fa fa-spinner" size="sm" />
          <span>Still running · {formatElapsed(elapsed)}</span>
          {onCancel && (
            <Button
              size="sm"
              variant="secondary"
              fill="text"
              tooltip="Stop waiting for this query. ClickHouse may still finish it in the background."
              onClick={() => {
                setCancelled(true);
                onCancel();
              }}
            >
              Cancel
            </Button>
          )}
        </div>
      )}
      {!active && cancelled && (
        <div className={inline ? styles.inlineChip : styles.chip} role="status" data-testid="query-progress-cancelled">
          <Icon name="info-circle" size="sm" />
          <span>Query cancelled. Results are not up to date; refresh to run it again.</span>
          <Button
            size="sm"
            variant="secondary"
            fill="text"
            icon="times"
            aria-label="Dismiss"
            onClick={() => setCancelled(false)}
          />
        </div>
      )}
    </div>
  );
}

const slide = keyframes`
  0% { left: -35%; right: 100%; }
  60% { left: 100%; right: -90%; }
  100% { left: 100%; right: -90%; }
`;

const getStyles = (theme: GrafanaTheme2) => ({
  root: css`
    position: relative;
    height: 0;
    margin-top: -${theme.spacing(1)};
    /* Never above the toolbar's menus (Refresh interval list, time picker) and never a click
       target itself: only the chip's own buttons take clicks. */
    z-index: 1;
    pointer-events: none;
  `,
  bar: css`
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 2px;
    overflow: hidden;
    background: ${theme.colors.primary.transparent};
  `,
  barFill: css`
    position: absolute;
    top: 0;
    bottom: 0;
    background: ${theme.colors.primary.main};
    animation: ${slide} 1.6s ease-in-out infinite;
    @media (prefers-reduced-motion: reduce) {
      animation: none;
      left: 0;
      right: 0;
      opacity: 0.6;
    }
  `,
  chip: css`
    position: absolute;
    top: ${theme.spacing(0.5)};
    /* Left, away from the Refresh / time controls at the right of the toolbar above. */
    left: ${theme.spacing(1)};
    max-width: calc(100% - ${theme.spacing(2)});
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
    padding: ${theme.spacing(0.25, 0.5, 0.25, 1)};
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.background.primary};
    box-shadow: ${theme.shadows.z2};
    font-size: ${theme.typography.bodySmall.fontSize};
    color: ${theme.colors.text.secondary};
    pointer-events: none;
    button {
      pointer-events: auto;
    }
  `,
  inlineRoot: css`
    display: flex;
    align-items: center;
    min-width: 0;
  `,
  inlineChip: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
    white-space: nowrap;
    font-size: ${theme.typography.bodySmall.fontSize};
    color: ${theme.colors.text.secondary};
  `,
});
