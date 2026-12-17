/**
 * Transaction detail (feature 8; behaviour-transactions-traces.md APM-TXN-06..10 + APM-WATERFALL-01):
 * the charts scoped to one transaction group, the latency distribution with click-drag range
 * selection, and the trace sample card with its pager and the TraceWaterfall. The correlation tabs
 * are components/correlations/CorrelationTabs.tsx.
 */
import React, { useEffect, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Alert, Tab, TabsBar, useStyles2 } from '@grafana/ui';
import { Link, useLocation } from 'react-router-dom';
import { prefixRoute } from '../../utils/utils.routing';
import { useApm } from '../ApmContext';
import { APM_ROUTE, APM_URL } from '../constants';
import { FailedCorrelationsTab, LatencyCorrelationsTab } from '../components/correlations/CorrelationTabs';
import { MapPanel } from '../components/overview/MapPanel';
import { LatencyDistribution } from '../components/LatencyDistribution';
import { TraceSamples } from '../components/TraceSamples';
import { TransactionCharts } from '../components/TransactionCharts';
import { rootProbeQuery } from '../contracts/serviceOverview';
import { latencyDistributionQuery, traceSamplesQuery } from '../contracts/transaction';
import { useContract } from '../contracts/useContract';
import { ApmScope } from '../handoff';
import { comparisonOf } from './ServicePage';

const DETAIL_TABS = [
  { id: 'samples', label: 'Trace samples' },
  { id: 'latency', label: 'Latency correlations' },
  { id: 'failed', label: 'Failed transaction correlations' },
] as const;
const LOADING_KEY = 'transaction';
const MAP_TEST_ID = 'apm-transaction-map';

export function TransactionPage({ service, transactionType }: { service: string; transactionType: string }) {
  const styles = useStyles2(getStyles);
  const location = useLocation();
  const { config, view, database, conditions, search, refreshNonce, setLoading } = useApm();
  const { timeRange } = search;
  const transactionName = search.get(APM_URL.transactionName);
  const comparison = comparisonOf(search.get(APM_URL.comparison), timeRange);
  const tab = (DETAIL_TABS.find((t) => t.id === search.get(APM_URL.detailTab)) ?? DETAIL_TABS[0]).id;
  const selection = rangeOf(search.get(APM_URL.sampleRangeFrom), search.get(APM_URL.sampleRangeTo));
  const [chartsLoading, setChartsLoading] = useState(false);

  const probe = useContract(rootProbeQuery({ database, tracesTable: config.logsTable, service }), config.datasourceUid, timeRange, refreshNonce);
  const group = { database, tracesTable: config.logsTable, service, transactionType, transactionName: transactionName ?? '', conditions };
  const hasGroup = transactionName !== undefined && probe.data !== undefined;
  const distribution = useContract(hasGroup ? latencyDistributionQuery(group) : null, config.datasourceUid, timeRange, refreshNonce);
  const samples = useContract(
    hasGroup ? traceSamplesQuery({ ...group, fromUs: selection?.fromUs, toUs: selection?.toUs }) : null,
    config.datasourceUid,
    timeRange,
    refreshNonce
  );

  const loading = probe.loading || distribution.loading || samples.loading || chartsLoading;
  useEffect(() => setLoading(LOADING_KEY, loading), [loading, setLoading]);
  useEffect(() => () => setLoading(LOADING_KEY, false), [setLoading]);

  if (transactionName === undefined) {
    return (
      <Alert severity="warning" title="No transaction selected">
        Pick a transaction from the <Link to={{ pathname: prefixRoute(`${APM_ROUTE}/services/${encodeURIComponent(service)}/transactions`), search: location.search }}>Transactions</Link> table.
      </Alert>
    );
  }
  const error = probe.error ?? distribution.error ?? samples.error;
  if (error) {
    return (
      <Alert severity="error" title="The transaction could not be loaded">
        {error}
      </Alert>
    );
  }
  if (probe.data === undefined) {
    return null;
  }

  const scope: ApmScope = { view, search: search.search, filters: search.filters, timeRange, service, transactionName, transactionsOnly: true };
  const index = Number(search.get(APM_URL.sampleIndex) ?? 0);
  const sampleIndex = Number.isInteger(index) && index >= 0 ? index : 0;
  const current = samples.data?.[Math.min(sampleIndex, Math.max(0, (samples.data?.length ?? 1) - 1))];
  const select = (range: { fromUs: number; toUs: number } | undefined) =>
    search.setApm({
      [APM_URL.sampleRangeFrom]: range ? String(range.fromUs) : undefined,
      [APM_URL.sampleRangeTo]: range ? String(range.toUs) : undefined,
      [APM_URL.sampleIndex]: undefined,
      [APM_URL.spanId]: undefined,
    });

  return (
    <div className={styles.page} data-testid="apm-transaction">
      <h2 className={styles.title}>{transactionName}</h2>
      <TransactionCharts
        service={service}
        transactionType={transactionType}
        transactionName={transactionName}
        comparisonSeconds={comparison.seconds}
        hasNonSmRoots={probe.data}
        onLoading={setChartsLoading}
      />
      <MapPanel service={service} testId={MAP_TEST_ID} />
      <TabsBar>
        {DETAIL_TABS.map((t) => (
          <Tab key={t.id} label={t.label} active={tab === t.id} onChangeTab={() => search.setApm({ [APM_URL.detailTab]: t.id === 'samples' ? undefined : t.id })} />
        ))}
      </TabsBar>
      {tab === 'samples' ? (
        <>
          <LatencyDistribution
            data={distribution.data}
            loading={distribution.loading}
            currentSampleMs={current?.durationMs}
            selection={selection}
            onSelect={select}
          />
          <TraceSamples samples={samples.data} loading={samples.loading} index={sampleIndex} scope={scope} filtered={selection !== undefined} />
        </>
      ) : tab === 'latency' ? (
        <LatencyCorrelationsTab group={group} scope={scope} distribution={distribution.data} distributionLoading={distribution.loading} />
      ) : (
        <FailedCorrelationsTab group={group} scope={scope} distribution={distribution.data} distributionLoading={distribution.loading} />
      )}
    </div>
  );
}

/** The drag selection from the URL (microseconds); anything incomplete or malformed is no selection. */
function rangeOf(from: string | undefined, to: string | undefined): { fromUs: number; toUs: number } | undefined {
  const fromUs = Number(from);
  const toUs = Number(to);
  if (!from || !to || !Number.isFinite(fromUs) || !Number.isFinite(toUs) || fromUs < 0 || toUs < fromUs) {
    return undefined;
  }
  return { fromUs, toUs };
}

const getStyles = (theme: GrafanaTheme2) => ({
  page: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(2)};
    padding-top: ${theme.spacing(1)};
  `,
  title: css`
    margin: 0;
    font-size: ${theme.typography.h4.fontSize};
    word-break: break-all;
  `,
});
