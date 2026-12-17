/**
 * The statistics behind the correlation tabs (APM-CORR-01 / APM-LIC-06/07, DC-TXN-07/08): a port of
 * Elasticsearch's `count_correlation` + `bucket_count_ks_test` (latency) and of the ML `p_value`
 * significant-terms heuristic (failures). Pure functions, no I/O; the reference code is in
 * docs/spec/apm/contracts/transactions-correlations.md "Reference code".
 */

/** Percentile step of the latency ranges (every 2nd percentile, 49 values). */
export const PERCENTILE_STEP = 0.02;
/** Significance of a latency correlation: correlation above and KS p-value below these. */
export const CORRELATION_THRESHOLD = 0.3;
export const KS_TEST_THRESHOLD = 0.1;
/** A value needs at least this many transactions to be tested (Kibana: fewer than 23 -> NaN). */
export const MIN_DOCS = 23;
/** A failure term needs at least this many failed transactions (ES `min_doc_count`). */
export const MIN_FAILED_DOCS = 3;
/** Significant when pValue is below this (Kibana's ERROR_CORRELATION_THRESHOLD). */
export const ERROR_CORRELATION_THRESHOLD = 0.02;

const KS_POINTS = 55;
const KS_MIN_POINTS = 23;
const MIN_POSITIVE = 2.2250738585072014e-308;

export interface Ranges {
  /** Upper bounds (microseconds) of the buckets: bucket i is [edges[i-1], edges[i]). */
  edges: number[];
  /** Expected latency of every bucket (edges.length + 1 values). */
  x: number[];
}

/** The percentile levels 0.02, 0.04 ... 0.98. */
export function percentileLevels(): number[] {
  return Array.from({ length: Math.round(0.98 / PERCENTILE_STEP) }, (_, i) => Math.round((i + 1) * PERCENTILE_STEP * 100) / 100);
}

/** Latency ranges and per-range expectations from the percentile values (DC-TXN-07 step 2). */
export function expectationsAndRanges(p: number[], step = PERCENTILE_STEP): Ranges {
  if (p.length === 0) {
    return { edges: [], x: [] };
  }
  const tp = [p[0]];
  const tf = [step];
  for (let i = 1; i < p.length; i++) {
    if (p[i] !== p[i - 1]) {
      tp.push(p[i]);
      tf.push(step);
    } else {
      tf[tf.length - 1] += step;
    }
  }
  tf.push(step);
  const x = [tp[0]];
  for (let i = 1; i < tp.length; i++) {
    x.push((tf[i - 1] * tp[i - 1] + tf[i] * tp[i]) / (tf[i - 1] + tf[i]));
  }
  x.push(tp[tp.length - 1]);
  return { edges: tp.map(Math.round), x };
}

/** Point-biserial correlation between latency and "has the value" (ES count_correlation). NaN when undefined. */
export function correlation(x: number[], f: number[], D: number, c: number[]): number {
  const mu = sum(x.map((xi, i) => xi * f[i]));
  const varX = sum(x.map((xi, i) => (xi - mu) ** 2 * f[i]));
  const p = sum(c) / D;
  const cov = sum(x.map((xi, i) => (xi - mu) * (c[i] - D * f[i] * p))) / D;
  const den = varX * p * (1 - p);
  return den <= 0 ? NaN : cov / Math.sqrt(den);
}

/**
 * One-sided KS test p-value ("less": the value's latency CDF lies below the overall one, so the
 * value is slower). NaN under 23 transactions. For 23..54 transactions ES draws random point
 * subsets; this port takes a fixed evenly spaced one so results are reproducible.
 */
export function ksLess(counts: number[], fractions: number[]): number {
  const docs = sum(counts);
  const n = Math.min(docs, KS_POINTS);
  if (n < KS_MIN_POINTS || sum(fractions) <= 0) {
    return NaN;
  }
  const points = pickPoints(n);
  const xs = counts.map((_, i) => i + 1);
  const subset = interpolated(cumulative(counts), xs, points);
  const overall = interpolated(cumulative(fractions), xs, points);
  const n1 = subset.length;
  const n2 = overall.length;
  let i = subset[0] < overall[0] ? 1 : 0;
  let j = subset[0] < overall[0] ? 0 : 1;
  let d = 0;
  while (i < n1 && j < n2) {
    d = Math.max(d, Math.max(j / n2 - i / n1, 0));
    if (subset[i] < overall[j]) {
      i++;
    } else if (overall[j] < subset[i]) {
      j++;
    } else {
      i++;
      j++;
    }
  }
  d = Math.min(Math.max(Math.max(d, Math.max(j / n2 - i / n1, 0)), 0), 1);
  const m = (n1 * n2) / (n1 + n2);
  const c = (n1 + 2 * n2) / Math.sqrt(n1 * n2 * (n1 + n2));
  const t = Math.sqrt(m) * d;
  return Math.min(1, Math.max(Math.exp(-2 * t * t - (2 * t * c) / 3), 0));
}

/** Kibana's impact label of a latency correlation. */
export type Impact = 'High' | 'Medium' | 'Low' | 'Very low';

export function latencyImpact(correlationValue: number, fallback: boolean): Impact {
  if (fallback) {
    return 'Very low';
  }
  if (correlationValue < 0.4) {
    return 'Low';
  }
  return correlationValue < 0.6 ? 'Medium' : 'High';
}

/** Kibana's impact label of a failure correlation (by p-value). */
export function failureImpact(pValue: number, fallback: boolean): Impact | null {
  if (fallback) {
    return 'Very low';
  }
  if (pValue >= 0 && pValue < 1e-6) {
    return 'High';
  }
  if (pValue >= 1e-6 && pValue < 0.001) {
    return 'Medium';
  }
  return pValue >= 0.001 && pValue < ERROR_CORRELATION_THRESHOLD ? 'Low' : null;
}

/**
 * ES `p_value` significance score of a term: `a` failed with the term, `n` failed, `K` all with the
 * term, `N` all. 0 when the term is not over-represented among the failures.
 */
export function pValueScore(a: number, n: number, K: number, N: number): number {
  let n11 = a;
  let n1 = n;
  let n10 = K - a;
  let n0 = N - n;
  if (n11 * n0 <= n1 * n10 || n0 === 0 || n1 === 0) {
    return 0;
  }
  const eps = (v: number) => Math.trunc(Math.max(0.05 * v + 0.5, 1));
  const e1 = eps(n1);
  const e0 = eps(n0);
  n11 += e1;
  n10 += e0;
  n1 += e1;
  n0 += e0;
  n10 = Math.trunc(Math.min(1.05 * n10, (n11 / n1) * n0) + 0.5);
  const pool = (n11 + n10) / (n1 + n0);
  const llr = logBinomial(n1, n11 / n1, n11) + logBinomial(n0, n10 / n0, n10) - logBinomial(n1, pool, n11) - logBinomial(n0, pool, n10);
  const pv = erfc(Math.sqrt(Math.max(llr, 0)));
  return Math.max(0, -Math.log(Math.max(pv, MIN_POSITIVE)));
}

/** Score mapped onto 0..1 (anchors: p 0.02 -> 0, 0.001 -> 0.5, 1e-6 -> 0.75, 1e-50 -> 1). */
export function normalizedScore(score: number): number {
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return 0.5 * clamp((score - 3.912) / 2.995) + 0.25 * clamp((score - 6.908) / 6.908) + 0.25 * clamp((score - 13.816) / 101.314);
}

/** Natural log of the gamma function (Lanczos approximation). */
export function logGamma(z: number): number {
  const g = 7;
  const coefficients = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  if (z < 0.5) {
    return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * z))) - logGamma(1 - z);
  }
  const zz = z - 1;
  let a = coefficients[0];
  const t = zz + g + 0.5;
  for (let i = 1; i < g + 2; i++) {
    a += coefficients[i] / (zz + i);
  }
  return 0.5 * Math.log(2 * Math.PI) + (zz + 0.5) * Math.log(t) - t + Math.log(a);
}

/** Complementary error function (Numerical Recipes Chebyshev fit, relative error below 1.2e-7 also in the tails). */
export function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 2 / (2 + z);
  const ty = 4 * t - 2;
  const cof = [
    -1.3026537197817094, 6.4196979235649026e-1, 1.9476473204185836e-2, -9.561514786808631e-3, -9.46595344482036e-4, 3.66839497852761e-4,
    4.2523324806907e-5, -2.0278578112534e-5, -1.624290004647e-6, 1.303655835580e-6, 1.5626441722e-8, -8.5238095915e-8, 6.529054439e-9,
    5.059343495e-9, -9.91364156e-10, -2.27365122e-10, 9.6467911e-11, 2.394038e-12, -6.886027e-12, 8.94487e-13, 3.13092e-13, -1.12708e-13,
    3.81e-16, 7.106e-15, -1.523e-15, -9.4e-17, 1.21e-16, -2.8e-17,
  ];
  let d = 0;
  let dd = 0;
  for (let j = cof.length - 1; j > 0; j--) {
    const tmp = d;
    d = ty * d - dd + cof[j];
    dd = tmp;
  }
  const r = t * Math.exp(-z * z + 0.5 * (cof[0] + ty * d) - dd);
  return x >= 0 ? r : 2 - r;
}

function logBinomial(m: number, p: number, k: number): number {
  const logChoose = logGamma(m + 1) - logGamma(k + 1) - logGamma(m - k + 1);
  // p of exactly 0 or 1 makes 0 * log(0): that term is 0.
  const head = k === 0 ? 0 : k * Math.log(p);
  const tail = m - k === 0 ? 0 : (m - k) * Math.log1p(-p);
  return logChoose + head + tail;
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

function cumulative(values: number[]): number[] {
  const total = sum(values);
  let running = 0;
  return values.map((v) => (running += v) / total);
}

/** The 55 CDF probe points of the KS test: 0.1(i-1) + 0.05/i + 0.1 j/i for i = 1..10, j = 0..i-1. */
const CDF_POINTS: number[] = (() => {
  const points: number[] = [];
  for (let i = 1; i <= 10; i++) {
    for (let j = 0; j < i; j++) {
      points.push(0.1 * (i - 1) + 0.05 / i + (0.1 * j) / i);
    }
  }
  return points;
})();

function pickPoints(n: number): number[] {
  if (n >= CDF_POINTS.length) {
    return CDF_POINTS;
  }
  return Array.from({ length: n }, (_, k) => CDF_POINTS[Math.round((k * (CDF_POINTS.length - 1)) / (n - 1))]);
}

function interpolated(cdf: number[], xs: number[], points: number[]): number[] {
  return points
    .map((p) => {
      const i = Math.min(Math.max(upperBound(cdf, p), 1), cdf.length - 1);
      const span = cdf[i] - cdf[i - 1];
      // Flat CDF step (empty bucket): the reference code divides by zero; take the lower x.
      return span <= 0 ? xs[i - 1] : ((p - cdf[i - 1]) * xs[i] + (cdf[i] - p) * xs[i - 1]) / span;
    })
    .sort((u, v) => u - v);
}

/** First index whose value is above p (bisect right). */
function upperBound(sorted: number[], p: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] <= p) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}
