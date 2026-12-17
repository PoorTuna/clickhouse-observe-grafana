import { spanDetailQuery, traceErrorsQuery, traceItemsQuery, TraceItem } from '../contracts/trace';
import { criticalPath } from '../components/waterfall/criticalPath';
import {
  errorMessageToShow,
  formatShare,
  groupByPrefix,
  pluralize,
  showStatusMessage,
  spanFacts,
  statusSeverity,
} from '../components/waterfall/spanInfo';
import { ancestorsOf, asyncSpanIds, buildWaterfall, foldableIds, visibleRows } from '../components/waterfall/tree';

const T0 = 1_000_000_000;
function item(
  id: string,
  parentId: string,
  startUs: number,
  durationUs: number,
  extra: Partial<TraceItem> = {}
): TraceItem {
  return {
    id,
    parentId,
    name: `span-${id}`,
    service: 'svc',
    timestampUs: T0 + startUs,
    durationUs,
    kind: 'Internal',
    isTransaction: parentId === '',
    outcome: 'success',
    spanType: '',
    spanSubtype: '',
    httpStatus: 0,
    errorCount: 0,
    outgoingLinks: 0,
    dbStatement: '',
    ...extra,
  };
}

describe('buildWaterfall', () => {
  it('orders depth first with siblings by start time and counts descendants', () => {
    const w = buildWaterfall([
      item('c', 'r', 500, 100),
      item('r', '', 0, 1000),
      item('b', 'r', 100, 100),
      item('b1', 'b', 110, 10),
    ]);
    expect(w.rows.map((r) => r.id)).toEqual(['r', 'b', 'b1', 'c']);
    expect(w.rows.map((r) => r.depth)).toEqual([0, 1, 2, 1]);
    expect(w.rows[0].descendants).toBe(3);
    expect(w.state).toBe('full');
    expect(w.axisUs).toBe(1000);
  });

  it('axis is the end of the last item, not the root duration', () => {
    const w = buildWaterfall([item('r', '', 0, 100), item('a', 'r', 50, 400)]);
    expect(w.axisUs).toBe(450);
  });

  it('attaches orphans and extra roots to the root and marks the trace partial', () => {
    const w = buildWaterfall([item('r', '', 0, 1000), item('o', 'missing', 200, 50), item('r2', '', 300, 10)]);
    expect(w.state).toBe('partial');
    expect(
      w.rows
        .filter((r) => r.isOrphan)
        .map((r) => r.id)
        .sort()
    ).toEqual(['o', 'r2']);
    expect(w.rows).toHaveLength(3);
  });

  it('roots at the earliest parentless item when there are several', () => {
    const w = buildWaterfall([item('late', '', 500, 10), item('early', '', 0, 10)]);
    expect(w.rootId).toBe('early');
  });

  it('roots at the first orphan when no span is parentless', () => {
    const w = buildWaterfall([item('b', 'x', 100, 10), item('a', 'y', 0, 10)]);
    expect(w.rootId).toBe('a');
    expect(w.state).toBe('partial');
  });

  it('shifts a child that starts before its parent so it is centred inside it', () => {
    const w = buildWaterfall([item('r', '', 0, 1000), item('c', 'r', -100, 200)]);
    const c = w.rows.find((r) => r.id === 'c')!;
    expect(c.offset).toBe(-100);
    expect(c.skew + c.offset).toBe(400);
  });

  it('survives a parent cycle without looping', () => {
    const w = buildWaterfall([item('r', '', 0, 100), item('a', 'b', 10, 10), item('b', 'a', 20, 10)]);
    expect(w.rows.length).toBeLessThanOrEqual(3);
  });

  it('reports an empty trace and a missing entry', () => {
    expect(buildWaterfall([]).state).toBe('empty');
    expect(buildWaterfall([item('r', '', 0, 10)], [], 'nope').state).toBe('missingEntry');
  });

  it('places error marks at the span offset plus skew and ignores unknown spans', () => {
    const w = buildWaterfall(
      [item('r', '', 0, 1000), item('c', 'r', 100, 100)],
      [
        { spanId: 'c', timestampUs: T0 + 150, type: 'E', message: 'm', stack: '', fromStatus: false },
        { spanId: 'zz', timestampUs: T0 + 150, type: 'E', message: 'm', stack: '', fromStatus: false },
      ]
    );
    expect(w.marks).toEqual([expect.objectContaining({ spanId: 'c', at: 150 })]);
  });
});

describe('folding helpers', () => {
  const w = buildWaterfall([
    item('r', '', 0, 1000),
    item('a', 'r', 10, 100),
    item('a1', 'a', 20, 10),
    item('b', 'r', 200, 10),
  ]);
  it('hides the subtree of a collapsed row', () => {
    expect(visibleRows(w.rows, new Set(['a'])).map((r) => r.id)).toEqual(['r', 'a', 'b']);
    expect(visibleRows(w.rows, new Set(['r'])).map((r) => r.id)).toEqual(['r']);
    expect(visibleRows(w.rows, new Set()).map((r) => r.id)).toEqual(['r', 'a', 'a1', 'b']);
  });
  it('lists foldable rows and ancestors', () => {
    expect(foldableIds(w.rows)).toEqual(['r', 'a']);
    expect(ancestorsOf(w.rows, 'a1')).toEqual(['a', 'r']);
  });
});

describe('criticalPath', () => {
  it('follows the last-ending child and keeps the parent self time around it', () => {
    const w = buildWaterfall([
      item('r', '', 0, 100_000),
      item('a', 'r', 10_000, 20_000),
      item('b', 'r', 40_000, 50_000),
    ]);
    const path = criticalPath(w.rows);
    expect(path.has('b')).toBe(true);
    expect(path.has('a')).toBe(true);
    const self = path
      .get('r')!
      .filter((s) => s.self)
      .map((s) => [s.offset, s.duration])
      .sort((x, y) => x[0] - y[0]);
    expect(self).toEqual([
      [0, 10_000],
      [30_000, 10_000],
      [90_000, 10_000],
    ]);
  });

  it('drops a child that overlaps a later-ending sibling', () => {
    const w = buildWaterfall([
      item('r', '', 0, 100_000),
      item('a', 'r', 10_000, 60_000),
      item('b', 'r', 20_000, 70_000),
    ]);
    const path = criticalPath(w.rows);
    expect(path.has('b')).toBe(true);
    expect(path.has('a')).toBe(false);
  });

  it('keeps children that end after the root (real intervals, not the parent window)', () => {
    const w = buildWaterfall([
      item('r', '', 0, 100_000),
      item('a', 'r', 10_000, 20_000),
      item('late', 'r', 50_000, 100_000),
      item('deep', 'late', 120_000, 60_000),
    ]);
    const path = criticalPath(w.rows);
    expect(path.has('late')).toBe(true);
    expect(path.has('deep')).toBe(true);
    expect(path.has('a')).toBe(true);
    const deep = path.get('deep')!.find((s) => s.self)!;
    expect(deep.offset + deep.duration).toBe(180_000);
  });

  it('a leaf root is all self time', () => {
    const w = buildWaterfall([item('r', '', 0, 500)]);
    expect(
      criticalPath(w.rows)
        .get('r')!
        .filter((s) => s.self)
    ).toEqual([{ id: 'r', offset: 0, duration: 500, self: true }]);
  });

  it('is empty without rows', () => {
    expect(criticalPath([]).size).toBe(0);
  });
});

describe('contracts', () => {
  const input = { database: 'otel', tracesTable: 'otel_traces', traceId: 'abc123' };
  it('items: window lookup, dedupe and cap', () => {
    const q = traceItemsQuery(input)!;
    expect(q.sql).toContain('"otel"."otel_traces_trace_id_ts"');
    expect(q.sql).toContain("TraceId = 'abc123'");
    expect(q.sql).toContain('LIMIT 1 BY SpanId');
    expect(q.sql).toContain('LIMIT 5000');
  });
  it('rejects ids that are not hex so URL input never reaches SQL', () => {
    expect(traceItemsQuery({ ...input, traceId: "x'; DROP TABLE t; --" })).toBeNull();
    expect(traceErrorsQuery({ ...input, traceId: '' })).toBeNull();
    expect(spanDetailQuery({ ...input, spanId: "a'b" })).toBeNull();
  });
  it('items map rows', () => {
    const [first] = traceItemsQuery(input)!.map([
      {
        id: 's1',
        parentId: '',
        name: 'n',
        service: 'a',
        timestampUs: 5,
        durationUs: 7,
        kind: 'Server',
        isTransaction: 1,
        outcome: 'failure',
        httpStatus: 503,
        errorCount: 2,
      },
    ]);
    expect(first).toMatchObject({
      id: 's1',
      isTransaction: true,
      outcome: 'failure',
      httpStatus: 503,
      errorCount: 2,
      timestampUs: 5,
    });
  });
  it('errors read exception events and error-status spans without one', () => {
    const q = traceErrorsQuery(input)!;
    expect(q.sql).toContain('ARRAY JOIN Events.Timestamp');
    expect(q.sql).toContain("evName = 'exception'");
    expect(q.sql).toContain("StatusCode = 'Error' AND NOT has(Events.Name, 'exception')");
    expect(
      q.map([
        { spanId: 's', timestampUs: 1, type: 'E', message: 'm', stack: 'st', fromStatus: 0 },
        { spanId: 't', timestampUs: 2, type: '', message: 'boom', stack: '', fromStatus: 1 },
      ])
    ).toEqual([
      { spanId: 's', timestampUs: 1, type: 'E', message: 'm', stack: 'st', fromStatus: false },
      { spanId: 't', timestampUs: 2, type: '', message: 'boom', stack: '', fromStatus: true },
    ]);
  });
  it('detail zips attribute maps, links and the incoming count', () => {
    const q = spanDetailQuery({ ...input, spanId: 'ff00' })!;
    expect(q.sql).toContain("SpanId = 'ff00'");
    const d = q.map([
      {
        id: 'ff00',
        spanKeys: ['b', 'a'],
        spanVals: ['2', '1'],
        resKeys: ['service.name'],
        resVals: ['x'],
        linkTraces: ['t'],
        linkSpans: ['s'],
        incoming: 3,
        timestampMs: 9,
      },
    ])!;
    expect(d.spanAttributes.map((p) => p.key)).toEqual(['a', 'b']);
    expect(d.links).toEqual([{ traceId: 't', spanId: 's' }]);
    expect(d.incomingLinks).toBe(3);
    expect(q.map([])).toBeNull();
  });
});

describe('spanInfo', () => {
  const kv = (key: string, value: string) => ({ key, value });
  it('reads the statement and HTTP line with either semconv', () => {
    expect(spanFacts([kv('db.statement', 'SELECT 1')], 'Client').dbStatement).toBe('SELECT 1');
    expect(spanFacts([kv('http.method', 'POST'), kv('http.url', 'http://x/y')], 'Client').httpLine).toBe(
      'POST http://x/y'
    );
  });
  it('names the dependency of client spans only', () => {
    expect(spanFacts([kv('server.address', 'api.stripe.com'), kv('server.port', '443')], 'Client').dependency).toBe(
      'api.stripe.com:443'
    );
    expect(spanFacts([kv('db.system', 'redis')], 'Client').dependency).toBe('redis');
    expect(spanFacts([kv('peer.service', 'cart')], 'Client').dependency).toBe('cart');
    expect(spanFacts([kv('server.address', 'h')], 'Server').dependency).toBe('');
  });
  it('groups by prefix and classifies status', () => {
    expect(
      groupByPrefix([kv('service.name', 'a'), kv('host.name', 'h'), kv('service.version', '1')]).map((g) => [
        g.group,
        g.items.length,
      ])
    ).toEqual([
      ['host', 1],
      ['service', 2],
    ]);
    expect([200, 404, 503, 0].map(statusSeverity)).toEqual(['success', 'warning', 'error', 'info']);
  });
});

describe('span flyout text', () => {
  it('shows a tiny share as < 0.1', () => {
    expect(formatShare(0)).toBe('0.0');
    expect(formatShare(0.03)).toBe('< 0.1');
    expect(formatShare(0.1)).toBe('0.1');
    expect(formatShare(42.26)).toBe('42.3');
  });

  it('shows the exception message once', () => {
    expect(errorMessageToShow({ message: 'boom', stack: 'Error: boom\n  at x' })).toBe('');
    expect(errorMessageToShow({ message: 'boom', stack: 'at x' })).toBe('boom');
    expect(showStatusMessage('boom', [{ message: 'boom' }])).toBe(false);
    expect(showStatusMessage('boom', [{ message: 'other' }])).toBe(false);
    expect(showStatusMessage('boom', [])).toBe(true);
    expect(showStatusMessage('', [])).toBe(false);
  });
});

describe('span facts and labels', () => {
  it('pluralises counts', () => {
    expect(pluralize(1, 'error')).toBe('1 error');
    expect(pluralize(3, 'error')).toBe('3 errors');
  });
  it('http line falls back to the path when there is no full url', () => {
    const attrs = [
      { key: 'http.request.method', value: 'GET' },
      { key: 'url.path', value: '/api/cart' },
    ];
    expect(spanFacts(attrs, 'Server').httpLine).toBe('GET /api/cart');
    expect(spanFacts([...attrs, { key: 'url.full', value: 'http://h/api/cart' }], 'Server').httpLine).toBe('GET http://h/api/cart');
  });
});

describe('asyncSpanIds', () => {
  it('marks spans that end after their parent and ignores nested ones', () => {
    const w = buildWaterfall([
      item('r', '', 0, 100_000),
      item('inner', 'r', 10_000, 20_000),
      item('late', 'r', 50_000, 200_000),
    ]);
    expect(Array.from(asyncSpanIds(w.rows))).toEqual(['late']);
  });
});
