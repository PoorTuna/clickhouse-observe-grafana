/** A small badge for the runtime / agent of a service (telemetry.sdk.language, else process.runtime.name). */
import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Tooltip, useStyles2 } from '@grafana/ui';
import { runtimeBadge } from '../tracesTable';

export function RuntimeIcon({ runtime }: { runtime: string }) {
  const styles = useStyles2(getStyles);
  const badge = runtimeBadge(runtime);
  if (!badge) {
    return null;
  }
  return (
    <Tooltip content={runtime}>
      <span className={styles.badge} style={{ background: badge.color }} role="img" aria-label={`Runtime ${runtime}`} data-testid="apm-runtime-icon">
        {badge.label}
      </span>
    </Tooltip>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  badge: css`
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    width: 20px;
    height: 20px;
    margin-right: ${theme.spacing(0.75)};
    border-radius: ${theme.shape.radius.circle};
    color: #fff;
    font-size: 10px;
    font-weight: ${theme.typography.fontWeightBold};
    line-height: 1;
  `,
});
