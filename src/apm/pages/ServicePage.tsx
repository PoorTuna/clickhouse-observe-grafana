/**
 * One service (behaviour-service-overview.md OVR-01..03): header with the service name, its tabs,
 * and the transaction type and comparison selects every tab shares. Tabs of later phases show a
 * placeholder.
 */
import React from 'react';
import { css } from '@emotion/css';
import { dateTime, GrafanaTheme2, TimeRange } from '@grafana/data';
import { Combobox, Icon, LoadingPlaceholder, Tab, TabsBar, useStyles2 } from '@grafana/ui';
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { prefixRoute } from '../../utils/utils.routing';
import { useApm } from '../ApmContext';
import { APM_ROUTE, APM_URL } from '../constants';
import { transactionTypesQuery } from '../contracts/serviceOverview';
import { serviceTabsQuery, ServiceTabsData } from '../contracts/serviceTabs';
import { useContract } from '../contracts/useContract';
import { rangeSecondsOf } from '../sql/buckets';
import { AlertsMenu } from '../alerts/AlertsMenu';
import { ServiceHeaderAlertBadge } from '../alerts/ServiceAlertBadge';
import { ServiceMetadataBadges } from '../components/ServiceMetadataBadges';
import { ServiceAlertsTab } from '../alerts/ServiceAlertsTab';
import { ServiceDashboardsTab } from './ServiceDashboardsTab';
import { InfrastructureTab } from './InfrastructureTab';
import { MetricsTab } from './MetricsTab';
import { ErrorGroupPage } from './ErrorGroupPage';
import { ErrorsTab } from './ErrorsTab';
import { ServiceDependenciesTab } from './ServiceDependenciesTab';
import { useLogsScope } from '../state/useLogsScope';
import { ServiceLogsTab } from './ServiceLogsTab';
import { ServiceOverview } from './ServiceOverview';
import { TransactionPage } from './TransactionPage';
import { TransactionsTab } from './TransactionsTab';

const SERVICE_TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'transactions', label: 'Transactions' },
  { id: 'dependencies', label: 'Dependencies' },
  { id: 'errors', label: 'Errors' },
  { id: 'metrics', label: 'Metrics' },
  { id: 'infrastructure', label: 'Infrastructure' },
  { id: 'logs', label: 'Logs' },
  { id: 'alerts', label: 'Alerts' },
  { id: 'dashboards', label: 'Dashboards' },
] as const;

/** Comparison offsets (Kibana's "Day before" / "Week before"); the exporter keeps 72 h. */
export const COMPARISONS = [
  { value: 'off', label: 'No comparison', seconds: 0 },
  { value: '1d', label: 'Day before', seconds: 86_400 },
  { value: '1w', label: 'Week before', seconds: 7 * 86_400 },
] as const;

/** Raw spans are kept 72 h (otel_traces TTL 3 days); a comparison window older than that is empty. */
const COMPARISON_RETENTION_HOURS = 72;
/** Ranges up to this default to "Day before", longer ones to "Week before". */
const COMPARISON_DEFAULT_DAY_MAX_SECONDS = 86_400;
const NO_TYPE_LABEL = 'No transaction type available';

export function ServicePage() {
  const styles = useStyles2(getStyles);
  const service = decodeURIComponent(useParams().service ?? '');
  const location = useLocation();
  const navigate = useNavigate();
  const { config, database, search, refreshNonce } = useApm();
  const logs = useLogsScope();
  const types = useContract(
    transactionTypesQuery({ database, tracesTable: config.logsTable, service }),
    config.datasourceUid,
    search.timeRange,
    refreshNonce
  );
  const transactionType = search.get(APM_URL.transactionType) ?? types.data?.[0];
  const tabsData = useContract(serviceTabsQuery({ database, service }), config.datasourceUid, search.timeRange, refreshNonce);
  const typesPending = types.data === undefined && !types.error;
  const noTypes = types.data !== undefined && types.data.length === 0 && transactionType === undefined;
  const comparison = comparisonOf(search.get(APM_URL.comparison), search.timeRange);
  const base = `${APM_ROUTE}/services/${encodeURIComponent(service)}`;
  /** The type-dependent children wait for the types: a placeholder while they load, an empty state when none exist. */
  const typed = (render: (type: string) => React.ReactElement) =>
    transactionType !== undefined ? (
      render(transactionType)
    ) : noTypes ? (
      <div className={styles.empty} data-testid="apm-no-txn-types">
        {NO_TYPE_LABEL} for this service in the time range
      </div>
    ) : (
      <LoadingPlaceholder text="Loading transaction types..." />
    );
  const tab = location.pathname.split(`/services/`)[1]?.split('/')[1] ?? 'overview';

  return (
    <div className={styles.page} data-testid="apm-service">
      <div className={styles.header}>
        <Link className={styles.back} to={{ pathname: prefixRoute(`${APM_ROUTE}/services`), search: location.search }}>
          <Icon name="arrow-left" /> Services
        </Link>
        <h2 className={styles.title}>{service}</h2>
        <ServiceHeaderAlertBadge service={service} />
        <ServiceMetadataBadges service={service} />
        <div className={styles.controls}>
          <label className={styles.label} htmlFor="apm-txn-type">
            Transaction type
          </label>
          <Combobox
            id="apm-txn-type"
            width={20}
            value={noTypes ? NO_TYPE_LABEL : (transactionType ?? null)}
            disabled={noTypes || typesPending}
            placeholder={typesPending ? 'Loading...' : undefined}
            options={(noTypes ? [NO_TYPE_LABEL] : (types.data ?? [])).map((t) => ({ value: t, label: t }))}
            onChange={(o) => search.setApm({ [APM_URL.transactionType]: o.value })}
          />
          <label className={styles.label} htmlFor="apm-comparison">
            Comparison
          </label>
          <Combobox
            id="apm-comparison"
            width={20}
            value={comparison.value}
            options={comparisonOptions(search.timeRange)}
            onChange={(o) => search.setApm({ [APM_URL.comparison]: o.value })}
          />
          {comparisonHint(search.timeRange) && (
            <span className={styles.label} title={comparisonHint(search.timeRange)} data-testid="apm-comparison-hint">
              <Icon name="info-circle" />
            </span>
          )}
          <AlertsMenu service={service} environment={search.environment} transactionType={transactionType ?? ''} />
        </div>
      </div>
      <TabsBar className={styles.tabs}>
        {SERVICE_TABS.filter((t) => isTabShown(t.id, tab, logs.view, tabsData.data)).map((t) => (
          <Tab
            key={t.id}
            label={t.label}
            active={tab === t.id}
            onChangeTab={() => navigate({ pathname: prefixRoute(`${base}/${t.id}`), search: location.search })}
          />
        ))}
      </TabsBar>
      <Routes>
        <Route
          path="overview"
          element={typed((type) => (
            <ServiceOverview service={service} transactionType={type} comparisonSeconds={comparison.seconds} />
          ))}
        />
        <Route path="transactions" element={typed((type) => <TransactionsTab service={service} transactionType={type} />)} />
        <Route
          path="transactions/view"
          element={typed((type) => <TransactionPage service={service} transactionType={type} />)}
        />
        <Route path="dependencies" element={<ServiceDependenciesTab service={service} />} />
        <Route path="errors" element={<ErrorsTab service={service} />} />
        <Route path="errors/:groupId" element={<ErrorGroupPage service={service} />} />
        <Route path="metrics" element={<MetricsTab service={service} />} />
        <Route path="infrastructure" element={<InfrastructureTab service={service} />} />
        <Route path="logs" element={<ServiceLogsTab service={service} />} />
        <Route path="alerts" element={<ServiceAlertsTab service={service} />} />
        <Route path="dashboards" element={<ServiceDashboardsTab service={service} />} />
        <Route path="*" element={<Navigate to={{ pathname: prefixRoute(`${base}/overview`), search: location.search }} replace />} />
      </Routes>
    </div>
  );
}

/** Logs follow the logs scope, Metrics and Infrastructure need data (APM-MET-02); the open tab stays; unknown = shown. */
export function isTabShown(id: string, active: string, logsView: unknown, data: ServiceTabsData | undefined): boolean {
  if (id === 'logs') {
    return Boolean(logsView);
  }
  if (id === active || data === undefined) {
    return true;
  }
  return id === 'metrics' ? data.metrics : id === 'infrastructure' ? data.infrastructure : true;
}

/**
 * The comparison in the URL; unset = "Day before" up to 24 h and "Week before" beyond (OVR-03 rule 2).
 * A comparison whose window starts before the span retention would be empty, so it is off instead.
 */
export function comparisonOf(value: string | undefined, range: TimeRange, now = Date.now()) {
  const choice = COMPARISONS.find((c) => c.value === value) ?? defaultComparison(range);
  return isComparisonAvailable(choice, range, now) ? choice : COMPARISONS[0];
}

/** The comparisons the select offers: "No comparison" plus those whose window is still inside the retention. */
export function comparisonOptions(range: TimeRange, now = Date.now()) {
  return COMPARISONS.filter((c) => isComparisonAvailable(c, range, now)).map((c) => ({ value: c.value, label: c.label }));
}

/** Why an option is missing from the select (shown next to it), or undefined when all are offered. */
export function comparisonHint(range: TimeRange, now = Date.now()): string | undefined {
  const hidden = COMPARISONS.filter((c) => !isComparisonAvailable(c, range, now));
  return hidden.length > 0
    ? `${hidden.map((c) => c.label).join(', ')}: older than the ${COMPARISON_RETENTION_HOURS} h of kept spans`
    : undefined;
}

function defaultComparison(range: TimeRange) {
  return rangeSecondsOf(range) <= COMPARISON_DEFAULT_DAY_MAX_SECONDS ? COMPARISONS[1] : COMPARISONS[2];
}

function isComparisonAvailable(c: (typeof COMPARISONS)[number], range: TimeRange, now: number): boolean {
  return c.seconds === 0 || range.from.valueOf() - c.seconds * 1000 >= now - COMPARISON_RETENTION_HOURS * 3_600_000;
}

/** The range `seconds` earlier (the comparison query's range). */
export function shiftRange(range: TimeRange, seconds: number): TimeRange {
  const from = dateTime(range.from.valueOf() - seconds * 1000);
  const to = dateTime(range.to.valueOf() - seconds * 1000);
  return { from, to, raw: { from, to } };
}

const getStyles = (theme: GrafanaTheme2) => ({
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
  controls: css`
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: ${theme.spacing(1)};
    margin-left: auto;
  `,
  /* The tab bar scrolls sideways on narrow screens instead of widening the page. */
  tabs: css`
    max-width: 100%;
    overflow-x: auto;
  `,
  empty: css`
    color: ${theme.colors.text.secondary};
    padding: ${theme.spacing(4)};
    text-align: center;
  `,
  label: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    margin: 0;
  `,
});
