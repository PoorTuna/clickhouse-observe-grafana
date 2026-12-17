/**
 * Hover actions on an APM table value: Observe's action registry (D10), so "Filter for",
 * "Filter out" and "Copy" read and behave as in Discover's grid.
 */
import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { useStyles2 } from '@grafana/ui';
import { ActionIconButton } from '../../actions/ActionIconButton';
import { copyToClipboard, valueActions } from '../../actions/registry';
import { FilterPill } from '../../types';

interface Props {
  /** SQL expression the filter pill stores (e.g. `ServiceName`). */
  field: string;
  fieldLabel: string;
  value: string;
  addFilter: (pill: FilterPill) => void;
  children: React.ReactNode;
}

export function CellActions({ field, fieldLabel, value, addFilter, children }: Props) {
  const styles = useStyles2(getStyles);
  const actions = valueActions(
    { field, fieldLabel, value },
    { addFilter, copyText: copyToClipboard },
    ['filterFor', 'filterOut', 'copy']
  );
  return (
    <div className={styles.cell}>
      <span className={styles.content}>{children}</span>
      <span className={styles.actions}>
        {actions.map((a) => (
          <ActionIconButton key={a.id} action={a} />
        ))}
      </span>
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  cell: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
    min-width: 0;
    &:hover > span:last-child,
    &:focus-within > span:last-child {
      visibility: visible;
    }
  `,
  content: css`
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  `,
  actions: css`
    display: inline-flex;
    visibility: hidden;
    flex-shrink: 0;
  `,
});
