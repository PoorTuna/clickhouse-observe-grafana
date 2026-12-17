/**
 * Metrics tab -> Visualize / Discover (APM-MET-18). Metric points live in three tables, so a
 * hand-off needs an Observe data view on the series' table (`otel_metrics_gauge|sum|histogram`);
 * without one the buttons say so.
 *
 * Fidelity (APM-MET-18 tiers): levels open as the average of Value per bucket (exact for a single
 * instance, approximate across instances: Visualize averages points, the panel averages series);
 * counters open as Counter rate (Kibana's per-second rate on the maximum, close to the panel's);
 * histogram panels open as the sum of Count (percentiles and averages are not expressible).
 */
import { TimeRange } from '@grafana/data';
import { visualizeUrl } from '../../lens/handoff';
import { EMPTY_LENS, LensState, MetricDim } from '../../lens/state';
import { makeFilter } from '../../sql/filters';
import { buildAppPageUrl } from '../../state/sharedSearch';
import { DataView, FilterPill } from '../../types';
import { MetricTable, SeriesSpec, TABLE_NAME } from '../sql/metrics';

export interface MetricsHandoffScope {
  views: DataView[];
  service: string;
  /** The Metrics tab's own search and pills (kept in the hand-off). */
  search: string;
  filters: FilterPill[];
  timeRange: TimeRange;
}

export type Fidelity = 'exact' | 'approximate' | 'partial';

/** The data view on a metrics table, shared ones first. */
export function metricsView(views: DataView[], table: MetricTable): DataView | undefined {
  const on = views.filter((v) => v.logsTable === TABLE_NAME[table]);
  return on.find((v) => v.origin === 'shared') ?? on[0];
}

/** Tooltip of the hand-off buttons when no view exists on the table. */
export function missingViewHint(table: MetricTable): string {
  return `Add a data view on ${TABLE_NAME[table]} (Configuration) to open this in Visualize and Discover.`;
}

export function visualizeMetricUrl(scope: MetricsHandoffScope, specs: SeriesSpec[]): { url: string; fidelity: Fidelity } | undefined {
  const first = specs[0];
  const view = first && metricsView(scope.views, first.table);
  if (!first || !view) {
    return undefined;
  }
  const ctx = handoffContext(scope, view, specs);
  const time = { kind: 'date_histogram' as const, id: 'met-time', field: view.columns.timestamp, label: view.columns.timestamp, interval: 'auto' };
  const names = specs.flatMap((s) => s.metrics);
  const buckets: LensState['buckets'] = [time];
  if (new Set(names).size > 1) {
    buckets.push({ kind: 'terms', id: 'met-name', field: 'MetricName', label: 'MetricName', size: 10 });
  }
  const lens: LensState = { ...EMPTY_LENS, chartType: 'line', buckets, metrics: [metricOf(first)] };
  return { url: visualizeUrl(ctx, lens), fidelity: fidelityOf(specs) };
}

export function discoverMetricUrl(scope: MetricsHandoffScope, specs: SeriesSpec[]): string | undefined {
  const first = specs[0];
  const view = first && metricsView(scope.views, first.table);
  if (!first || !view) {
    return undefined;
  }
  return buildAppPageUrl('logs', { ...handoffContext(scope, view, specs), columns: [] });
}

function handoffContext(scope: MetricsHandoffScope, view: DataView, specs: SeriesSpec[]) {
  const own = scope.search.trim();
  const kql = metricKql(specs);
  return {
    search: own ? `(${own}) and ${kql}` : kql,
    filters: [...scope.filters, makeFilter('ServiceName', scope.service, '=')],
    timeRange: scope.timeRange,
    viewId: view.id,
  };
}

/** KQL selecting the panel's metric names and the attribute values its SQL condition names. */
export function metricKql(specs: SeriesSpec[]): string {
  const names = [...new Set(specs.flatMap((s) => s.metrics))];
  const quote = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const parts = [names.length === 1 ? `MetricName:${quote(names[0])}` : `MetricName:(${names.map(quote).join(' or ')})`];
  const conds = new Set(specs.map((s) => s.where ?? '').filter(Boolean));
  if (conds.size === 1) {
    for (const m of [...conds][0].matchAll(/Attributes\['([^']+)'\] = '([^']*)'/g)) {
      parts.push(`Attributes.${m[1]}:${quote(m[2])}`);
    }
  }
  return parts.join(' and ');
}

function metricOf(s: SeriesSpec): MetricDim {
  if (s.kind === 'rate') {
    return { kind: 'metric', id: 'met-rate', op: 'counter_rate', field: 'Value', fieldLabel: 'Value', numeric: true, name: s.label };
  }
  if (s.kind === 'hist') {
    return { kind: 'metric', id: 'met-count', op: 'sum', field: 'Count', fieldLabel: 'Count', numeric: true, name: 'Count' };
  }
  return { kind: 'metric', id: 'met-avg', op: 'avg', field: 'Value', fieldLabel: 'Value', numeric: true, name: s.label };
}

function fidelityOf(specs: SeriesSpec[]): Fidelity {
  if (specs.some((s) => s.kind === 'hist')) {
    return 'partial';
  }
  return specs.length === 1 && specs[0].kind === 'level' && (specs[0].within ?? 'sum') === 'sum' && !specs[0].where ? 'exact' : 'approximate';
}

export const FIDELITY_NOTE: Record<Fidelity, string> = {
  exact: 'Same series in Visualize.',
  approximate: 'Opens the first series of this panel; instances are averaged per point, not per series.',
  partial: 'Opens the request count; percentiles and averages cannot be drawn in Visualize.',
};
