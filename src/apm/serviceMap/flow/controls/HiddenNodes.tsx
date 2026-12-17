/** The nodes the user hid (LIC-03 Hide): listed with a restore button each, and "Show all". The ids live in the URL. */
import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Button, Icon, useStyles2 } from '@grafana/ui';

export interface HiddenNode {
  id: string;
  name: string;
}

export interface HiddenNodesProps {
  hidden: HiddenNode[];
  onRestore: (id: string) => void;
  onRestoreAll: () => void;
}

export function HiddenNodes({ hidden, onRestore, onRestoreAll }: HiddenNodesProps) {
  const styles = useStyles2(getStyles);
  if (hidden.length === 0) {
    return null;
  }
  return (
    <div className={styles.box} data-testid="apm-map-hidden">
      <span>Hidden ({hidden.length}):</span>
      {hidden.map((h) => (
        <Button
          key={h.id}
          size="sm"
          variant="secondary"
          fill="outline"
          onClick={() => onRestore(h.id)}
          aria-label={`Show ${h.name}`}
          title={`Show ${h.name} again`}
          data-testid="apm-map-hidden-item"
        >
          {h.name} <Icon name="eye" size="sm" />
        </Button>
      ))}
      <Button size="sm" variant="secondary" fill="text" onClick={onRestoreAll} data-testid="apm-map-hidden-all">
        Show all
      </Button>
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  box: css({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.spacing(0.5),
    marginBottom: theme.spacing(1),
    color: theme.colors.text.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
});
