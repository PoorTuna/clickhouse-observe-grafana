/**
 * Traces list -> Discover (APM-TRACES-01 "Explore traces"): the spans in the page's search context
 * with the columns Kibana's trace explorer opens with (time and service are Discover's core
 * columns): span name, kind, duration and status.
 */
import { makeColumnKey } from '../data/columns';
import { makeFilter } from '../sql/filters';
import { buildAppPageUrl } from '../state/sharedSearch';
import { ColumnType, SelectedColumn } from '../types';
import { ApmScope } from './handoff';

type ColumnSpec = { id: string; expr: string; name: string; type: ColumnType; core?: boolean };

const EXPLORE_COLUMNS: ColumnSpec[] = [
  { id: 'SpanName', expr: 'SpanName', name: 'Span name', type: 'string' },
  { id: 'SpanKind', expr: 'SpanKind', name: 'Kind', type: 'exact' },
  { id: 'Duration', expr: 'Duration', name: 'Duration', type: 'number' },
  { id: 'StatusCode', expr: 'StatusCode', name: 'Status', type: 'exact' },
];

/** Discover on `scope`'s spans; `root` limits it to root spans (the list's rows) of a service + name. */
export function exploreTracesUrl(scope: ApmScope, root?: { service: string; name: string }): string {
  const filters = [...scope.filters];
  if (root) {
    filters.push(makeFilter('ServiceName', root.service, '='), makeFilter('SpanName', root.name, '='), makeFilter('ParentSpanId', '', '='));
  }
  return buildAppPageUrl('logs', {
    search: scope.search,
    filters,
    timeRange: scope.timeRange,
    viewId: scope.view.id,
    columns: exploreColumns(scope.view.columns),
  });
}

/** Time and service first (the view's own columns), then the span columns. */
export function exploreColumns(view: { timestamp: string; serviceName: string }): SelectedColumn[] {
  const lead: ColumnSpec[] = [
    { id: 'timestamp', expr: view.timestamp, name: 'Time', type: 'time', core: true },
    { id: 'serviceName', expr: view.serviceName, name: 'Service', type: 'exact', core: true },
  ];
  return [...lead, ...EXPLORE_COLUMNS].filter((c) => c.expr).map((c) => ({
    id: c.id,
    key: makeColumnKey(c.id),
    sqlExpr: c.expr,
    displayName: c.name,
    type: c.type,
    // Time and service are Discover's core columns: Discover restores them from the view's mapping.
    isCore: Boolean(c.core),
  }));
}
