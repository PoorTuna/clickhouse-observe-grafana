import { DEFAULT_SOURCE_CONFIG, SourceConfig } from '../../types';
import { decodeLogsState } from '../urlState';
import { spanIdColumn, withInboundIdPills } from '../inboundIds';

const otelLogs = { ...DEFAULT_SOURCE_CONFIG, logsTable: 'otel_logs', columns: { ...DEFAULT_SOURCE_CONFIG.columns, traceId: 'TraceId' } } as SourceConfig & { id?: string };
const other = { ...otelLogs, logsTable: 'app_logs' };

describe('inbound ids', () => {
  it('decodes spanId from the URL', () => {
    expect(decodeLogsState(new URLSearchParams('spanId=ab12&traceId=cd34')).spanId).toBe('ab12');
    expect(decodeLogsState(new URLSearchParams('')).spanId).toBeUndefined();
  });

  it('falls back to SpanId on the OTel tables only', () => {
    expect(spanIdColumn(otelLogs)).toBe('SpanId');
    expect(spanIdColumn({ ...otelLogs, logsTable: 'otel_traces' })).toBe('SpanId');
    expect(spanIdColumn(other)).toBeUndefined();
  });

  it('uses the APM setting for the APM logs view', () => {
    expect(spanIdColumn({ ...otelLogs, id: 'v1' }, { logsViewId: 'v1', logsSpanIdColumn: 'span_id' })).toBe('span_id');
    expect(spanIdColumn({ ...other, id: 'v1' }, { logsViewId: 'v1', logsSpanIdColumn: 'span_id' })).toBe('span_id');
    expect(spanIdColumn({ ...other, id: 'v2' }, { logsViewId: 'v1', logsSpanIdColumn: 'span_id' })).toBeUndefined();
  });

  it('seeds trace and span pills, and nothing without ids', () => {
    const base: never[] = [];
    expect(withInboundIdPills(base, otelLogs, {})).toBe(base);
    const pills = withInboundIdPills(base, otelLogs, { traceId: 't1', spanId: 's1' });
    expect(pills.map((p) => [p.field, p.value])).toEqual([
      ['TraceId', 't1'],
      ['SpanId', 's1'],
    ]);
    expect(withInboundIdPills(base, other, { spanId: 's1' })).toBe(base);
  });
});
