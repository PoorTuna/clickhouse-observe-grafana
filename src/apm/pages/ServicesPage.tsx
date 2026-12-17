/**
 * Service inventory (feature 1; behaviour-global-inventory.md GLOBAL-04/05, contracts DC-INV-01/02):
 * every service with traffic in the range, its main transaction type and latency, throughput and
 * failed-transaction rate, each with a sparkline. Name links to the service overview, keeping the
 * search context; hovering a name offers Observe's filter for / out / copy.
 */
import React, { useCallback, useEffect, useMemo } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import {
  Alert,
  Combobox,
  Icon,
  InteractiveTable,
  Input,
  LoadingPlaceholder,
  Pagination,
  Toggletip,
  Tooltip,
  useStyles2,
  useTheme2,
} from '@grafana/ui';
import { Link, useLocation } from 'react-router-dom';
import { prefixRoute } from '../../utils/utils.routing';
import { useApm } from '../ApmContext';
import { HealthBadge } from '../baseline/HealthBadge';
import { useBaseline } from '../baseline/useBaseline';
import { ServiceAlertBadge } from '../alerts/ServiceAlertBadge';
import { useFiringAlerts } from '../alerts/useFiringAlerts';
import { CellActions } from '../components/CellActions';
import { ComparisonSelect } from '../components/ComparisonSelect';
import { MetricDelta } from '../components/MetricDelta';
import { ROW_ACTIONS_COLUMN, RowActions } from '../components/RowActions';
import { Spark } from '../components/Spark';
import { APM_ROUTE, APM_URL } from '../constants';
import { serviceInventoryQuery, serviceSparklinesQuery, ServiceRow, SparkPoint } from '../contracts/inventory';
import { APPROXIMATE_NOTE, isProbeRange } from '../contracts/probe';
import { useContract } from '../contracts/useContract';
import { formatDuration, formatRate, formatThroughput } from '../format';
import { bucketSeconds, rangeSecondsOf, SPARKLINE_BUCKETS } from '../sql/buckets';
import {
  AlertCounts,
  DEFAULT_SERVICE_SORT,
  environmentsLabel,
  filterServices,
  HealthScores,
  parseServiceSort,
  SERVICE_SORT_FIELD_OF_COLUMN,
  ServiceSort,
  sortServices,
} from '../servicesTable';
import { DEFAULT_TRACE_PAGE_SIZE, parsePage, parsePageSize, TRACE_PAGE_SIZES } from '../tracesTable';
import { compareSeries } from '../comparisonDelta';
import { maxServicesOf, useApmSettings } from '../settings';
import { comparisonOf, shiftRange } from './ServicePage';

/** Icon beside the runtime / language name in the Name cell. */
const RUNTIME_ICON = 'brackets-curly';

const METRIC_HELP = [
  { name: 'Latency (avg.)', text: "the average duration of the service's root transactions (requests) in the range." },
  { name: 'Throughput', text: 'transactions per minute over the range.' },
  { name: 'Failed transaction rate', text: 'failed transactions divided by failed plus successful ones; unknown outcomes are not counted.' },
  { name: 'Environment', text: 'the deployment.environment values the service reported; hover the badge for the list.' },
];

/** Sparklines are fetched for at most this many services (the table's first pages). */
const SPARKLINE_SERVICES = 100;

export function ServicesPage() {
  const styles = useStyles2(getStyles);
  const { config, database, conditions, search, refreshNonce, setLoading } = useApm();
  const settings = useApmSettings();
  const { timeRange } = search;
  const alertCounts = useFiringAlerts(refreshNonce, search.environment);
  const health = useBaseline();
  const rangeSeconds = rangeSecondsOf(timeRange);
  const input = { database, tracesTable: config.logsTable, conditions, rangeSeconds };

  const table = useContract(serviceInventoryQuery(input), config.datasourceUid, timeRange, refreshNonce);
  const byThroughput = useMemo(() => sortServices(table.data ?? [], DEFAULT_SERVICE_SORT), [table.data]);
  const services = byThroughput.slice(0, SPARKLINE_SERVICES).map((r) => r.service);
  const { setApm } = search;
  const sort = parseServiceSort(search.get(APM_URL.sortField), search.get(APM_URL.sortDirection));
  const pageSize = parsePageSize(search.get(APM_URL.pageSize));
  const nameQuery = search.get(APM_URL.serviceQuery) ?? '';
  const maxServices = maxServicesOf(settings);
  // The inventory cap keeps the busiest services (Kibana's composite size), before the name filter.
  const capped = useMemo(() => byThroughput.slice(0, maxServices), [byThroughput, maxServices]);
  const rows = useMemo(
    () => sortServices(filterServices(capped, nameQuery), sort, alertCounts, health),
    [capped, nameQuery, sort.field, sort.direction, alertCounts, health] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const page = parsePage(search.get(APM_URL.page), rows.length, pageSize);
  const pageRows = useMemo(() => rows.slice(page * pageSize, (page + 1) * pageSize), [rows, page, pageSize]);
  const onSort = useCallback(
    ({ sortBy }: { sortBy: Array<{ id: string; desc?: boolean }> }) => {
      const next: ServiceSort = sortBy[0]
        ? {
            field: SERVICE_SORT_FIELD_OF_COLUMN[sortBy[0].id] ?? DEFAULT_SERVICE_SORT.field,
            direction: sortBy[0].desc ? 'desc' : 'asc',
          }
        : DEFAULT_SERVICE_SORT;
      if (next.field === sort.field && next.direction === sort.direction) {
        return;
      }
      const isDefault = next.field === DEFAULT_SERVICE_SORT.field && next.direction === DEFAULT_SERVICE_SORT.direction;
      setApm({
        [APM_URL.sortField]: isDefault ? undefined : next.field,
        [APM_URL.sortDirection]: isDefault ? undefined : next.direction,
        [APM_URL.page]: undefined,
      });
    },
    [setApm, sort.field, sort.direction]
  );
  const initialSort = useMemo(
    () => [
      {
        id: Object.keys(SERVICE_SORT_FIELD_OF_COLUMN).find((k) => SERVICE_SORT_FIELD_OF_COLUMN[k] === sort.field)!,
        desc: sort.direction === 'desc',
      },
    ],
    [] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const spark = useContract(
    services.length > 0 ? serviceSparklinesQuery({ ...input, services, bucketSeconds: bucketSeconds(rangeSeconds, SPARKLINE_BUCKETS) }) : null,
    config.datasourceUid,
    timeRange,
    refreshNonce
  );

  // The previous period: the same contracts on the shifted range (same duration, so the same probe mode); only when comparison is on.
  const comparison = comparisonOf(search.get(APM_URL.comparison), timeRange);
  const previousRange = useMemo(() => shiftRange(timeRange, comparison.seconds), [timeRange, comparison.seconds]);
  const previousTable = useContract(comparison.seconds > 0 ? serviceInventoryQuery(input) : null, config.datasourceUid, previousRange, refreshNonce);
  const previousSpark = useContract(
    comparison.seconds > 0 && services.length > 0
      ? serviceSparklinesQuery({ ...input, services, bucketSeconds: bucketSeconds(rangeSeconds, SPARKLINE_BUCKETS) })
      : null,
    config.datasourceUid,
    previousRange,
    refreshNonce
  );
  const previous = useMemo<PreviousServices | undefined>(
    () =>
      comparison.seconds > 0
        ? { seconds: comparison.seconds, rows: new Map((previousTable.data ?? []).map((r) => [r.service, r])), spark: previousSpark.data }
        : undefined,
    [comparison.seconds, previousTable.data, previousSpark.data]
  );

  const loading = table.loading || spark.loading || previousTable.loading || previousSpark.loading;
  useEffect(() => setLoading('inventory', loading), [loading, setLoading]);
  useEffect(() => () => setLoading('inventory', false), [setLoading]);

  const columns = useServiceColumns(spark.data, alertCounts, sort.field === 'alerts', previous, health);

  if (table.error) {
    return (
      <Alert severity="error" title="Services could not be loaded">
        {table.error}
      </Alert>
    );
  }
  if (!table.data) {
    return <LoadingPlaceholder text="Loading services…" data-testid="apm-services-loading" />;
  }
  if (table.data.length === 0) {
    return (
      <div className={styles.empty} data-testid="apm-services-empty">
        No services found in this time range. Try a longer range or remove filters.
      </div>
    );
  }
  return (
    <div className={table.loading ? styles.stale : undefined} data-testid="apm-services">
      <div className={styles.caption}>
        <Input
          className={styles.searchBox}
          prefix={<Icon name="search" />}
          placeholder="Search services by name"
          aria-label="Search services by name"
          data-testid="apm-services-search"
          value={nameQuery}
          onChange={(e) => setApm({ [APM_URL.serviceQuery]: e.currentTarget.value || undefined, [APM_URL.page]: undefined })}
        />
        {rows.length} services
        <MetricsHelp />
        <span className={styles.comparison}>
          <ComparisonSelect />
        </span>
        {table.source && (
          <Tooltip content={sourceNote(table.source, rangeSeconds)}>
            <Icon name="info-circle" size="sm" className={styles.info} aria-label={sourceNote(table.source, rangeSeconds)} />
          </Tooltip>
        )}
      </div>
      {rows.length === 0 && (
        <div className={styles.empty} data-testid="apm-services-no-match">
          No services found
        </div>
      )}
      <InteractiveTable columns={columns} data={pageRows} getRowId={(r: ServiceRow) => r.service} fetchData={onSort} initialSortBy={initialSort} />
      <div className={styles.pager} data-testid="apm-services-pager">
        <span className={styles.pagerLabel}>Rows per page</span>
        <Combobox
          aria-label="Rows per page"
          width={8}
          value={pageSize}
          options={TRACE_PAGE_SIZES.map((n) => ({ label: String(n), value: n }))}
          onChange={(o) =>
            setApm({
              [APM_URL.pageSize]: o.value === DEFAULT_TRACE_PAGE_SIZE ? undefined : String(o.value),
              [APM_URL.page]: undefined,
            })
          }
        />
        <Pagination
          currentPage={page + 1}
          numberOfPages={Math.max(1, Math.ceil(rows.length / pageSize))}
          onNavigate={(p) => setApm({ [APM_URL.page]: p > 1 ? String(p - 1) : undefined })}
          hideWhenSinglePage
        />
      </div>
    </div>
  );
}

/** The previous period of the inventory (comparison on): its rows and sparkline points, keyed by service. */
interface PreviousServices {
  seconds: number;
  rows: Map<string, ServiceRow>;
  spark: Map<string, SparkPoint[]> | undefined;
}

function useServiceColumns(
  spark: Map<string, SparkPoint[]> | undefined,
  alertCounts: AlertCounts,
  sortedByAlerts: boolean,
  previous: PreviousServices | undefined,
  health: HealthScores
) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const { search } = useApm();
  const location = useLocation();
  // Sorting itself is done on the URL state (servicesTable.ts).
  return useMemo(() => {
    const series = (service: string, pick: (p: SparkPoint) => number | null) => {
      const pts = spark?.get(service) ?? [];
      return { times: pts.map((p) => p.time), values: pts.map(pick) };
    };
    const metricCell = (
      text: string,
      s: { times: number[]; values: Array<number | null> },
      color: string,
      service: string,
      pick: (p: SparkPoint) => number | null,
      delta: { current: number | null; previous: number | null | undefined; higherIsWorse?: boolean }
    ) => (
      <div className={styles.metric}>
        <Spark times={s.times} values={s.values} color={color} compare={compareSeries(previous?.spark?.get(service), previous?.seconds ?? 0, pick)} />
        <span className={styles.metricText}>
          {text}
          {previous && <MetricDelta {...delta} />}
        </span>
      </div>
    );
    // Kibana shows the Alerts column only when an alert is active.
    const alertsColumn = {
      id: 'alerts',
      header: 'Alerts',
      sortType: 'basic' as const,
      sortDescFirst: true,
      cell: ({ row }: { row: { original: ServiceRow } }) => (
        <ServiceAlertBadge service={row.original.service} count={alertCounts.get(row.original.service) ?? 0} />
      ),
    };
    const healthColumn = {
      id: 'health',
      header: 'Health',
      sortType: 'basic' as const,
      sortDescFirst: true,
      cell: ({ row }: { row: { original: ServiceRow } }) => <HealthBadge health={health.get(row.original.service)} />,
    };
    return [
      {
        id: 'service',
        header: 'Name',
        sortType: 'basic' as const,
        cell: ({ row }: { row: { original: ServiceRow } }) => {
          const r = row.original;
          const params = new URLSearchParams(location.search);
          params.set(APM_URL.transactionType, r.transactionType);
          return (
            <CellActions field="ServiceName" fieldLabel="Service" value={r.service} addFilter={(p) => search.addFilters([p])}>
              <Link
                className={styles.name}
                to={{
                  pathname: prefixRoute(`${APM_ROUTE}/services/${encodeURIComponent(r.service)}/overview`),
                  search: params.toString(),
                }}
              >
                {r.service}
              </Link>
              {r.language && (
                <span className={styles.lang} data-testid="apm-service-runtime">
                  <Icon name={RUNTIME_ICON} size="xs" /> {r.language}
                </span>
              )}
            </CellActions>
          );
        },
      },
      {
        id: 'environments',
        header: 'Environment',
        disableSortBy: true,
        cell: ({ row }: { row: { original: ServiceRow } }) => {
          const env = environmentsLabel(row.original.environments);
          if (env.names) {
            return (
              <Tooltip content={env.names.join(', ')}>
                <span className={styles.envBadge} data-testid="apm-service-env-badge">
                  {env.text}
                </span>
              </Tooltip>
            );
          }
          return row.original.environments.length === 0 ? <span className={styles.muted}>{env.text}</span> : env.text;
        },
      },
      {
        id: 'transactionType',
        header: 'Transaction type',
        sortType: 'basic' as const,
      },
      {
        id: 'latencyMs',
        header: 'Latency (avg.)',
        sortType: 'basic' as const,
        sortDescFirst: true,
        cell: ({ row }: { row: { original: ServiceRow } }) =>
          metricCell(
            formatDuration(row.original.latencyMs),
            series(row.original.service, (p) => p.latencyMs),
            theme.visualization.getColorByName('blue'),
            row.original.service,
            (p) => p.latencyMs,
            { current: row.original.latencyMs, previous: previous?.rows.get(row.original.service)?.latencyMs, higherIsWorse: true }
          ),
      },
      {
        id: 'throughput',
        header: 'Throughput',
        sortType: 'basic' as const,
        sortDescFirst: true,
        cell: ({ row }: { row: { original: ServiceRow } }) =>
          metricCell(
            formatThroughput(row.original.throughput),
            series(row.original.service, (p) => p.throughput),
            theme.visualization.getColorByName('green'),
            row.original.service,
            (p) => p.throughput,
            { current: row.original.throughput, previous: previous?.rows.get(row.original.service)?.throughput }
          ),
      },
      {
        id: 'failureRate',
        header: 'Failed transaction rate',
        sortType: 'basic' as const,
        sortDescFirst: true,
        cell: ({ row }: { row: { original: ServiceRow } }) =>
          metricCell(
            formatRate(row.original.failureRate),
            series(row.original.service, (p) => p.failureRate),
            theme.visualization.getColorByName('red'),
            row.original.service,
            (p) => p.failureRate,
            { current: row.original.failureRate, previous: previous?.rows.get(row.original.service)?.failureRate, higherIsWorse: true }
          ),
      },
    ]
      .concat(health.size > 0 ? [healthColumn] : [])
      .concat(alertCounts.size > 0 || sortedByAlerts ? [alertsColumn] : [])
      .concat([
        { ...ROW_ACTIONS_COLUMN, cell: ServiceActionsCell },
      ]);
  }, [spark, styles, theme, search, location.search, alertCounts, sortedByAlerts, previous, health]);
}

/**
 * The row Actions cell, defined once: an inline cell changes identity whenever the columns rebuild (alert
 * counts, baseline, comparison arriving), which remounts it and closes an open menu.
 */
function ServiceActionsCell({ row }: { row: { original: ServiceRow } }) {
  return <RowActions target={{ kind: 'service', service: row.original.service, transactionType: row.original.transactionType }} />;
}

/** Kibana's "What are these metrics?" help popover. */
function MetricsHelp() {
  const styles = useStyles2(getStyles);
  return (
    <Toggletip
      title="What are these metrics?"
      content={
        <ul className={styles.help} data-testid="apm-services-help">
          {METRIC_HELP.map((h) => (
            <li key={h.name}>
              <strong>{h.name}</strong>: {h.text}
            </li>
          ))}
        </ul>
      }
    >
      <button type="button" className={styles.helpLink} data-testid="apm-services-help-link">
        What are these metrics?
      </button>
    </Toggletip>
  );
}

function sourceNote(source: string, rangeSeconds: number): string {
  if (source !== 'sm') {
    return 'From raw spans: the search or filters use span fields the spanmetrics do not have.';
  }
  const note = 'From the collector’s spanmetrics (about a minute behind), plus raw spans for root spans spanmetrics cannot see.';
  return isProbeRange(rangeSeconds) ? note + APPROXIMATE_NOTE : note;
}

const getStyles = (theme: GrafanaTheme2) => ({
  caption: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    margin-bottom: ${theme.spacing(1)};
  `,
  comparison: css`
    margin-left: auto;
  `,
  searchBox: css`
    width: 260px;
    max-width: 100%;
    margin-right: ${theme.spacing(1)};
  `,
  envBadge: css`
    padding: 0 ${theme.spacing(0.75)};
    border-radius: ${theme.shape.radius.pill};
    background: ${theme.colors.background.secondary};
    cursor: default;
  `,
  help: css`
    margin: 0;
    padding-left: ${theme.spacing(2)};
    max-width: 360px;
  `,
  helpLink: css`
    background: none;
    border: 0;
    padding: 0;
    color: ${theme.colors.text.link};
    cursor: pointer;
    font-size: inherit;
    &:hover {
      text-decoration: underline;
    }
  `,
  info: css`
    color: ${theme.colors.text.secondary};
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
    padding: ${theme.spacing(4)};
    text-align: center;
    color: ${theme.colors.text.secondary};
  `,
  name: css`
    color: ${theme.colors.text.link};
    font-weight: ${theme.typography.fontWeightMedium};
    &:hover {
      text-decoration: underline;
    }
  `,
  lang: css`
    margin-left: ${theme.spacing(1)};
    padding: 0 ${theme.spacing(0.5)};
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.background.secondary};
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  muted: css`
    color: ${theme.colors.text.secondary};
  `,
  metric: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
  `,
  metricText: css`
    min-width: 72px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  `,
});
