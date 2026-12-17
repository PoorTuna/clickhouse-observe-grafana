/**
 * One dependency (feature 11; APM-DEPMAP-03/04): Overview (latency, throughput and failed-rate
 * charts, the upstream services) and Operations (its span names). Every state lives in the URL:
 * the tab is the route, the dependency is `dep`.
 */
import React, { useEffect, useMemo } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Alert, Icon, IconButton, Tab, TabsBar, useStyles2 } from '@grafana/ui';
import { locationService } from '@grafana/runtime';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useApm } from '../ApmContext';
import { ComparisonSelect } from '../components/ComparisonSelect';
import { DependencyCharts } from '../components/DependencyCharts';
import { DependencyName } from '../components/DependencyName';
import { DependencyTable } from '../components/DependencyTable';
import { dependencySeriesQuery } from '../contracts/dependencies';
import { dependencyMetadataQuery, DetailRow, operationsQuery, upstreamServicesQuery } from '../contracts/dependencyDetail';
import { useContract } from '../contracts/useContract';
import { dependencyDiscoverUrl } from '../dependencyHandoff';
import { ApmScope } from '../handoff';
import { bucketSeconds, rangeSecondsOf, SPARKLINE_BUCKETS } from '../sql/buckets';
import { dependencyLink, inventoryLink, serviceLink } from './dependencyLinks';

export type DetailTab = 'overview' | 'operations';

const TABS: Array<{ id: DetailTab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'operations', label: 'Operations' },
];

export function DependencyDetail({ tab, name }: { tab: DetailTab; name: string }) {
  const styles = useStyles2(getStyles);
  const location = useLocation();
  const navigate = useNavigate();
  const { config, view, database, conditions, search, refreshNonce } = useApm();
  const meta = useContract(
    dependencyMetadataQuery({ database, tracesTable: config.logsTable, conditions, name }),
    config.datasourceUid,
    search.timeRange,
    refreshNonce
  );
  const scope: ApmScope = { view, search: search.search, filters: search.filters, timeRange: search.timeRange };
  const type = meta.data ? [meta.data.type, meta.data.subtype].filter(Boolean).join('/') : '';
  return (
    <div className={styles.page} data-testid="apm-dependency">
      <div className={styles.header}>
        <Link className={styles.back} to={inventoryLink(location.search)} aria-label="Back to dependencies">
          <Icon name="arrow-left" /> Dependencies
        </Link>
        <h2 className={styles.title}>{name}</h2>
        {type && <span className={styles.badge}>{type}</span>}
        <IconButton name="compass" tooltip="Open the exit spans in Discover" onClick={() => locationService.push(dependencyDiscoverUrl(scope, name))} />
        <div className={styles.right}>
          <ComparisonSelect />
        </div>
      </div>
      <TabsBar>
        {TABS.map((t) => (
          <Tab key={t.id} label={t.label} active={tab === t.id} onChangeTab={() => navigate(dependencyLink(location.search, t.id, name))} />
        ))}
      </TabsBar>
      {tab === 'overview' ? <Overview name={name} /> : <Operations name={name} />}
    </div>
  );
}

function Overview({ name }: { name: string }) {
  const styles = useStyles2(getStyles);
  return (
    <>
      <DependencyCharts name={name} loadingKey="dependency-charts" />
      <h3 className={styles.section}>Upstream services</h3>
      <UpstreamServices name={name} />
    </>
  );
}

function UpstreamServices({ name }: { name: string }) {
  const location = useLocation();
  const { config, database, conditions, search, refreshNonce, setLoading } = useApm();
  const { timeRange } = search;
  const rangeSeconds = rangeSecondsOf(timeRange);
  const base = { database, tracesTable: config.logsTable, conditions };
  const table = useContract(upstreamServicesQuery({ ...base, name, rangeSeconds }), config.datasourceUid, timeRange, refreshNonce);
  const bucket = bucketSeconds(rangeSeconds, SPARKLINE_BUCKETS);
  const spark = useContract(
    table.data ? dependencySeriesQuery({ ...base, bucketSeconds: bucket, by: 'service', scope: { destinations: [name], aliases: true } }) : null,
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  useEffect(() => setLoading('dependency-upstream', table.loading || spark.loading), [table.loading, spark.loading, setLoading]);
  useEffect(() => () => setLoading('dependency-upstream', false), [setLoading]);
  const renderName = useMemo(
    () =>
      function Name(row: DetailRow) {
        return <DependencyName name={row.name} isService to={serviceLink(location.search, row.name)} />;
      },
    [location.search]
  );
  return (
    <TableState table={table} testId="apm-dep-upstream" emptyText="No upstream services in this time range.">
      {(rows) => <DependencyTable rows={rows} nameHeader="Service" renderName={renderName} series={spark.data} bucketSeconds={bucket} />}
    </TableState>
  );
}

function Operations({ name }: { name: string }) {
  const location = useLocation();
  const { config, database, conditions, search, refreshNonce, setLoading } = useApm();
  const { timeRange } = search;
  const rangeSeconds = rangeSecondsOf(timeRange);
  const base = { database, tracesTable: config.logsTable, conditions };
  const table = useContract(operationsQuery({ ...base, name, rangeSeconds }), config.datasourceUid, timeRange, refreshNonce);
  const bucket = bucketSeconds(rangeSeconds, SPARKLINE_BUCKETS);
  const spark = useContract(
    table.data ? dependencySeriesQuery({ ...base, bucketSeconds: bucket, by: 'span', scope: { destinations: [name], aliases: true } }) : null,
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  useEffect(() => setLoading('dependency-operations', table.loading || spark.loading), [table.loading, spark.loading, setLoading]);
  useEffect(() => () => setLoading('dependency-operations', false), [setLoading]);
  const renderName = useMemo(
    () =>
      function Name(row: DetailRow) {
        return <DependencyName name={row.name} to={dependencyLink(location.search, 'operation', name, row.name)} />;
      },
    [location.search, name]
  );
  return (
    <TableState table={table} testId="apm-dep-operations" emptyText="No operations in this time range.">
      {(rows) => <DependencyTable rows={rows} nameHeader="Span name" renderName={renderName} series={spark.data} bucketSeconds={bucket} />}
    </TableState>
  );
}

/** Error / empty / stale handling every detail table shares. */
function TableState({
  table,
  testId,
  emptyText,
  children,
}: {
  table: { data: DetailRow[] | undefined; loading: boolean; error: string | undefined };
  testId: string;
  emptyText: string;
  children: (rows: DetailRow[]) => React.ReactNode;
}) {
  const styles = useStyles2(getStyles);
  if (table.error) {
    return (
      <Alert severity="error" title="Could not be loaded">
        {table.error}
      </Alert>
    );
  }
  if (table.data && table.data.length === 0) {
    return <div className={styles.empty}>{emptyText}</div>;
  }
  return (
    <div className={table.loading ? styles.stale : undefined} data-testid={testId}>
      {table.data && children(table.data)}
    </div>
  );
}

export const getStyles = (theme: GrafanaTheme2) => ({
  page: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(2)};
  `,
  header: css`
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: ${theme.spacing(2)};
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
  title: css`
    margin: 0;
    font-size: ${theme.typography.h3.fontSize};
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
  section: css`
    margin: ${theme.spacing(1, 0, 0)};
    font-size: ${theme.typography.h5.fontSize};
  `,
  empty: css`
    padding: ${theme.spacing(3)};
    text-align: center;
    color: ${theme.colors.text.secondary};
  `,
  stale: css`
    opacity: 0.6;
    transition: opacity 0.2s;
  `,
});
