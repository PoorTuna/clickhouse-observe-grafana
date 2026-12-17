/** Big maps (HyperDX): above MAX_DRAWN_NODES the map waits for a click. */
import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Button, useStyles2 } from '@grafana/ui';

export const MAX_DRAWN_NODES = 100;

export function SizeGate({ count, onShow }: { count: number; onShow: () => void }) {
  const styles = useStyles2(getStyles);
  return (
    <div className={styles.box} data-testid="apm-map-gate">
      <p>
        This map has {count} services and dependencies, more than {MAX_DRAWN_NODES}. Drawing it may be slow. Focus on a
        service to see its neighbours instead.
      </p>
      <Button variant="secondary" onClick={onShow}>
        Show anyway
      </Button>
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  box: css`
    padding: ${theme.spacing(4)};
    text-align: center;
    color: ${theme.colors.text.secondary};
  `,
});
