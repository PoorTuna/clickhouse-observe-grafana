/**
 * "Baseline deviation": the ClickHouse-native stand-in for Kibana's ML anomaly detection (R6, decision P1).
 *
 * Per service and metric the CURRENT window (the last hour before the range end) is compared with the
 * same hour of the day on the previous days (the window itself and its two neighbours, so a day gives
 * three samples). The deviation is a robust z-score: |current - median| / (1.4826 * MAD), with floors on
 * the MAD and on the volume so that quiet services do not flap. The service's score is its worst metric.
 * Everything here is pure; the SQL that feeds it is contracts/baseline.ts.
 */

/** One window is an hour counted back from the range end: window 0 = current, window 24 = same hour yesterday. */
export const WINDOW_SECONDS = 3600;
export const HOURS_PER_DAY = 24;
/** Previous days sampled (the raw-span TTL is 72 h, so 2 days plus the current hour always fit). */
export const BASELINE_DAYS = 2;
/** Neighbour windows sampled around "the same hour": -1, 0, +1. */
export const NEIGHBOUR_WINDOWS = [-1, 0, 1];
export const CURRENT_WINDOW = 0;
/** Every baseline window the query returns: 24 * day + neighbour for each baseline day. */
export const BASELINE_WINDOWS: number[] = Array.from({ length: BASELINE_DAYS }, (_, i) => i + 1).flatMap((day) =>
  NEIGHBOUR_WINDOWS.map((n) => day * HOURS_PER_DAY + n)
);

/** A baseline window counts only with this many transactions, and at least this many windows must count. */
export const MIN_WINDOW_CALLS = 10;
export const MIN_BASELINE_WINDOWS = 3;
/** Latency and failed rate of the current window are only judged with this many transactions. */
export const MIN_CURRENT_CALLS = 5;

/** MAD floors per metric: max(absolute, relative * median). The floor keeps a flat baseline from flapping. */
export const MAD_FLOOR = {
  latency: { absolute: 1, relative: 0.1 }, // ms
  throughput: { absolute: 0.5, relative: 0.1 }, // transactions per minute
  failureRate: { absolute: 0.02, relative: 0.1 }, // fraction
} as const;
/** Gaussian consistency constant: MAD * 1.4826 estimates one standard deviation. */
export const MAD_TO_SIGMA = 1.4826;

export type BaselineMetric = keyof typeof MAD_FLOOR;
export type DeviationSide = 'up' | 'both';
/** Latency and failed rate only matter when they rise; a throughput drop matters as much as a spike. */
export const METRIC_SIDE: Record<BaselineMetric, DeviationSide> = {
  latency: 'up',
  throughput: 'both',
  failureRate: 'up',
};
export const METRIC_LABEL: Record<BaselineMetric, string> = {
  latency: 'Latency (avg.)',
  throughput: 'Throughput',
  failureRate: 'Failed transaction rate',
};

export type BaselineLevel = 'low' | 'warning' | 'minor' | 'major' | 'critical';

/**
 * The one table mapping a score to Kibana's severity names (Kibana's ML score runs 0-100: low < 3,
 * warning 3-25, minor 25-50, major 50-75, critical 75+; ours is a z-score, so the cut points differ).
 * `minScore` is also the rule threshold when the user picks a severity. Ordered worst first.
 */
export const BASELINE_LEVELS: ReadonlyArray<{ id: BaselineLevel; label: string; minScore: number; color: string }> = [
  { id: 'critical', label: 'Critical', minScore: 12, color: '#e7664c' },
  { id: 'major', label: 'Major', minScore: 8, color: '#f0883e' },
  { id: 'minor', label: 'Minor', minScore: 5, color: '#e0c24a' },
  { id: 'warning', label: 'Warning', minScore: 3, color: '#7fb5d9' },
  { id: 'low', label: 'Low', minScore: 0, color: '#9aa0a6' },
];

/** The map draws a ring from this score up (warning); lower scores stay unmarked. */
export const BASELINE_RING_FROM_SCORE = 3;

/** Default rule threshold: the warning cut. */
export const DEFAULT_ALERT_SCORE = 3;

/** The band of "expected" values is median +/- this many sigmas (the warning cut). */
export const BAND_SIGMAS = 3;

export const NOT_ENOUGH_HISTORY = 'Not enough history';

/** One hourly window of one service, as the query returns it. */
export interface WindowStat {
  /** Window index: 0 = current, 24 = same hour yesterday. */
  window: number;
  calls: number;
  failures: number;
  sumMs: number;
}

export interface MetricDeviation {
  metric: BaselineMetric;
  current: number;
  baseline: number;
  /** Robust z-score, 0 when the deviation is on the ignored side. */
  score: number;
}

export interface ServiceHealth {
  service: string;
  /** No score: fewer than MIN_BASELINE_WINDOWS usable baseline windows. */
  insufficient: boolean;
  score: number;
  level: BaselineLevel | undefined;
  /** The worst metric, which the tooltip explains. */
  worst: MetricDeviation | undefined;
  metrics: MetricDeviation[];
  /** The baseline samples per metric (the expected band is drawn from them). */
  samples: Record<BaselineMetric, number[]>;
}

const NO_SAMPLES = { latency: [], throughput: [], failureRate: [] };

export function serviceHealth(service: string, windows: WindowStat[]): ServiceHealth {
  const baseline = windows.filter((w) => BASELINE_WINDOWS.includes(w.window) && w.calls >= MIN_WINDOW_CALLS);
  if (baseline.length < MIN_BASELINE_WINDOWS) {
    return {
      service,
      insufficient: true,
      score: 0,
      level: undefined,
      worst: undefined,
      metrics: [],
      samples: NO_SAMPLES,
    };
  }
  const current = windows.find((w) => w.window === CURRENT_WINDOW) ?? {
    window: CURRENT_WINDOW,
    calls: 0,
    failures: 0,
    sumMs: 0,
  };
  const metrics = [deviation('throughput', perMinute(current), baseline.map(perMinute))];
  if (current.calls >= MIN_CURRENT_CALLS) {
    metrics.push(
      deviation(
        'latency',
        current.sumMs / current.calls,
        baseline.map((w) => w.sumMs / w.calls)
      )
    );
    metrics.push(
      deviation(
        'failureRate',
        current.failures / current.calls,
        baseline.map((w) => w.failures / w.calls)
      )
    );
  }
  const worst = metrics.reduce((a, b) => (b.score > a.score ? b : a));
  const samples = {
    latency: baseline.map((w) => w.sumMs / w.calls),
    throughput: baseline.map(perMinute),
    failureRate: baseline.map((w) => w.failures / w.calls),
  };
  return { service, insufficient: false, score: worst.score, level: levelOf(worst.score), worst, metrics, samples };
}

/** Robust z-score of `current` against `samples` for one metric. */
export function deviation(metric: BaselineMetric, current: number, samples: number[]): MetricDeviation {
  const { median: med, spread } = spreadOf(metric, samples);
  const delta = current - med;
  const counted = METRIC_SIDE[metric] === 'up' ? Math.max(delta, 0) : Math.abs(delta);
  return { metric, current, baseline: med, score: counted / spread };
}

/** Median and the floored sigma estimate of the samples. */
export function spreadOf(metric: BaselineMetric, samples: number[]): { median: number; spread: number } {
  const med = median(samples);
  const mad = median(samples.map((s) => Math.abs(s - med)));
  const floor = MAD_FLOOR[metric];
  return { median: med, spread: MAD_TO_SIGMA * Math.max(mad, floor.absolute, floor.relative * Math.abs(med)) };
}

export function median(values: number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function levelOf(score: number): BaselineLevel {
  return levelInfo(BASELINE_LEVELS.find((l) => score >= l.minScore)?.id ?? 'low').id;
}

export function levelInfo(level: BaselineLevel) {
  return BASELINE_LEVELS.find((l) => l.id === level)!;
}

/** Groups flat query rows into windows per service and scores every service. */
export function scoreServices(rows: Array<WindowStat & { service: string }>): Map<string, ServiceHealth> {
  const byService = new Map<string, WindowStat[]>();
  for (const { service, ...w } of rows) {
    byService.set(service, [...(byService.get(service) ?? []), w]);
  }
  return new Map([...byService].map(([service, windows]) => [service, serviceHealth(service, windows)]));
}

/** Tooltip text of a scored service: "Latency (avg.): 840 ms now, 120 ms baseline, score 9.4". */
export function healthTooltip(h: ServiceHealth | undefined, format: (m: BaselineMetric, v: number) => string): string {
  if (!h || h.insufficient || !h.worst) {
    return NOT_ENOUGH_HISTORY;
  }
  const w = h.worst;
  return `${METRIC_LABEL[w.metric]}: ${format(w.metric, w.current)} now, ${format(w.metric, w.baseline)} baseline, score ${h.score.toFixed(1)}`;
}

/** Expected band of a metric from baseline samples: median +/- BAND_SIGMAS * sigma, never below 0. */
export function expectedBand(metric: BaselineMetric, samples: number[]): { median: number; low: number; high: number } {
  const { median: med, spread } = spreadOf(metric, samples);
  return { median: med, low: Math.max(0, med - BAND_SIGMAS * spread), high: med + BAND_SIGMAS * spread };
}

function perMinute(w: WindowStat): number {
  return w.calls / (WINDOW_SECONDS / 60);
}
