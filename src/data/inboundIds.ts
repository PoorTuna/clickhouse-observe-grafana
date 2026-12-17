/**
 * Inbound trace / span id filters for Discover (`?traceId=` and `?spanId=`, see
 * docs/spec/apm/logs.md APM-LOGS-06). Pure: LogsExplorer calls it once at mount to seed filter pills.
 *
 * Data views have no span id column role (only `columns.traceId`), so the span id column is, in
 * order: the APM setting `logsSpanIdColumn` when this is the APM logs view, then the OTel exporter's
 * default name `SpanId` when the view's table is one of the exporter's tables (`otel_logs`,
 * `otel_traces`). Any other table gets no span pill: guessing a column name there would break the
 * query, so the id is ignored instead (the trace pill still applies).
 */
import { LOGS_TABLE, TRACES_TABLE } from '../apm/constants';
import { addFilterPill, makeFilter } from '../sql/filters';
import { FilterPill, SourceConfig } from '../types';

/** The exporter's span id column. */
export const OTEL_SPAN_ID_COLUMN = 'SpanId';

const OTEL_TABLES = new Set([LOGS_TABLE, TRACES_TABLE]);

export interface InboundIds {
  traceId?: string;
  spanId?: string;
}

export interface SpanColumnSettings {
  /** apm.logsViewId: the data view the span id column setting belongs to. */
  logsViewId?: string;
  /** apm.logsSpanIdColumn */
  logsSpanIdColumn?: string;
}

/** The column holding span ids in `config`'s table, or undefined when it is unknown. */
export function spanIdColumn(
  config: SourceConfig & { id?: string },
  settings: SpanColumnSettings = {}
): string | undefined {
  const configured = settings.logsSpanIdColumn?.trim();
  if (configured && settings.logsViewId && settings.logsViewId === config.id) {
    return configured;
  }
  if (OTEL_TABLES.has(config.logsTable)) {
    return (config.logsTable === LOGS_TABLE && configured) || OTEL_SPAN_ID_COLUMN;
  }
  return undefined;
}

/** Appends the `=` pills for the inbound ids that this view can filter on. */
export function withInboundIdPills(
  filters: FilterPill[],
  config: SourceConfig & { id?: string },
  ids: InboundIds,
  settings: SpanColumnSettings = {}
): FilterPill[] {
  let result = filters;
  if (ids.traceId && config.columns.traceId) {
    result = addFilterPill(result, makeFilter(config.columns.traceId, ids.traceId, '='));
  }
  const spanColumn = spanIdColumn(config, settings);
  if (ids.spanId && spanColumn) {
    result = addFilterPill(result, makeFilter(spanColumn, ids.spanId, '='));
  }
  return result;
}
