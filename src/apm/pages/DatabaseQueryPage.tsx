/**
 * One database query: its statement, latency / throughput / failed-rate charts, the services that
 * run it, the transactions (root spans of the traces) that depend on it and its slowest runs.
 * Resolves the query's raw statements once (DC-DB-02); every panel then filters by them.
 */
import React, { useEffect, useMemo } from 'react';
import { css } from '@emotion/css';
import { dateTime, GrafanaTheme2 } from '@grafana/data';
import { Alert, Icon, InteractiveTable, LinkButton, Tooltip, useStyles2, useTheme2 } from '@grafana/ui';
import { locationService } from '@grafana/runtime';
import { Link, useLocation } from 'react-router-dom';
import { useApm } from '../ApmContext';
import { ApmChart, ApmSeries, ApmValueFormat } from '../components/ApmChart';
import { DbStatement } from '../components/DbStatement';
import {
  DbMatch,
  DbSampleRow,
  DbServiceRow,
  DbTransactionRow,
  dbQuerySamplesQuery,
  dbQueryServicesQuery,
  dbQuerySeriesQuery,
  dbQueryStatementsQuery,
  dbQueryTransactionsQuery,
  summarise,
} from '../contracts/databases';
import { APPROXIMATE_NOTE, isProbeRange } from '../contracts/probe';
import { SeriesPoint } from '../contracts/dependencies';
import { pending, useContract } from '../contracts/useContract';
import { databasesLink, dbQueryDiscoverUrl, dbTraceLink } from '../databasesLinks';
import { formatDuration, formatRate, formatThroughput } from '../format';
import { ApmScope } from '../handoff';
import { bucketSeconds, CHART_BUCKETS, rangeSecondsOf } from '../sql/buckets';
import { DEPENDENT_TRACE_SAMPLE, isCommandSystem, MAX_QUERY_STATEMENTS } from '../sql/dbStatement';
import { serviceLink } from './dependencyLinks';

const SOURCE_NOTE = 'From raw spans: the database client spans of this query.';
const LOADING_KEY = 'database-query';
const TRANSACTIONS_NOTE = `Root spans of the newest traces that run this query (a sample), counted per trace.`;

export function DatabaseQueryPage({ hash, system }: { hash: string; system: string }) {
  const styles = useStyles2(getStyles);
  const location = useLocation();
  const { config, view, database, conditions, search, refreshNonce, setLoading } = useApm();
  const { timeRange } = search;
  const rangeSeconds = rangeSecondsOf(timeRange);
  const base = { database, tracesTable: config.logsTable, conditions, rangeSeconds };
  const run = { uid: config.datasourceUid, timeRange, refreshNonce };

  const resolved = useContract(dbQueryStatementsQuery({ ...base, system, hash }), run.uid, timeRange, refreshNonce);
  const match: DbMatch | null = resolved.data
    ? {
        system,
        hash,
        statements: resolved.data.statements,
        services: resolved.data.services,
        spanNames: resolved.data.spanNames,
      }
    : null;
  const bucket = bucketSeconds(rangeSeconds, CHART_BUCKETS);
  const series = useContract(
    match ? dbQuerySeriesQuery({ ...base, match, bucketSeconds: bucket }) : null,
    run.uid,
    timeRange,
    refreshNonce
  );
  const services = useContract(
    match ? dbQueryServicesQuery({ ...base, match }) : null,
    run.uid,
    timeRange,
    refreshNonce
  );
  const transactions = useContract(
    match ? dbQueryTransactionsQuery({ ...base, match }) : null,
    run.uid,
    timeRange,
    refreshNonce
  );
  const samples = useContract(match ? dbQuerySamplesQuery({ ...base, match }) : null, run.uid, timeRange, refreshNonce);
  const busy = resolved.loading || series.loading || services.loading || transactions.loading || samples.loading;
  useEffect(() => setLoading(LOADING_KEY, busy), [busy, setLoading]);
  useEffect(() => () => setLoading(LOADING_KEY, false), [setLoading]);

  const summary = useMemo(
    () => (series.data ? summarise(series.data, rangeSeconds) : undefined),
    [series.data, rangeSeconds]
  );
  const statement = resolved.data?.statements[0] ?? '';
  const shown = resolved.data && isCommandSystem(system) ? resolved.data.normalised : statement;
  const scope: ApmScope = { view, search: search.search, filters: search.filters, timeRange };
  const error = resolved.error ?? series.error;
  return (
    <div className={styles.page} data-testid="apm-database-query">
      <div className={styles.header}>
        <Link className={styles.back} to={databasesLink(location.search)} aria-label="Back to databases">
          <Icon name="arrow-left" /> Databases
        </Link>
        <span className={styles.badge}>{[system, ...(resolved.data?.namespaces ?? [])].join(' / ')}</span>
        {resolved.data && shown && (
          <LinkButton
            className={styles.right}
            size="sm"
            variant="secondary"
            icon="compass"
            onClick={() =>
              locationService.push(
                dbQueryDiscoverUrl(scope, system, shown, {
                  namespaces: resolved.data?.namespaces,
                  spanNames: resolved.data?.spanNames,
                })
              )
            }
          >
            Open in Discover
          </LinkButton>
        )}
      </div>
      {error && (
        <Alert severity="error" title="The query could not be loaded">
          {error}
        </Alert>
      )}
      {resolved.data && resolved.data.statements.length === 0 && (
        <div className={styles.empty}>No spans of this query in the time range.</div>
      )}
      {shown && <DbStatement statement={shown} hideToggle={isCommandSystem(system)} />}
      {resolved.data && !isCommandSystem(system) && resolved.data.statements.length > 1 && (
        <div className={styles.hint}>{variantsHint(resolved.data.statements.length)}</div>
      )}
      {summary && <Stats summary={summary} />}
      <Charts
        points={series.data ?? []}
        bucket={bucket}
        loading={pending(series)}
        approximate={isProbeRange(rangeSeconds)}
      />
      <h3 className={styles.section}>Services running this query</h3>
      <ServicesTable rows={services.data} error={services.error} />
      <h3 className={styles.section}>
        Transactions that depend on it
        <Tooltip content={TRANSACTIONS_NOTE}>
          <Icon name="info-circle" size="sm" aria-label={TRANSACTIONS_NOTE} />
        </Tooltip>
      </h3>
      <TransactionsTable rows={transactions.data} error={transactions.error} />
      <h3 className={styles.section}>Slowest runs</h3>
      <SamplesTable rows={samples.data} error={samples.error} />
    </div>
  );
}

/** "100+" when the statement list hit its LIMIT: the real count is not known. */
function variantsHint(count: number): string {
  const shown = count >= MAX_QUERY_STATEMENTS ? `${count}+` : String(count);
  return `${shown} variants of this statement (literals differ); the most frequent is shown.`;
}

function Stats({ summary }: { summary: ReturnType<typeof summarise> }) {
  const styles = useStyles2(getStyles);
  const items = [
    ['Calls', summary.calls.toLocaleString()],
    ['Latency (avg.)', formatDuration(summary.avgMs)],
    ['Throughput', formatThroughput(summary.throughput)],
    ['Total time', formatDuration(summary.totalMs)],
    ['Failed rate', formatRate(summary.failureRate)],
  ];
  return (
    <div className={styles.stats} data-testid="apm-db-stats">
      {items.map(([label, value]) => (
        <div key={label} className={styles.stat}>
          <div className={styles.statLabel}>{label}</div>
          <div className={styles.statValue}>{value}</div>
        </div>
      ))}
    </div>
  );
}

function Charts({
  points,
  bucket,
  loading,
  approximate,
}: {
  points: SeriesPoint[];
  bucket: number;
  loading: boolean;
  approximate: boolean;
}) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const { search } = useApm();
  const { timeRange } = search;
  const minutes = bucket / 60;
  const onBrush = (from: number, to: number) => {
    const f = dateTime(from);
    const t = dateTime(to);
    search.setTimeRange({ from: f, to: t, raw: { from: f, to: t } });
  };
  const chart = (
    id: string,
    title: string,
    format: ApmValueFormat,
    color: string,
    pick: (p: SeriesPoint) => number | null
  ) => {
    const lines: ApmSeries[] = [{ name: title, color, points: points.map((p) => ({ time: p.time, value: pick(p) })) }];
    return (
      <ApmChart
        data-testid={`apm-db-chart-${id}`}
        title={title}
        series={lines}
        format={format}
        timeRange={timeRange}
        bucketMs={bucket * 1000}
        onBrush={onBrush}
        loading={loading}
        note={approximate ? SOURCE_NOTE + APPROXIMATE_NOTE : SOURCE_NOTE}
      />
    );
  };
  return (
    <div className={styles.charts}>
      {chart('latency', 'Latency', 'duration', theme.visualization.getColorByName('blue'), (p) =>
        p.calls > 0 ? p.totalMs / p.calls : null
      )}
      {chart(
        'throughput',
        'Throughput (tpm)',
        'tpm',
        theme.visualization.getColorByName('green'),
        (p) => p.calls / minutes
      )}
      {chart('failureRate', 'Failed rate', 'percent', theme.visualization.getColorByName('red'), (p) =>
        p.calls > 0 ? p.failures / p.calls : null
      )}
    </div>
  );
}

function ServicesTable({ rows, error }: { rows: DbServiceRow[] | undefined; error?: string }) {
  const location = useLocation();
  const styles = useStyles2(getStyles);
  const columns = useMemo(() => {
    type Cell = { row: { original: DbServiceRow } };
    return [
      {
        id: 'service',
        header: 'Service',
        cell: ({ row }: Cell) => (
          <Link className={styles.link} to={serviceLink(location.search, row.original.service)}>
            {row.original.service}
          </Link>
        ),
      },
      { id: 'calls', header: 'Calls', cell: ({ row }: Cell) => row.original.calls.toLocaleString() },
      { id: 'avg', header: 'Latency (avg.)', cell: ({ row }: Cell) => formatDuration(row.original.avgMs) },
      { id: 'total', header: 'Total time', cell: ({ row }: Cell) => formatDuration(row.original.totalMs) },
      {
        id: 'failed',
        header: 'Failed rate',
        cell: ({ row }: Cell) => formatRate(row.original.calls > 0 ? row.original.failures / row.original.calls : null),
      },
    ];
  }, [styles, location.search]);
  return (
    <Panel rows={rows} error={error} empty="No services in this time range." testId="apm-db-services">
      {(data) => <InteractiveTable columns={columns} data={data} getRowId={(r: DbServiceRow) => r.service} />}
    </Panel>
  );
}

function TransactionsTable({ rows, error }: { rows: DbTransactionRow[] | undefined; error?: string }) {
  const location = useLocation();
  const styles = useStyles2(getStyles);
  const columns = useMemo(() => {
    type Cell = { row: { original: DbTransactionRow } };
    const total = (rows ?? []).reduce((s, r) => s + r.traces, 0);
    return [
      { id: 'name', header: 'Transaction (root span)', cell: ({ row }: Cell) => row.original.name },
      {
        id: 'service',
        header: 'Service',
        cell: ({ row }: Cell) => (
          <Link className={styles.link} to={serviceLink(location.search, row.original.service)}>
            {row.original.service}
          </Link>
        ),
      },
      { id: 'traces', header: 'Sampled traces', cell: ({ row }: Cell) => row.original.traces.toLocaleString() },
      {
        id: 'share',
        header: 'Share of sample',
        cell: ({ row }: Cell) => (total > 0 ? `${((row.original.traces / total) * 100).toFixed(1)}%` : ''),
      },
      { id: 'avg', header: 'Duration (avg.)', cell: ({ row }: Cell) => formatDuration(row.original.avgMs) },
    ];
  }, [styles, location.search, rows]);
  return (
    <Panel rows={rows} error={error} empty="No traces in this time range." testId="apm-db-transactions">
      {(data) => (
        <>
          <div className={styles.hint}>{sampleCaption(data)}</div>
          <InteractiveTable
            columns={columns}
            data={data}
            getRowId={(r: DbTransactionRow) => `${r.service}\u0000${r.name}`}
          />
        </>
      )}
    </Panel>
  );
}

/** The sample the counts come from, named in the panel (not only in the tooltip). */
function sampleCaption(rows: DbTransactionRow[]): string {
  const total = rows.reduce((s, r) => s + r.traces, 0);
  return `${total.toLocaleString()} sampled traces (the newest ${DEPENDENT_TRACE_SAMPLE.toLocaleString()} that run this query); counts and shares are of the sample`;
}

function SamplesTable({ rows, error }: { rows: DbSampleRow[] | undefined; error?: string }) {
  const location = useLocation();
  const styles = useStyles2(getStyles);
  const columns = useMemo(() => {
    type Cell = { row: { original: DbSampleRow } };
    return [
      {
        id: 'trace',
        header: 'Trace',
        cell: ({ row }: Cell) => (
          <Link className={styles.link} to={dbTraceLink(location.search, row.original.traceId, row.original.spanId)}>
            {row.original.traceId.slice(0, 16)}
          </Link>
        ),
      },
      {
        id: 'time',
        header: 'Time',
        cell: ({ row }: Cell) => dateTime(row.original.time).format('YYYY-MM-DD HH:mm:ss'),
      },
      { id: 'service', header: 'Service', cell: ({ row }: Cell) => row.original.service },
      { id: 'duration', header: 'Duration', cell: ({ row }: Cell) => formatDuration(row.original.durationMs) },
      {
        id: 'status',
        header: 'Status',
        cell: ({ row }: Cell) => {
          if (!row.original.failed) {
            return 'OK';
          }
          const message = row.original.statusMessage;
          return message ? (
            <Tooltip content={message}>
              <span className={styles.statusMessage}>{`Error: ${message}`}</span>
            </Tooltip>
          ) : (
            'Error'
          );
        },
      },
    ];
  }, [styles, location.search]);
  return (
    <Panel rows={rows} error={error} empty="No runs in this time range." testId="apm-db-samples">
      {(data) => <InteractiveTable columns={columns} data={data} getRowId={(r: DbSampleRow) => r.spanId} />}
    </Panel>
  );
}

/** Error / empty / loading handling every table shares. */
function Panel<T>({
  rows,
  error,
  empty,
  testId,
  children,
}: {
  rows: T[] | undefined;
  error?: string;
  empty: string;
  testId: string;
  children: (rows: T[]) => React.ReactNode;
}) {
  const styles = useStyles2(getStyles);
  if (error) {
    return (
      <Alert severity="error" title="Could not be loaded">
        {error}
      </Alert>
    );
  }
  if (rows && rows.length === 0) {
    return <div className={styles.empty}>{empty}</div>;
  }
  return <div data-testid={testId}>{rows && children(rows)}</div>;
}

const getStyles = (theme: GrafanaTheme2) => ({
  page: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(1)};
  `,
  header: css`
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: ${theme.spacing(1.5)};
  `,
  back: css`
    display: inline-flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
    color: ${theme.colors.text.secondary};
    &:hover {
      color: ${theme.colors.text.primary};
    }
  `,
  badge: css`
    padding: 0 ${theme.spacing(0.75)};
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.background.secondary};
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  right: css`
    margin-left: auto;
  `,
  hint: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  stats: css`
    display: flex;
    flex-wrap: wrap;
    gap: ${theme.spacing(3)};
    padding: ${theme.spacing(1, 0)};
  `,
  stat: css`
    min-width: 96px;
  `,
  statLabel: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  statValue: css`
    font-size: ${theme.typography.h4.fontSize};
    font-variant-numeric: tabular-nums;
  `,
  charts: css`
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
    gap: ${theme.spacing(1)};
  `,
  section: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
    margin: ${theme.spacing(1, 0, 0)};
    font-size: ${theme.typography.h5.fontSize};
  `,
  statusMessage: css`
    display: inline-block;
    max-width: 320px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    vertical-align: bottom;
  `,
  link: css`
    color: ${theme.colors.text.link};
    &:hover {
      text-decoration: underline;
    }
  `,
  empty: css`
    padding: ${theme.spacing(3)};
    text-align: center;
    color: ${theme.colors.text.secondary};
  `,
});
