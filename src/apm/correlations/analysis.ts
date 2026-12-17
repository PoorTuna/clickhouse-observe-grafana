/**
 * Turns the query results of the correlation tabs into table rows (DC-TXN-07 step 2-7, DC-TXN-08):
 * the significance tests of stats.ts over every (field, value) pair, the fallback row and the
 * default sort. Pure.
 */
import { FailedPair, FieldValue, LatencyPairs } from '../contracts/correlations';
import {
  CORRELATION_THRESHOLD,
  ERROR_CORRELATION_THRESHOLD,
  KS_TEST_THRESHOLD,
  MIN_FAILED_DOCS,
  correlation,
  expectationsAndRanges,
  ksLess,
  normalizedScore,
  pValueScore,
} from './stats';

/** Values listed per field for failures (ES `significant_terms` size). */
export const FAILED_TERMS_PER_FIELD = 10;

export interface LatencyCorrelation extends FieldValue {
  correlation: number;
  ksTest: number;
  /** Transactions having the value. */
  docs: number;
  /** Nothing was significant: the best positive correlation is shown as "Very low". */
  fallback: boolean;
}

export interface FailedCorrelation extends FieldValue {
  score: number;
  normalizedScore: number;
  pValue: number;
  /** Share of the failed transactions that have the value, 0..1. */
  failurePercentage: number;
  /** Share of the successful transactions that have the value, 0..1. */
  successPercentage: number;
  docs: number;
  fallback: boolean;
}

/** Significant latency correlations, strongest first; the best positive one as a fallback when none is. */
export function latencyCorrelations(percentiles: number[], data: LatencyPairs): LatencyCorrelation[] {
  const { edges, x } = expectationsAndRanges(percentiles);
  const total = data.overall.reduce((a, b) => a + b, 0);
  if (total === 0 || edges.length === 0) {
    return [];
  }
  const fractions = data.overall.map((c) => c / total);
  const scored = data.pairs
    .map((p) => ({
      field: p.field,
      value: p.value,
      scope: p.scope,
      docs: p.counts.reduce((a, b) => a + b, 0),
      correlation: correlation(x, fractions, total, p.counts),
      ksTest: ksLess(p.counts, fractions),
      fallback: false,
    }))
    .filter((r) => Number.isFinite(r.correlation) && Number.isFinite(r.ksTest));
  const significant = scored.filter((r) => r.correlation > CORRELATION_THRESHOLD && r.ksTest < KS_TEST_THRESHOLD);
  if (significant.length > 0) {
    return significant.sort(byCorrelation);
  }
  const best = scored.filter((r) => r.correlation > 0).sort(byCorrelation)[0];
  return best ? [{ ...best, fallback: true }] : [];
}

/** Failure correlations: terms over-represented among the failed transactions, most significant first. */
export function failedCorrelations(pairs: FailedPair[], failed: number, total: number): FailedCorrelation[] {
  if (failed < MIN_FAILED_DOCS || total <= failed) {
    return [];
  }
  const scored: FailedCorrelation[] = [];
  for (const p of pairs) {
    const score = pValueScore(p.failed, failed, p.total, total);
    if (p.failed < MIN_FAILED_DOCS || score <= 0) {
      continue;
    }
    scored.push({
      field: p.field,
      value: p.value,
      scope: p.scope,
      score,
      normalizedScore: normalizedScore(score),
      pValue: Math.exp(-score),
      failurePercentage: p.failed / failed,
      successPercentage: (p.total - p.failed) / (total - failed),
      docs: p.failed,
      fallback: false,
    });
  }
  const perField = new Map<string, number>();
  const kept = scored
    .sort((a, b) => b.score - a.score)
    .filter((r) => {
      const key = `${r.scope}/${r.field}`;
      const n = perField.get(key) ?? 0;
      perField.set(key, n + 1);
      return n < FAILED_TERMS_PER_FIELD;
    });
  const significant = kept.filter((r) => r.pValue < ERROR_CORRELATION_THRESHOLD);
  if (significant.length > 0) {
    return significant.sort(byFailureScore);
  }
  const best = [...kept].sort((a, b) => a.pValue - b.pValue)[0];
  return best ? [{ ...best, fallback: true }] : [];
}

function byCorrelation(a: LatencyCorrelation, b: LatencyCorrelation): number {
  return b.correlation - a.correlation || a.field.localeCompare(b.field) || a.value.localeCompare(b.value);
}

function byFailureScore(a: FailedCorrelation, b: FailedCorrelation): number {
  return b.normalizedScore - a.normalizedScore || a.pValue - b.pValue || a.field.localeCompare(b.field) || a.value.localeCompare(b.value);
}
