/**
 * Service Transactions tab (feature 3; behaviour-transactions-traces.md APM-TXN-01..05): the three
 * charts for the service's transactions of the selected type, then the full transactions table.
 * Like the overview, nothing renders until the source probe answers; panels then load in parallel.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Alert, useStyles2 } from '@grafana/ui';
import { useApm } from '../ApmContext';
import { APM_URL } from '../constants';
import { rootProbeQuery, transactionGroupSparklinesQuery, transactionGroupsQuery } from '../contracts/serviceOverview';
import { useContract } from '../contracts/useContract';
import { ApmScope } from '../handoff';
import { bucketSeconds, CHART_BUCKETS, rangeSecondsOf, SPARKLINE_BUCKETS } from '../sql/buckets';
import { latencyAggOf, TransactionCharts } from '../components/TransactionCharts';
import { TransactionsTable } from '../components/TransactionsTable';
import { comparisonOf, shiftRange } from './ServicePage';

/** Sparklines are fetched for at most this many groups (the highest-impact ones). */
const SPARKLINE_GROUPS = 50;
const LOADING_KEY = 'transactions';

export function TransactionsTab({ service, transactionType }: { service: string; transactionType: string }) {
  const styles = useStyles2(getStyles);
  const { config, view, database, conditions, search, refreshNonce, setLoading } = useApm();
  const { timeRange } = search;
  const rangeSeconds = rangeSecondsOf(timeRange);
  const comparison = comparisonOf(search.get(APM_URL.comparison), timeRange);
  const latencyAgg = latencyAggOf(search.get(APM_URL.latencyAgg));
  const [chartsLoading, setChartsLoading] = useState(false);

  const probe = useContract(rootProbeQuery({ database, tracesTable: config.logsTable, service }), config.datasourceUid, timeRange, refreshNonce);
  const ready = probe.data !== undefined;
  const base = {
    database,
    tracesTable: config.logsTable,
    service,
    transactionType,
    conditions,
    hasNonSmRoots: probe.data ?? false,
    bucketSeconds: bucketSeconds(rangeSeconds, CHART_BUCKETS),
  };
  const groups = useContract(ready ? transactionGroupsQuery({ ...base, rangeSeconds }) : null, config.datasourceUid, timeRange, refreshNonce);
  const sparkNames = (groups.data ?? []).slice(0, SPARKLINE_GROUPS).map((g) => g.name);
  const spark = useContract(
    ready && sparkNames.length > 0
      ? transactionGroupSparklinesQuery({ ...base, bucketSeconds: bucketSeconds(rangeSeconds, SPARKLINE_BUCKETS), names: sparkNames })
      : null,
    config.datasourceUid,
    timeRange,
    refreshNonce
  );

  const comparisonRange = useMemo(() => shiftRange(timeRange, comparison.seconds), [timeRange, comparison.seconds]);
  const previousSpark = useContract(
    ready && comparison.seconds > 0 && sparkNames.length > 0
      ? transactionGroupSparklinesQuery({ ...base, bucketSeconds: bucketSeconds(rangeSeconds, SPARKLINE_BUCKETS), names: sparkNames })
      : null,
    config.datasourceUid,
    comparisonRange,
    refreshNonce
  );

  const loading = probe.loading || groups.loading || spark.loading || previousSpark.loading || chartsLoading;
  useEffect(() => setLoading(LOADING_KEY, loading), [loading, setLoading]);
  useEffect(() => () => setLoading(LOADING_KEY, false), [setLoading]);

  const error = probe.error ?? groups.error;
  if (error) {
    return (
      <Alert severity="error" title="The transactions could not be loaded">
        {error}
      </Alert>
    );
  }
  if (!ready) {
    return null;
  }
  const scope: ApmScope = { view, search: search.search, filters: search.filters, timeRange, service, transactionsOnly: true };

  return (
    <div className={styles.page} data-testid="apm-transactions-tab">
      <TransactionCharts
        service={service}
        transactionType={transactionType}
        comparisonSeconds={comparison.seconds}
        hasNonSmRoots={base.hasNonSmRoots}
        onLoading={setChartsLoading}
      />
      <TransactionsTable
        groups={groups.data}
        loading={groups.loading}
        source={groups.source}
        spark={spark.data}
        previousSpark={previousSpark.data}
        comparisonSeconds={comparison.seconds}
        latencyAgg={latencyAgg}
        transactionType={transactionType}
        service={service}
        scope={scope}
      />
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  page: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(2)};
    padding-top: ${theme.spacing(1)};
  `,
});
