/**
 * Runs one correlation analysis (APM-CORR-01): the queries of contracts/correlations.ts in order,
 * the statistics of analysis.ts over their rows, then the overlay histograms of the results.
 * `progress` is the share of steps finished, for the tab's progress bar.
 */
import { useMemo } from 'react';
import { useApm } from '../ApmContext';
import {
  FieldValue,
  failedPairsQuery,
  latencyPairsQuery,
  latencyStatsQuery,
  pairHistogramsQuery,
  pairKey,
  sampleModulus,
} from '../contracts/correlations';
import { GroupInput, LatencyDistribution } from '../contracts/transaction';
import { useContract } from '../contracts/useContract';
import { FailedCorrelation, LatencyCorrelation, failedCorrelations, latencyCorrelations } from './analysis';
import { expectationsAndRanges } from './stats';

export interface CorrelationRun<T> {
  results: T[];
  /** Latency histogram of every result on the distribution's bins, by pairKey(). */
  histograms: Map<string, number[]>;
  /** 0..1 */
  progress: number;
  loading: boolean;
  error: string | undefined;
  /** The analysis finished (also with no result). */
  done: boolean;
}

export function useLatencyCorrelations(group: GroupInput, distribution: LatencyDistribution | undefined, nonce: number): CorrelationRun<LatencyCorrelation> {
  const { config, search, refreshNonce } = useApm();
  const uid = config.datasourceUid;
  const range = search.timeRange;
  const stats = useContract(latencyStatsQuery(group), uid, range, refreshNonce + nonce);
  const ranges = useMemo(() => expectationsAndRanges(stats.data?.percentiles ?? []), [stats.data]);
  const total = stats.data?.total ?? 0;
  const ready = stats.data !== undefined && !stats.loading && total > 0 && ranges.edges.length > 0;
  const pairs = useContract(ready ? latencyPairsQuery(group, ranges.edges, sampleModulus(total)) : null, uid, range, refreshNonce + nonce);
  const results = useMemo(
    () => (ready && pairs.data && !pairs.loading ? latencyCorrelations(stats.data?.percentiles ?? [], pairs.data) : []),
    [ready, pairs.data, pairs.loading, stats.data]
  );
  const histograms = useHistograms(group, distribution, results, nonce);
  const error = stats.error ?? pairs.error ?? histograms.error;
  const empty = stats.data !== undefined && !stats.loading && !ready;
  const analysed = ready && pairs.data !== undefined && !pairs.loading;
  const done = !error && (empty || (analysed && !histograms.loading));
  return { results, histograms: histograms.data, progress: progressOf([stats.data && !stats.loading, empty || analysed, done]), loading: !done && !error, error, done };
}

export function useFailedCorrelations(group: GroupInput, distribution: LatencyDistribution | undefined, nonce: number): CorrelationRun<FailedCorrelation> {
  const { config, search, refreshNonce } = useApm();
  const failed = distribution?.bins.reduce((a, b) => a + b.failed, 0) ?? 0;
  const total = distribution?.total ?? 0;
  const pairs = useContract(distribution && failed > 0 ? failedPairsQuery(group) : null, config.datasourceUid, search.timeRange, refreshNonce + nonce);
  const results = useMemo(() => (pairs.data && !pairs.loading ? failedCorrelations(pairs.data, failed, total) : []), [pairs.data, pairs.loading, failed, total]);
  const histograms = useHistograms(group, distribution, results, nonce);
  const error = pairs.error ?? histograms.error;
  const analysed = distribution !== undefined && (failed === 0 || (pairs.data !== undefined && !pairs.loading));
  const done = !error && analysed && !histograms.loading;
  return { results, histograms: histograms.data, progress: progressOf([distribution !== undefined, analysed, done]), loading: !done && !error, error, done };
}

function useHistograms(group: GroupInput, distribution: LatencyDistribution | undefined, results: FieldValue[], nonce: number) {
  const { config, search, refreshNonce } = useApm();
  const bounds = useMemo(() => (distribution?.bins ?? []).slice(1).map((b) => b.fromMs * 1000), [distribution]);
  const query = results.length > 0 && bounds.length > 0 ? pairHistogramsQuery(group, bounds, results) : null;
  const state = useContract(query, config.datasourceUid, search.timeRange, refreshNonce + nonce);
  // Stale histograms of another result set must not be drawn: keep only the ones of the current results.
  const data = useMemo(() => {
    const wanted = new Set(results.map(pairKey));
    return new Map([...(state.data ?? new Map<string, number[]>())].filter(([k]) => wanted.has(k)));
  }, [state.data, results]);
  return { data, loading: state.loading, error: state.error };
}

function progressOf(steps: Array<boolean | undefined>): number {
  return steps.filter(Boolean).length / steps.length;
}
