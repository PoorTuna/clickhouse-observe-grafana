/** Right-aligned numeric table header / cell (numbers line up on the right, like Kibana's tables). */
import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { useStyles2 } from '@grafana/ui';

export function NumericCell({ children }: { children: React.ReactNode }) {
  const styles = useStyles2(getStyles);
  return <div className={styles.num}>{children}</div>;
}

const getStyles = (theme: GrafanaTheme2) => ({
  num: css`
    text-align: right;
    font-variant-numeric: tabular-nums;
    padding-right: ${theme.spacing(1)};
  `,
});
