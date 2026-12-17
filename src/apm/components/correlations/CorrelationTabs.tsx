/**
 * The two correlation tabs of the transaction detail page (APM-CORR-01): latency correlations and
 * failed transaction correlations. Each runs its analysis (correlations/useCorrelations.ts), maps
 * the results to table rows and, on Filter / Exclude, adds a pill to the shared search and goes
 * back to the trace samples like Kibana.
 */
import React, { useMemo, useState } from 'react';
import { useApm } from '../../ApmContext';
import { APM_URL } from '../../constants';
import { pairKey } from '../../contracts/correlations';
import { GroupInput, LatencyDistribution } from '../../contracts/transaction';
import { FailedCorrelation, LatencyCorrelation } from '../../correlations/analysis';
import { failureImpact, latencyImpact } from '../../correlations/stats';
import { useFailedCorrelations, useLatencyCorrelations } from '../../correlations/useCorrelations';
import { ApmScope } from '../../handoff';
import { useSearchParams } from 'react-router-dom';
import { encodeLogsState } from '../../../data/urlState';
import { addFilterPill, makeFilter } from '../../../sql/filters';
import { CorrelationRow, CorrelationsView } from './CorrelationsView';

interface Props {
  group: GroupInput;
  scope: ApmScope;
  distribution: LatencyDistribution | undefined;
  distributionLoading: boolean;
}

export function LatencyCorrelationsTab(p: Props) {
  const [nonce, setNonce] = useState(0);
  const run = useLatencyCorrelations(p.group, p.distribution, nonce);
  const rows = useMemo(() => run.results.map(latencyRow), [run.results]);
  return <CorrelationsView {...p} kind="latency" run={run} rows={rows} onRefresh={() => setNonce((n) => n + 1)} onFilter={useFilter()} />;
}

export function FailedCorrelationsTab(p: Props) {
  const [nonce, setNonce] = useState(0);
  const run = useFailedCorrelations(p.group, p.distribution, nonce);
  const rows = useMemo(() => run.results.map(failedRow), [run.results]);
  return <CorrelationsView {...p} kind="failed" run={run} rows={rows} onRefresh={() => setNonce((n) => n + 1)} onFilter={useFilter()} />;
}

/**
 * Adds the pill and leaves the tab in ONE history entry: two consecutive router updates would
 * overwrite each other (react-router resolves a functional update against the current URL).
 */
function useFilter() {
  const { search } = useApm();
  const [, setParams] = useSearchParams();
  return (expression: string, value: string, exclude: boolean) => {
    const filters = addFilterPill(search.filters, makeFilter(expression, value, exclude ? '!=' : '='));
    const encoded = encodeLogsState({ search: '', filters, columns: [], timeRange: search.timeRange }).get('filters');
    setParams((prev) => {
      const sp = new URLSearchParams(prev);
      if (encoded) {
        sp.set('filters', encoded);
      }
      sp.delete(APM_URL.detailTab);
      sp.delete(APM_URL.sampleIndex);
      return sp;
    });
  };
}

function latencyRow(r: LatencyCorrelation): CorrelationRow {
  return { ...r, id: pairKey(r), metric: r.correlation, impact: latencyImpact(r.correlation, r.fallback) };
}

function failedRow(r: FailedCorrelation): CorrelationRow {
  return {
    ...r,
    id: pairKey(r),
    metric: r.normalizedScore,
    impact: failureImpact(r.pValue, r.fallback),
    pValue: r.pValue,
    failurePercentage: r.failurePercentage,
    successPercentage: r.successPercentage,
  };
}
