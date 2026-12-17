/**
 * Data view presets for the "Create data view" form: Logs and Traces follow the OpenTelemetry
 * ClickHouse exporter schema (otel_logs / otel_traces), Generic makes no assumptions. A preset only
 * prefills the form; nothing about it is stored on a view (see `inferViewPreset` for edits).
 */
import { ColumnMapping, EMPTY_COLUMN_MAPPING, OTEL_COLUMN_MAPPING } from '../types';

export type ViewPreset = 'logs' | 'traces' | 'generic';

export interface ViewPresetDef {
  id: ViewPreset;
  label: string;
  description: string;
  /** Default table name; '' = none. */
  table: string;
  mapping: ColumnMapping;
  /** Label of the "Body / message" field for this preset. */
  bodyLabel: string;
  bodyDescription: string;
  /** Extra columns pinned by default (matched against discovered fields by column name). */
  pinned: string[];
}

export const VIEW_PRESETS: Record<ViewPreset, ViewPresetDef> = {
  logs: {
    id: 'logs',
    label: 'Logs (OTel)',
    description: 'OpenTelemetry ClickHouse exporter logs table (otel_logs).',
    table: 'otel_logs',
    mapping: { ...OTEL_COLUMN_MAPPING },
    bodyLabel: 'Body / message field',
    bodyDescription: 'The primary text content of each log line.',
    pinned: [],
  },
  traces: {
    id: 'traces',
    label: 'Traces (OTel)',
    description: 'OpenTelemetry ClickHouse exporter traces table (otel_traces); the span name is the message.',
    table: 'otel_traces',
    mapping: {
      ...OTEL_COLUMN_MAPPING,
      body: 'SpanName',
      severity: 'StatusCode',
    },
    bodyLabel: 'Span name field',
    bodyDescription: 'The span name, shown as the Message column.',
    pinned: ['SpanId', 'ParentSpanId', 'Duration'],
  },
  generic: {
    id: 'generic',
    label: 'Generic',
    description: 'Any table: choose the columns yourself, no schema assumed.',
    table: '',
    mapping: { ...EMPTY_COLUMN_MAPPING },
    bodyLabel: 'Body / message field',
    bodyDescription: 'The primary text content of each log line.',
    pinned: [],
  },
};

export const VIEW_PRESET_ORDER: ViewPreset[] = ['logs', 'traces', 'generic'];

/** Preset a stored view most likely came from; Generic when it is not recognisably OTel. */
export function inferViewPreset(view: { isOtel?: boolean; logsTable?: string; columns: ColumnMapping }): ViewPreset {
  if (!view.isOtel) {
    return 'generic';
  }
  if (view.columns.body === 'SpanName' || /trace/i.test(view.logsTable ?? '')) {
    return 'traces';
  }
  return 'logs';
}

/** Mapped columns of the preset (top-level names) that the table does not have. */
export function presetMissingColumns(preset: ViewPreset, tableColumnNames: string[]): string[] {
  if (preset === 'generic' || tableColumnNames.length === 0) {
    return [];
  }
  const have = new Set(tableColumnNames);
  const m = VIEW_PRESETS[preset].mapping;
  return [m.timestamp, m.body, m.severity, m.traceId, m.serviceName, m.spanAttributes].filter(
    (c): c is string => Boolean(c) && !have.has(c)
  );
}
