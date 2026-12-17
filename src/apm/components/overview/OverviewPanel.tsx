/** Card chrome shared by the overview's bottom row (errors, dependencies, map): title, link, states. */
import React, { ReactNode } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Alert, useStyles2 } from '@grafana/ui';
import { Link } from 'react-router-dom';

interface Props {
  'data-testid': string;
  title: string;
  /** The "View ..." link of the header. */
  viewAll: { label: string; to: { pathname: string; search: string } | string };
  loading: boolean;
  error?: string;
  /** Set instead of the rows while there is nothing to show (loading text, no rows found). */
  empty?: string;
  children: ReactNode;
}

export function OverviewPanel({ title, viewAll, loading, error, empty, children, ...rest }: Props) {
  const styles = useStyles2(getPanelStyles);
  return (
    <div className={styles.panel} data-testid={rest['data-testid']}>
      <div className={styles.header}>
        <h3 className={styles.title}>{title}</h3>
        <Link className={styles.viewAll} to={viewAll.to}>
          {viewAll.label}
        </Link>
      </div>
      {error ? (
        <Alert severity="error" title={`${title} could not be loaded`}>
          {error}
        </Alert>
      ) : empty ? (
        <div className={styles.empty}>{empty}</div>
      ) : (
        <div className={loading ? styles.stale : undefined}>{children}</div>
      )}
    </div>
  );
}

/** Loading text for a panel that has no data yet. */
export const LOADING_TEXT = 'Loading...';

export const getPanelStyles = (theme: GrafanaTheme2) => ({
  panel: css`
    display: flex;
    flex-direction: column;
    min-width: 0;
    padding: ${theme.spacing(1, 1.5)};
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.background.primary};
  `,
  header: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
    margin-bottom: ${theme.spacing(1)};
  `,
  title: css`
    margin: 0;
    font-size: ${theme.typography.h6.fontSize};
    font-weight: ${theme.typography.fontWeightMedium};
  `,
  viewAll: css`
    margin-left: auto;
    color: ${theme.colors.text.link};
    font-size: ${theme.typography.bodySmall.fontSize};
    &:hover {
      text-decoration: underline;
    }
  `,
  stale: css`
    opacity: 0.6;
    transition: opacity 0.2s;
  `,
  empty: css`
    display: flex;
    align-items: center;
    justify-content: center;
    flex: 1;
    min-height: 120px;
    color: ${theme.colors.text.secondary};
  `,
  /** One row: the label (link, ellipsis) with an optional second line, then right-aligned figures. */
  row: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
    padding: ${theme.spacing(0.75, 0)};
    border-top: 1px solid ${theme.colors.border.weak};
    &:first-of-type {
      border-top: 0;
    }
  `,
  label: css`
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  `,
  link: css`
    color: ${theme.colors.text.link};
    font-weight: ${theme.typography.fontWeightMedium};
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    &:hover {
      text-decoration: underline;
    }
  `,
  sub: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  `,
  figure: css`
    min-width: 56px;
    text-align: right;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  figures: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
  `,
  head: css`
    display: flex;
    gap: ${theme.spacing(1)};
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    padding-bottom: ${theme.spacing(0.5)};
  `,
});
