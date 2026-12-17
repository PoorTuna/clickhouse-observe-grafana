/**
 * APM -> Discover / Visualize hand-offs (feature 6, APM build plan "Experience"). Every hand-off
 * is a URL carrying the shared search context (query, pills, time, data view) plus the APM scope
 * (service, transaction name) as filter pills, so the user lands on the same spans.
 *
 * Transactions are scoped with KQL on the span kind: Discover and Visualize have no "root span"
 * filter, so root spans of other kinds (about 19% in the lab: browser, load generator) are not in
 * the hand-off. The APM tables say so in their source note.
 */
import { TimeRange } from '@grafana/data';
import { DataView, FilterPill } from '../types';
import { makeFilter } from '../sql/filters';
import { buildAppPageUrl } from '../state/sharedSearch';
import { visualizeUrl } from '../lens/handoff';
import { EMPTY_LENS, LensState, MetricDim } from '../lens/state';
import { RAW_KIND, RAW_STATUS_ERROR } from './constants';

export interface ApmScope {
  view: DataView;
  search: string;
  filters: FilterPill[];
  timeRange: TimeRange;
  service?: string;
  transactionName?: string;
  /** Limit to transactions (SERVER / CONSUMER spans). */
  transactionsOnly?: boolean;
}

export type ApmChartKind = 'latency' | 'throughput' | 'failureRate';

/** Discover on the traces view, showing the scope's spans. */
export function discoverSpansUrl(scope: ApmScope): string {
  return buildAppPageUrl('logs', { ...handoffContext(scope), columns: [] });
}

/** Visualize with the chart an APM panel draws, on raw spans, ready to extend or add to a dashboard. */
export function visualizeChartUrl(scope: ApmScope, kind: ApmChartKind): string {
  return visualizeUrl(handoffContext(scope), chartLens(kind, scope.view.columns.timestamp));
}

/** The Lens state of an APM chart: time on X, the chart's metric(s) on Y. */
export function chartLens(kind: ApmChartKind, timeField: string): LensState {
  const time = { kind: 'date_histogram' as const, id: 'apm-time', field: timeField, label: timeField, interval: 'auto' };
  return { ...EMPTY_LENS, chartType: 'line', buckets: [time], metrics: METRICS[kind] };
}

const DURATION = { Duration: { expr: 'Duration', numeric: true } };

const METRICS: Record<ApmChartKind, MetricDim[]> = {
  latency: [
    formula('apm-avg', 'Average', 'average(Duration) / 1000000', { id: 'duration', durationUnit: 'ms' }),
    formula('apm-p95', '95th percentile', 'percentile(Duration, percentile=95) / 1000000', { id: 'duration', durationUnit: 'ms' }),
    formula('apm-p99', '99th percentile', 'percentile(Duration, percentile=99) / 1000000', { id: 'duration', durationUnit: 'ms' }),
  ],
  throughput: [{ kind: 'metric', id: 'apm-tpm', op: 'count', name: 'Throughput', normalize: 'm' }],
  failureRate: [
    formula('apm-failed', 'Failed transaction rate', `count(kql='StatusCode:${RAW_STATUS_ERROR}') / count()`, { id: 'percent', decimals: 1 }),
  ],
};

function formula(id: string, name: string, text: string, format: MetricDim['format']): MetricDim {
  return { kind: 'metric', id, op: 'formula', name, formula: text, formulaFields: DURATION, format } as MetricDim;
}

function handoffContext(scope: ApmScope) {
  const pills: FilterPill[] = [...scope.filters];
  if (scope.service) {
    pills.push(makeFilter('ServiceName', scope.service, '='));
  }
  if (scope.transactionName) {
    pills.push(makeFilter('SpanName', scope.transactionName, '='));
  }
  return {
    search: withTransactionKinds(scope.search, scope.transactionsOnly ?? false),
    filters: pills,
    timeRange: scope.timeRange,
    viewId: scope.view.id,
  };
}

function withTransactionKinds(search: string, transactionsOnly: boolean): string {
  if (!transactionsOnly) {
    return search;
  }
  const kinds = `SpanKind:(${RAW_KIND.server} or ${RAW_KIND.consumer})`;
  return search.trim() ? `(${search.trim()}) and ${kinds}` : kinds;
}

/** Discover on the traces view, showing the spans of one trace (or one span of it) in `timeRange`. */
export function traceDiscoverUrl(view: DataView, timeRange: TimeRange, traceId: string, spanId?: string): string {
  const filters = [makeFilter('TraceId', traceId, '=')];
  if (spanId) {
    filters.push(makeFilter('SpanId', spanId, '='));
  }
  return buildAppPageUrl('logs', { search: '', filters, timeRange, viewId: view.id, columns: [] });
}

/** Discover on the logs view, the logs of one resource attribute (host.name, container.id, k8s.pod.name) in `timeRange`. */
export function resourceLogsDiscoverUrl(view: DataView, timeRange: TimeRange, attribute: string, value: string): string {
  const filters = [makeFilter(`ResourceAttributes['${attribute}']`, value, '=')];
  return buildAppPageUrl('logs', { search: '', filters, timeRange, viewId: view.id, columns: [] });
}
