/** Find box (DEPMAP-09): type a name, Enter / arrows step through the matches, `Active match: <name>`. */
import React, { forwardRef } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Icon, IconButton, Input, useStyles2 } from '@grafana/ui';

export interface FindBoxProps {
  text: string;
  onText: (text: string) => void;
  /** Number of matches and the active one's name (undefined when none). */
  count: number;
  active?: string;
  onStep: (step: 1 | -1) => void;
}

export const FindBox = forwardRef<HTMLInputElement, FindBoxProps>(function FindBox(
  { text, onText, count, active, onStep },
  ref
) {
  const styles = useStyles2(getStyles);
  const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent);
  return (
    <div className={styles.box} data-testid="apm-map-find">
      <Input
        ref={ref}
        width={28}
        prefix={<Icon name="search" />}
        placeholder={`Find in page (${isMac ? 'Cmd+' : 'Ctrl+'}K)`}
        aria-label="Find in map"
        value={text}
        onChange={(e) => onText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === 'ArrowDown') {
            e.preventDefault();
            onStep(e.shiftKey ? -1 : 1);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            onStep(-1);
          }
        }}
      />
      <IconButton name="arrow-up" aria-label="Previous match" disabled={count === 0} onClick={() => onStep(-1)} />
      <IconButton name="arrow-down" aria-label="Next match" disabled={count === 0} onClick={() => onStep(1)} />
      <span className={styles.status} aria-live="polite" data-testid="apm-map-find-status">
        {statusOf(text, count, active)}
      </span>
    </div>
  );
});

function statusOf(text: string, count: number, active?: string): string {
  if (text.trim() === '') {
    return '';
  }
  if (count === 0) {
    return 'No services or dependencies found';
  }
  return active ? `Active match: ${active}` : `${count} matches`;
}

const getStyles = (theme: GrafanaTheme2) => ({
  box: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
  `,
  status: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
});
