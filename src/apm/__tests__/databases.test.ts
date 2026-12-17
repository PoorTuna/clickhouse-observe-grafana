import { createHash } from 'crypto';
import {
  dbQueriesQuery,
  dbQuerySamplesQuery,
  dbQueryServicesQuery,
  dbQuerySeriesQuery,
  dbQueryStatementsQuery,
  dbQueryTransactionsQuery,
  DbMatch,
  summarise,
} from '../contracts/databases';
import { databasesLink, dbQueryKql, dbQueryLink, dbTraceLink } from '../databasesLinks';
import { distinct, filterAndSort, pageOf, parseSort, truncateMiddle } from '../databasesTable';
import { commandNorm, isCommandSystem, isQueryHash } from '../sql/dbStatement';

const base = { database: 'otel', tracesTable: 'otel_traces', conditions: [] as string[] };
const match: DbMatch = {
  system: 'postgresql',
  hash: '952027886320501470',
  statements: ["SELECT 'a' FROM t WHERE id = 1"],
  services: ['product-catalog'],
  spanNames: ['sql.conn.query'],
};

describe('queries list (DC-DB-01)', () => {
  const q = dbQueriesQuery({ ...base, rangeSeconds: 600 });
  it('reads both statement spellings, falls back to the span name, never reads the resource', () => {
    expect(q.source).toBe('raw');
    expect(q.sql).toContain("SpanAttributes['db.query.text']");
    expect(q.sql).toContain("SpanAttributes['db.statement']");
    expect(q.sql).toContain('SpanName) AS stmt');
    expect(q.sql).toContain("SpanKind = 'Client'");
    expect(q.sql).not.toContain('ResourceAttributes');
  });
  it('groups by raw statement first and normalises the distinct ones', () => {
    expect(q.sql).toContain('normalizeQuery(stmt)');
    expect(q.sql).toContain('GROUP BY dbsys, ns, stmt, svc');
    expect(q.sql).toContain('GROUP BY dbsys, ns, cityHash64(norm)');
    expect(q.sql).toContain('ORDER BY sumUs DESC');
  });
  it('applies the search conditions to the spans', () => {
    expect(dbQueriesQuery({ ...base, conditions: ["ServiceName = 'cart'"], rangeSeconds: 60 }).sql).toContain(
      "ServiceName = 'cart'"
    );
  });
  it('maps rows to latency, throughput, failed rate and the share of the largest total time', () => {
    const rows = q.map([
      {
        dbsys: 'postgresql',
        ns: 'db',
        hash: '1',
        normText: 'N',
        statement: 'S',
        calls: 600,
        failed: 60,
        sumUs: 6_000_000,
        p95Ns: 20e6,
        services: ['a'],
      },
      {
        dbsys: 'redis',
        ns: '',
        hash: '2',
        normText: 'GET ?',
        statement: 'GET ?',
        calls: 60,
        failed: 0,
        sumUs: 600_000,
        p95Ns: null,
        services: [],
      },
    ]);
    expect(rows[0]).toMatchObject({
      avgMs: 10,
      throughput: 60,
      failureRate: 0.1,
      p95Ms: 20,
      totalMs: 6000,
      impact: 100,
      services: ['a'],
    });
    expect(rows[1].p95Ms).toBeNull();
    expect(rows[1].impact).toBeCloseTo(10);
  });
});

describe('query detail', () => {
  it('resolves the raw statements of a hash with the services and span names that ran them', () => {
    const q = dbQueryStatementsQuery({ ...base, system: 'postgresql', hash: '952027886320501470' });
    expect(q.sql).toContain("dbsys = 'postgresql'");
    expect(q.sql).toContain("toString(cityHash64(norm)) = '952027886320501470'");
    const out = q.map([
      { stmt: 'A', namespaces: ['db', ''], services: ['s1'], spanNames: ['op'], normText: 'N' },
      { stmt: 'B', namespaces: ['db'], services: ['s1', 's2'], spanNames: ['op'], normText: 'N' },
    ]);
    expect(out).toEqual({
      statements: ['A', 'B'],
      namespaces: ['db'],
      services: ['s1', 's2'],
      spanNames: ['op'],
      normalised: 'N',
    });
  });
  it('rejects a hash that is not a number (it is inlined in SQL)', () => {
    expect(() => dbQueryStatementsQuery({ ...base, system: 'x', hash: "1' OR 1=1" })).toThrow('Invalid query id');
  });
  it('filters spans by statement and narrows the scan with the ordering key', () => {
    const sql = dbQuerySeriesQuery({ ...base, match, bucketSeconds: 60 }).sql;
    expect(sql).toContain("stmt IN ('SELECT \\'a\\' FROM t WHERE id = 1')");
    expect(sql).toContain("ServiceName IN ('product-catalog')");
    expect(sql).toContain("SpanName IN ('sql.conn.query')");
    expect(sql).toContain('INTERVAL 60 SECOND');
  });
  it('matches command systems by their command, not a statement list', () => {
    const sql = dbQueryServicesQuery({ ...base, match: { system: 'redis', hash: '5', statements: [] } }).sql;
    expect(sql).toContain("toString(cityHash64(concat(upper(splitByChar(' ', trimBoth(stmt))[1])");
    expect(sql).not.toContain('stmt IN');
  });
  it('finds dependent transactions from the root spans of a sample of the newest traces', () => {
    const sql = dbQueryTransactionsQuery({ ...base, match }).sql;
    expect(sql).toContain("ParentSpanId = ''");
    expect(sql).toContain('TraceId IN (SELECT TraceId FROM');
    expect(sql).toContain('LIMIT 1000');
  });
  it('lists the slowest runs with their trace and span ids', () => {
    const q = dbQuerySamplesQuery({ ...base, match });
    expect(q.sql).toContain('ORDER BY Duration DESC');
    expect(
      q.map([{ TraceId: 't', SpanId: 's', Timestamp: '2026-01-01 00:00:00', svc: 'a', ms: 5, StatusCode: 'Error' }])[0]
    ).toMatchObject({
      traceId: 't',
      spanId: 's',
      service: 'a',
      durationMs: 5,
      failed: true,
    });
  });
  it('summarises the series', () => {
    const s = summarise(
      [
        { time: 0, calls: 30, failures: 3, totalMs: 300 },
        { time: 1, calls: 30, failures: 0, totalMs: 300 },
      ],
      600
    );
    expect(s).toMatchObject({ calls: 60, failures: 3, totalMs: 600, avgMs: 10, throughput: 6, failureRate: 0.05 });
  });
});

describe('statement helpers', () => {
  it('knows command systems and numeric hashes', () => {
    expect(isCommandSystem('redis')).toBe(true);
    expect(isCommandSystem('postgresql')).toBe(false);
    expect(isQueryHash('16105492546268336883')).toBe(true);
    expect(isQueryHash('12a')).toBe(false);
  });
  it('keeps the command and drops the arguments', () => {
    expect(commandNorm('stmt')).toContain("' ?'");
  });
  it('treats an empty argument as an argument (HGET and HGET ? are one group)', () => {
    expect(commandNorm('stmt')).toContain("position(trimLeft(stmt), ' ')");
  });
});

describe('list state', () => {
  it('truncates in the middle so the tail of a statement stays visible', () => {
    const insert = `INSERT INTO t (a, b) VALUES ${'(?, ?), '.repeat(30)}(?, ?) RETURNING id`;
    const short = truncateMiddle(insert, 40);
    expect(short).toHaveLength(40);
    expect(short.startsWith('INSERT INTO t')).toBe(true);
    expect(short.endsWith('RETURNING id')).toBe(true);
    expect(truncateMiddle('SELECT  1\n FROM t', 40)).toBe('SELECT 1 FROM t');
  });
  const row = (system: string, namespace: string, calls: number, totalMs: number) =>
    ({ system, namespace, hash: `${system}${calls}`, calls, totalMs }) as never;
  const rows = [row('redis', '', 900, 10), row('postgresql', 'db', 5, 500), row('postgresql', 'other', 50, 50)];
  it('sorts by total time or by calls and filters by system and namespace', () => {
    expect(filterAndSort([...rows], { sort: 'time' }).map((r) => r.calls)).toEqual([5, 50, 900]);
    expect(filterAndSort([...rows], { sort: 'calls' }).map((r) => r.calls)).toEqual([900, 50, 5]);
    expect(
      filterAndSort([...rows], { sort: 'time', system: 'postgresql', namespace: 'db' }).map((r) => r.calls)
    ).toEqual([5]);
    expect(parseSort('calls')).toBe('calls');
    expect(parseSort('x')).toBe('time');
  });
  it('lists the distinct systems and namespaces', () => {
    expect(distinct(rows, (r) => r.system)).toEqual(['postgresql', 'redis']);
    expect(distinct(rows, (r) => r.namespace)).toEqual(['db', 'other']);
  });
  it('clamps the page', () => {
    const items = Array.from({ length: 60 }, (_, i) => i);
    expect(pageOf(items, 1)).toMatchObject({ page: 1, pages: 3 });
    expect(pageOf(items, 9).rows[0]).toBe(50);
    expect(pageOf([], NaN)).toMatchObject({ page: 0, pages: 1, rows: [] });
  });
});

describe('links', () => {
  it('uses the span view URL contract (dbq + dbsys) and drops page-scoped keys', () => {
    const t = dbQueryLink('from=now-1h&page=2&dbsort=calls&q=x', 'postgresql', '123');
    const p = new URLSearchParams(t.search);
    expect(t.pathname).toContain('apm/databases/query');
    expect([p.get('dbq'), p.get('dbsys'), p.get('q'), p.get('page'), p.get('dbsort')]).toEqual([
      '123',
      'postgresql',
      'x',
      null,
      null,
    ]);
    expect(databasesLink('dbq=1&from=now-1h').search).toBe('from=now-1h');
  });
  it('opens a trace on the span', () => {
    const t = dbTraceLink('from=now-1h', 'abc', 'def');
    expect(t.pathname).toContain('apm/traces/abc');
    expect(new URLSearchParams(t.search).get('span')).toBe('def');
  });
  it('builds approximate KQL: system, namespace, span name and a statement prefix up to the first literal', () => {
    const kql = dbQueryKql('postgresql', 'SELECT a FROM t WHERE id = 42', {
      namespaces: ['shop'],
      spanNames: ['sql.conn.query'],
    });
    expect(kql).toContain('SpanAttributes.db.system:"postgresql"');
    expect(kql).toContain('(SpanAttributes.db.namespace:"shop" or SpanAttributes.db.name:"shop")');
    expect(kql).toContain('SpanName:"sql.conn.query"');
    expect(kql).toContain(
      'SpanAttributes.db.query.text:SELECT\\u0020a\\u0020FROM\\u0020t\\u0020WHERE\\u0020id\\u0020=\\u0020*'
    );
    expect(kql).not.toContain('42');
  });
  it('matches a command with arguments by its prefix and a bare command exactly', () => {
    const hget = dbQueryKql('redis', 'HGET ?');
    expect(hget).toContain('SpanAttributes.db.statement:HGET\\u0020*');
    expect(hget).not.toContain('SpanName:');
    expect(dbQueryKql('redis', 'PING')).toContain('SpanAttributes.db.statement:PING)');
  });
  it('leaves out a namespace list that is too long', () => {
    const many = Array.from({ length: 20 }, (_, i) => `n${i}`);
    expect(dbQueryKql('postgresql', 'SELECT 1', { namespaces: many })).not.toContain('db.namespace');
  });
});

describe('queries list probe mode (DC-DB-01)', () => {
  it('keeps the exact SQL byte for byte up to 3 h (sha256 prefix of the SQL before the probe existed)', () => {
    const sql = dbQueriesQuery({ ...base, rangeSeconds: 3 * 3600 }).sql;
    expect(createHash('sha256').update(sql).digest('hex').slice(0, 16)).toBe('20ee5641c722c573');
    expect(dbQueriesQuery({ ...base, rangeSeconds: 600 }).sql).toBe(sql);
  });

  it('above 3 h learns statements from windows and counts the range without reading attributes', () => {
    const sql = dbQueriesQuery({ ...base, rangeSeconds: 24 * 3600 }).sql;
    const [routes, volume] = sql.split('), volume AS (');
    expect(routes).toContain('normalizeQuery');
    expect(routes).toContain('INTERVAL 17244 SECOND');
    expect(volume).not.toContain('SpanAttributes');
    expect(volume).toContain('GROUP BY svc, spanName');
    expect(sql).toContain("WHERE r.dbsys != ''");
  });
});

describe('query detail probe mode (DC-DB-02..06)', () => {
  const long = { ...base, rangeSeconds: 24 * 3600 };
  const exactSeries = dbQuerySeriesQuery({ ...base, match, bucketSeconds: 600 }).sql;

  it('keeps the exact SQL byte for byte up to 3 h or without a range', () => {
    expect(dbQuerySeriesQuery({ ...base, rangeSeconds: 3 * 3600, match, bucketSeconds: 600 }).sql).toBe(exactSeries);
    expect(dbQueryServicesQuery({ ...base, rangeSeconds: 600, match }).sql).toBe(dbQueryServicesQuery({ ...base, match }).sql);
    expect(dbQueryStatementsQuery({ ...base, rangeSeconds: 600, system: 'postgresql', hash: match.hash }).sql).toBe(
      dbQueryStatementsQuery({ ...base, system: 'postgresql', hash: match.hash }).sql
    );
  });

  it('series and services scale the range volume by the statement share seen in the windows', () => {
    const series = dbQuerySeriesQuery({ ...long, match, bucketSeconds: 600 }).sql;
    const [share, volume] = series.split('), volume AS (');
    expect(share).toContain("stmt IN ('SELECT");
    expect(share).toContain('INTERVAL 17244 SECOND');
    expect(volume).not.toContain('SpanAttributes');
    expect(series).toContain('GROUP BY bucket');
    expect(dbQueryServicesQuery({ ...long, match }).sql).toContain('GROUP BY svc');
  });

  it('statements, transactions and samples read the probe windows only', () => {
    for (const q of [
      dbQueryStatementsQuery({ ...long, system: 'postgresql', hash: match.hash }),
      dbQueryTransactionsQuery({ ...long, match }),
      dbQuerySamplesQuery({ ...long, match }),
    ]) {
      expect(q.sql).toContain('INTERVAL 17244 SECOND');
    }
  });
});
