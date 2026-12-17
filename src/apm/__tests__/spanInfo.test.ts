import { spanDetailQuery } from '../contracts/trace';
import { databasesLink } from '../components/waterfall/SpanOverview';
import { matchesAttribute, semconvBlocks } from '../components/waterfall/spanInfo';

const kv = (key: string, value: string) => ({ key, value });

describe('semconvBlocks', () => {
  it('builds a Database block from both attribute spellings', () => {
    const blocks = semconvBlocks([kv('db.system', 'redis'), kv('db.namespace', '0'), kv('db.statement', 'GET x')]);
    expect(blocks.map((b) => b.id)).toEqual(['db']);
    expect(blocks[0].rows).toEqual([
      { label: 'System', value: 'redis' },
      { label: 'Namespace', value: '0' },
    ]);
  });

  it('builds http and rpc blocks, none for plain spans', () => {
    const blocks = semconvBlocks([
      kv('http.method', 'GET'),
      kv('http.status_code', '200'),
      kv('rpc.system', 'grpc'),
      kv('rpc.method', 'Get'),
    ]);
    expect(blocks.map((b) => b.id)).toEqual(['http', 'rpc']);
    expect(semconvBlocks([kv('foo', 'bar')])).toEqual([]);
  });
});

describe('matchesAttribute', () => {
  it('matches key or value, case-insensitively', () => {
    expect(matchesAttribute(kv('db.system', 'Redis'), 'REDIS')).toBe(true);
    expect(matchesAttribute(kv('db.system', 'Redis'), 'http')).toBe(false);
    expect(matchesAttribute(kv('a', 'b'), '  ')).toBe(true);
  });
});

describe('databasesLink', () => {
  it('follows the dbq/dbsys contract and drops the trace selection', () => {
    const link = databasesLink(
      { spanAttributes: [kv('db.system.name', 'postgresql')], dbQueryHash: '123' },
      'from=now-1h&span=abc&trace=t'
    );
    expect(link.pathname).toContain('apm/databases/query');
    const p = new URLSearchParams(link.search);
    expect(p.get('dbq')).toBe('123');
    expect(p.get('dbsys')).toBe('postgresql');
    expect(p.get('from')).toBe('now-1h');
    expect(p.has('span')).toBe(false);
  });
});

describe('spanDetailQuery', () => {
  it('reads events and the databases query id', () => {
    const sql = spanDetailQuery({ database: 'otel', tracesTable: 'otel_traces', traceId: 'abc', spanId: 'def' })!.sql;
    expect(sql).toContain('Events.Name AS evNames');
    expect(sql).toContain('normalizeQuery(stmt)');
    expect(sql).toContain('dbQueryHash');
  });
});
