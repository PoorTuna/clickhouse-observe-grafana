/** Pieces the overview's errors and dependencies tables share: sortable header cells and the pager. */
import React from 'react';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Icon, Pagination, useStyles2 } from '@grafana/ui';
import { SortDirection } from './overviewRows';

interface SortHeadProps {
  label: string;
  /** Set when this column is the sorted one. */
  direction?: SortDirection;
  /** Omitted for a column that does not sort. */
  onSort?: () => void;
  'data-testid'?: string;
}

/** A right-aligned header cell; sortable ones are buttons with an arrow on the active column. */
export function SortHead({ label, direction, onSort, ...rest }: SortHeadProps) {
  const styles = useStyles2(getStyles);
  if (!onSort) {
    return <span className={cx(styles.head, styles.num)}>{label}</span>;
  }
  return (
    <button
      type="button"
      className={cx(styles.head, styles.num, styles.sortable)}
      onClick={onSort}
      aria-sort={direction ? (direction === 'asc' ? 'ascending' : 'descending') : undefined}
      data-testid={rest['data-testid']}
    >
      {label}
      {direction && <Icon name={direction === 'asc' ? 'arrow-up' : 'arrow-down'} size="xs" />}
    </button>
  );
}

interface PagerProps {
  page: number;
  pages: number;
  onChange: (page: number) => void;
}

/** The `‹ 1 2 ›` pager under a table; hidden when everything fits one page. */
export function Pager({ page, pages, onChange }: PagerProps) {
  const styles = useStyles2(getStyles);
  return (
    <div className={styles.pager} data-testid="apm-overview-pager">
      <Pagination currentPage={page} numberOfPages={pages} onNavigate={onChange} hideWhenSinglePage />
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  head: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    font-weight: ${theme.typography.fontWeightMedium};
    white-space: nowrap;
  `,
  num: css`
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    gap: ${theme.spacing(0.25)};
    text-align: right;
  `,
  sortable: css`
    border: 0;
    background: none;
    padding: 0;
    cursor: pointer;
    &:hover {
      color: ${theme.colors.text.primary};
    }
  `,
  pager: css`
    margin-top: auto;
    padding-top: ${theme.spacing(1)};
    display: flex;
    justify-content: flex-end;
  `,
});
