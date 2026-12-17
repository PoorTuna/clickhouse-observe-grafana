/**
 * The Transactions table (APM-TXN-05): one row per transaction group with latency, throughput and
 * failed-rate sparklines and the impact bar. Names link to the transaction detail page; the name
 * search filters the fetched groups on the client. Sort, page and page size live in the URL
 * (sortField, sortDirection, page, pageSize) like the Traces list.
 */
import React, { useCallback, useMemo, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Combobox, Input, InteractiveTable, Pagination, Tooltip, useStyles2, useTheme2 } from '@grafana/ui';
import { Link, useLocation } from 'react-router-dom';
import { prefixRoute } from '../../utils/utils.routing';
import { useApm } from '../ApmContext';
import { APM_ROUTE, APM_URL } from '../constants';
import { TimePoint, TransactionGroup } from '../contracts/serviceOverview';
import { formatDuration, formatRate, formatThroughput } from '../format';
import { ApmScope } from '../handoff';
import { SpanSource } from '../sql/source';
import {
  DEFAULT_TXN_PAGE_SIZE,
  DEFAULT_TXN_SORT,
  latencyOf,
  parsePage,
  parseTxnPageSize,
  parseTxnSort,
  sortTransactions,
  TXN_PAGE_SIZES,
  TXN_SORT_FIELD_OF_COLUMN,
  txnColumnOfField,
  TxnSort,
} from '../transactionsTable';
import { ROW_ACTIONS_COLUMN, RowActions } from './RowActions';
import { compareSeries } from '../comparisonDelta';
import { Spark, SPARK_COMPACT_WIDTH } from './Spark';
import { LATENCY_AGGS, LatencyAgg, sourceNote } from './TransactionCharts';

const IMPACT_HELP = 'The most used and slowest endpoints in your service. Calculated by multiplying latency by throughput.';

interface Props {
  groups: TransactionGroup[] | undefined;
  loading: boolean;
  source: SpanSource | undefined;
  spark: Map<string, TimePoint[]> | undefined;
  /** Comparison: the previous period's sparkline points (dashed behind the current ones) and how far back it lies; 0 = off. */
  previousSpark?: Map<string, TimePoint[]> | undefined;
  comparisonSeconds: number;
  latencyAgg: LatencyAgg;
  transactionType: string;
  service: string;
  scope: ApmScope;
}

type Cell = { row: { original: TransactionGroup } };

export function TransactionsTable(p: Props) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const location = useLocation();
  const { search } = useApm();
  const { setApm } = search;
  const [query, setQuery] = useState('');
  const sort = parseTxnSort(search.get(APM_URL.sortField), search.get(APM_URL.sortDirection));
  const pageSize = parseTxnPageSize(search.get(APM_URL.pageSize));
  const sorted = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = (p.groups ?? []).filter((g) => !q || g.name.toLowerCase().includes(q));
    return sortTransactions(filtered, sort, p.latencyAgg);
  }, [p.groups, query, sort.field, sort.direction, p.latencyAgg]); // eslint-disable-line react-hooks/exhaustive-deps
  const page = parsePage(search.get(APM_URL.page), sorted.length, pageSize);
  const rows = useMemo(() => sorted.slice(page * pageSize, (page + 1) * pageSize), [sorted, page, pageSize]);
  const onSort = useCallback(
    ({ sortBy }: { sortBy: Array<{ id: string; desc?: boolean }> }) => {
      const next: TxnSort = sortBy[0]
        ? { field: TXN_SORT_FIELD_OF_COLUMN[sortBy[0].id] ?? DEFAULT_TXN_SORT.field, direction: sortBy[0].desc ? 'desc' : 'asc' }
        : DEFAULT_TXN_SORT;
      if (next.field === sort.field && next.direction === sort.direction) {
        return;
      }
      const isDefault = next.field === DEFAULT_TXN_SORT.field && next.direction === DEFAULT_TXN_SORT.direction;
      setApm({
        [APM_URL.sortField]: isDefault ? undefined : next.field,
        [APM_URL.sortDirection]: isDefault ? undefined : next.direction,
        [APM_URL.page]: undefined,
      });
    },
    [setApm, sort.field, sort.direction]
  );
  const initialSort = useMemo(
    () => [{ id: txnColumnOfField(sort.field), desc: sort.direction === 'desc' }],
    [] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const latencyColumn = LATENCY_AGGS.find((a) => a.value === p.latencyAgg)!.column;
  const detailPath = `${APM_ROUTE}/services/${encodeURIComponent(p.service)}/transactions/view`;

  const columns = useMemo(() => {
    const series = (name: string, pick: (t: TimePoint) => number | null) => {
      const pts = p.spark?.get(name) ?? [];
      return { times: pts.map((t) => t.time), values: pts.map(pick) };
    };
    const metric = (
      text: string,
      s: { times: number[]; values: Array<number | null> },
      color: string,
      name: string,
      pick: (t: TimePoint) => number | null
    ) => (
      <div className={styles.metric}>
        <Spark
          times={s.times}
          values={s.values}
          color={color}
          width={SPARK_COMPACT_WIDTH}
          compare={compareSeries(p.previousSpark?.get(name), p.comparisonSeconds, pick)}
        />
        <span className={styles.metricText}>{text}</span>
      </div>
    );
    return [
      {
        id: 'name',
        sortType: 'basic' as const, // sorting itself is done on the URL state (transactionsTable.ts)
        header: 'Name',
        cell: ({ row }: Cell) => {
          const params = new URLSearchParams(location.search);
          params.set(APM_URL.transactionName, row.original.name);
          params.set(APM_URL.transactionType, p.transactionType);
          // A new group starts at its first sample, with no selection from the previous one.
          [APM_URL.sampleIndex, APM_URL.sampleRangeFrom, APM_URL.sampleRangeTo, APM_URL.traceId, APM_URL.spanId].forEach((k) => params.delete(k));
          return (
            <Link className={styles.name} to={{ pathname: prefixRoute(detailPath), search: params.toString() }}>
              {row.original.name}
            </Link>
          );
        },
      },
      {
        id: 'avgMs',
        sortType: 'basic' as const, // sorting itself is done on the URL state (transactionsTable.ts)
        header: latencyColumn,
        sortDescFirst: true,
        cell: ({ row }: Cell) =>
          metric(formatDuration(latencyOf(row.original, p.latencyAgg)), series(row.original.name, (t) => t.avgMs), theme.visualization.getColorByName('blue'), row.original.name, (t) => t.avgMs),
      },
      {
        id: 'tpm',
        sortType: 'basic' as const, // sorting itself is done on the URL state (transactionsTable.ts)
        header: 'Throughput',
        sortDescFirst: true,
        cell: ({ row }: Cell) =>
          metric(formatThroughput(row.original.tpm), series(row.original.name, (t) => t.tpm), theme.visualization.getColorByName('green'), row.original.name, (t) => t.tpm),
      },
      {
        id: 'failureRate',
        sortType: 'basic' as const, // sorting itself is done on the URL state (transactionsTable.ts)
        header: 'Failed transaction rate',
        sortDescFirst: true,
        cell: ({ row }: Cell) =>
          metric(formatRate(row.original.failureRate), series(row.original.name, (t) => t.failureRate), theme.visualization.getColorByName('red'), row.original.name, (t) => t.failureRate),
      },
      {
        id: 'impact',
        sortType: 'basic' as const, // sorting itself is done on the URL state (transactionsTable.ts)
        header: (
          <Tooltip content={IMPACT_HELP}>
            <span>Impact</span>
          </Tooltip>
        ),
        sortDescFirst: true,
        cell: ({ row }: Cell) => (
          <div className={styles.impactTrack} aria-label={`Impact ${Math.round(row.original.impact)} of 100`}>
            <div className={styles.impactBar} style={{ width: `${Math.max(1, row.original.impact)}%` }} />
          </div>
        ),
      },
      {
        ...ROW_ACTIONS_COLUMN,
        cell: ({ row }: Cell) => (
          <RowActions target={{ kind: 'transaction', service: p.service, name: row.original.name, transactionType: p.transactionType }} />
        ),
      },
    ];
  }, [p.spark, p.previousSpark, p.comparisonSeconds, p.latencyAgg, p.transactionType, p.service, latencyColumn, detailPath, location.search, styles, theme]);

  return (
    <div className={styles.panel} data-testid="apm-transactions">
      <div className={styles.panelHeader}>
        <h3 className={styles.panelTitle}>Transactions</h3>
        {p.source && (
          <Tooltip content={sourceNote(p.source)}>
            <span className={styles.source}>{p.source === 'sm' ? 'spanmetrics' : 'raw spans'}</span>
          </Tooltip>
        )}
      </div>
      <Input
        className={styles.search}
        placeholder="Search transactions by name"
        value={query}
        onChange={(e) => setQuery(e.currentTarget.value)}
        data-testid="apm-transactions-search"
      />
      <div className={p.loading ? styles.stale : undefined}>
        {p.groups && sorted.length === 0 ? (
          <div className={styles.empty}>No transactions found</div>
        ) : (
          <>
            <InteractiveTable
              columns={columns}
              data={rows}
              getRowId={(g: TransactionGroup) => g.name}
              fetchData={onSort}
              initialSortBy={initialSort}
            />
            <div className={styles.pager} data-testid="apm-transactions-pager">
              <span className={styles.pagerLabel}>Rows per page</span>
              <Combobox
                aria-label="Rows per page"
                width={8}
                value={pageSize}
                options={TXN_PAGE_SIZES.map((n) => ({ label: String(n), value: n }))}
                onChange={(o) => setApm({ [APM_URL.pageSize]: o.value === DEFAULT_TXN_PAGE_SIZE ? undefined : String(o.value), [APM_URL.page]: undefined })}
              />
              <Pagination
                currentPage={page + 1}
                numberOfPages={Math.max(1, Math.ceil(sorted.length / pageSize))}
                onNavigate={(n) => setApm({ [APM_URL.page]: n > 1 ? String(n - 1) : undefined })}
                hideWhenSinglePage
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  panel: css`
    padding: ${theme.spacing(2)};
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.background.primary};
    overflow-x: auto;
  `,
  panelHeader: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
    margin-bottom: ${theme.spacing(1)};
  `,
  panelTitle: css`
    margin: 0;
    font-size: ${theme.typography.h6.fontSize};
    font-weight: ${theme.typography.fontWeightMedium};
  `,
  source: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  search: css`
    margin-bottom: ${theme.spacing(1)};
  `,
  name: css`
    color: ${theme.colors.text.link};
    font-weight: ${theme.typography.fontWeightMedium};
    &:hover {
      text-decoration: underline;
    }
  `,
  metric: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
  `,
  metricText: css`
    white-space: nowrap;
    min-width: 64px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  `,
  impactTrack: css`
    width: 72px;
    height: 8px;
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.background.secondary};
  `,
  impactBar: css`
    height: 100%;
    border-radius: ${theme.shape.radius.default};
    background: ${theme.visualization.getColorByName('blue')};
  `,
  stale: css`
    opacity: 0.6;
    transition: opacity 0.2s;
  `,
  pager: css`
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: ${theme.spacing(1)};
    margin-top: ${theme.spacing(1)};
  `,
  pagerLabel: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  empty: css`
    padding: ${theme.spacing(3)};
    text-align: center;
    color: ${theme.colors.text.secondary};
  `,
});
