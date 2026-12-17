/** The small "+12 %" under a table value when comparison is on; red only when the change is worse. */
import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { useStyles2 } from '@grafana/ui';
import { deltaPercent, formatDelta, isWorse } from '../comparisonDelta';

interface Props {
  current: number | null | undefined;
  previous: number | null | undefined;
  /** True when a bigger value is bad (latency, failed rate); undefined = never coloured. */
  higherIsWorse?: boolean;
}

export function MetricDelta({ current, previous, higherIsWorse }: Props) {
  const styles = useStyles2(getStyles);
  const percent = deltaPercent(current, previous);
  if (percent === null) {
    return null;
  }
  return (
    <span className={isWorse(percent, higherIsWorse) ? styles.worse : styles.delta} data-testid="apm-delta" title="Change from the previous period">
      {formatDelta(percent)}
    </span>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  delta: css`
    display: block;
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    line-height: 1.1;
  `,
  worse: css`
    display: block;
    color: ${theme.colors.error.text};
    font-size: ${theme.typography.bodySmall.fontSize};
    line-height: 1.1;
  `,
});
