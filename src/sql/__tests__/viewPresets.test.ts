import { EMPTY_COLUMN_MAPPING, OTEL_COLUMN_MAPPING } from '../../types';
import { inferViewPreset, presetMissingColumns, VIEW_PRESETS } from '../viewPresets';

describe('viewPresets', () => {
  it('logs preset follows the OTel logs schema', () => {
    expect(VIEW_PRESETS.logs.table).toBe('otel_logs');
    expect(VIEW_PRESETS.logs.mapping).toEqual(OTEL_COLUMN_MAPPING);
  });

  it('traces preset maps the span name and status code', () => {
    expect(VIEW_PRESETS.traces.table).toBe('otel_traces');
    expect(VIEW_PRESETS.traces.mapping.body).toBe('SpanName');
    expect(VIEW_PRESETS.traces.mapping.severity).toBe('StatusCode');
    expect(VIEW_PRESETS.traces.pinned).toContain('Duration');
  });

  it('generic assumes nothing', () => {
    expect(VIEW_PRESETS.generic.table).toBe('');
    expect(VIEW_PRESETS.generic.mapping).toEqual(EMPTY_COLUMN_MAPPING);
  });

  it('infers the preset of stored views', () => {
    expect(inferViewPreset({ isOtel: false, logsTable: 'otel_logs', columns: OTEL_COLUMN_MAPPING })).toBe('generic');
    expect(inferViewPreset({ isOtel: true, logsTable: 'otel_logs', columns: OTEL_COLUMN_MAPPING })).toBe('logs');
    expect(inferViewPreset({ isOtel: true, logsTable: 'x', columns: VIEW_PRESETS.traces.mapping })).toBe('traces');
    expect(inferViewPreset({ logsTable: 'x', columns: EMPTY_COLUMN_MAPPING } as never)).toBe('generic');
  });

  it('reports preset columns the table lacks, never for generic or unknown columns', () => {
    expect(presetMissingColumns('logs', ['Timestamp', 'Body', 'SeverityText', 'TraceId', 'ServiceName', 'SpanAttributes'])).toEqual([]);
    expect(presetMissingColumns('traces', ['Timestamp', 'Body'])).toEqual(['SpanName', 'StatusCode', 'TraceId', 'ServiceName', 'SpanAttributes']);
    expect(presetMissingColumns('generic', ['a'])).toEqual([]);
    expect(presetMissingColumns('logs', [])).toEqual([]);
  });
});
