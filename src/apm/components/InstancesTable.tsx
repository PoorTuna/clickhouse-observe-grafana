/**
 * The Instances table of the Metrics tab (J01 / N01 / G01 / Y01 / P01, APM-MET-05): one row per
 * instance with the runtime's latest values. A click selects the instance (the `inst` filter).
 */
import React, { useMemo } from 'react';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2, dateTime } from '@grafana/data';
import { InteractiveTable, Tooltip, useStyles2 } from '@grafana/ui';
import { InstanceColumn, InstanceOption } from '../contracts/metrics';
import { NumericCell } from './NumericCell';
import { formatCell, shortInstance } from '../metrics/format';
import { ENDED_AFTER_EXPORTS, EXPORT_INTERVAL_SECONDS } from '../metrics/useMetricsScope';

interface Props {
  options: InstanceOption[];
  columns: InstanceColumn[];
  values: Map<string, Record<string, number | null>> | undefined;
  selected: string[];
  onToggle: (instance: string) => void;
}

type Cell = { row: { original: InstanceOption } };

export function InstancesTable({ options, columns, values, selected, onToggle }: Props) {
  const styles = useStyles2(getStyles);
  const newest = Math.max(0, ...options.map((o) => o.lastSeen));
  const ended = (o: InstanceOption) => newest - o.lastSeen > ENDED_AFTER_EXPORTS * EXPORT_INTERVAL_SECONDS * 1000;
  const tableColumns = useMemo(
    () => [
      {
        id: 'instance',
        header: 'Instance',
        sortType: 'string' as const,
        cell: ({ row }: Cell) => {
          const o = row.original;
          const on = selected.includes(o.value);
          return (
            <button
              type="button"
              className={cx(styles.instance, on && styles.on, ended(o) && styles.ended)}
              aria-pressed={on}
              onClick={() => onToggle(o.value)}
            >
              <Tooltip content={o.value}>
                <span>{shortInstance(o.value)}</span>
              </Tooltip>
              {o.sourceKey && <span className={styles.chip}>{o.sourceKey}</span>}
              {ended(o) && <span className={styles.chip}>ended</span>}
            </button>
          );
        },
      },
      { id: 'host', header: 'Host', sortType: 'string' as const, cell: ({ row }: Cell) => row.original.host || '–' },
      ...columns.map((c) => ({
        id: c.id,
        header: <NumericCell>{c.label}</NumericCell>,
        sortType: (a: { original: InstanceOption }, b: { original: InstanceOption }) =>
          (values?.get(a.original.value)?.[c.id] ?? -1) - (values?.get(b.original.value)?.[c.id] ?? -1),
        cell: ({ row }: Cell) => <NumericCell>{formatCell(values?.get(row.original.value)?.[c.id], c.format)}</NumericCell>,
      })),
      {
        id: 'lastSeen',
        header: 'Last seen',
        sortType: (a: { original: InstanceOption }, b: { original: InstanceOption }) => a.original.lastSeen - b.original.lastSeen,
        cell: ({ row }: Cell) => dateTime(row.original.lastSeen).format('YYYY-MM-DD HH:mm:ss'),
      },
    ],
    // `ended` closes over `newest`, derived from options.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [columns, values, selected, onToggle, styles, newest]
  );
  const data = useMemo(() => [...options].sort((a, b) => b.lastSeen - a.lastSeen).map((o) => ({ ...o, id: o.value })), [options]);
  return (
    <div data-testid="apm-metrics-instances">
      <InteractiveTable columns={tableColumns} data={data} getRowId={(r) => r.value} pageSize={10} />
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  instance: css`
    display: inline-flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
    background: none;
    border: 0;
    padding: 0;
    color: ${theme.colors.text.link};
    cursor: pointer;
  `,
  on: css`
    font-weight: ${theme.typography.fontWeightBold};
    text-decoration: underline;
  `,
  ended: css`
    opacity: 0.6;
  `,
  chip: css`
    padding: 0 ${theme.spacing(0.5)};
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.background.secondary};
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
});
