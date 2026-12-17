import { APM_LINK_PAD_MS, apmLinksForRow } from '../discoverLinks';
import { traceSummaryQuery } from '../contracts/traceSummary';

const TRACE = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

describe('apmLinksForRow', () => {
  it('links the trace with the span and a padded range', () => {
    const { trace } = apmLinksForRow({ traceId: TRACE, spanId: 'abcd', timestampMs: 1_000_000 });
    const url = new URL(trace!, 'http://x');
    expect(url.pathname.endsWith(`/apm/traces/${TRACE}`)).toBe(true);
    expect(url.searchParams.get('span')).toBe('abcd');
    expect(url.searchParams.get('from')).toBe(String(1_000_000 - APM_LINK_PAD_MS));
    expect(url.searchParams.get('to')).toBe(String(1_000_000 + APM_LINK_PAD_MS));
  });

  it('links the service, encoded, and skips missing or invalid ids', () => {
    const links = apmLinksForRow({ traceId: 'not hex', service: 'a/b' });
    expect(links.trace).toBeUndefined();
    expect(links.service).toContain('/apm/services/a%2Fb');
    expect(apmLinksForRow({})).toEqual({});
  });
});

describe('traceSummaryQuery', () => {
  it('is keyed by trace id through the lookup window and rejects bad ids', () => {
    const q = traceSummaryQuery({ database: 'otel', tracesTable: 'otel_traces', traceId: TRACE })!;
    expect(q.sql).toContain('otel_traces_trace_id_ts');
    expect(q.sql).toContain(`TraceId = '${TRACE}'`);
    expect(traceSummaryQuery({ database: 'otel', tracesTable: 'otel_traces', traceId: "x'; drop" })).toBeNull();
  });

  it('maps the row, and no spans to null', () => {
    const q = traceSummaryQuery({ database: 'otel', tracesTable: 'otel_traces', traceId: TRACE })!;
    expect(q.map([{ rootService: 'cart', rootName: 'GET /', durationMs: 12.5, spans: '4', errors: '1' }])).toEqual({
      rootService: 'cart',
      rootName: 'GET /',
      durationMs: 12.5,
      spans: 4,
      errors: 1,
    });
    expect(q.map([{ spans: 0 }])).toBeNull();
    expect(q.map([])).toBeNull();
  });
});
