import { formatSql, highlight, isSql, normalizeStatement } from '../dbStatement/format';

describe('db statement format', () => {
  it('detects sql vs commands', () => {
    expect(isSql('SELECT 1')).toBe(true);
    expect(isSql('EXPIRE abc 10')).toBe(false);
  });

  it('pretty prints clauses and conditions', () => {
    const out = formatSql('SELECT a, b FROM t WHERE x = 1 AND y IN (1, 2) ORDER BY a LIMIT 5');
    expect(out).toBe('SELECT\n  a,\n  b\nFROM t\nWHERE x = 1\n  AND y IN (1, 2)\nORDER BY\n  a\nLIMIT 5');
  });

  it('indents subqueries', () => {
    expect(formatSql('SELECT * FROM (SELECT 1) s')).toContain('(\n  SELECT\n    1\n)');
  });

  it('normalises literals and lists', () => {
    expect(normalizeStatement("SELECT * FROM t WHERE id = 42 AND n IN (1,2,3) AND s = 'a''b'")).toBe(
      'SELECT * FROM t WHERE id = ? AND n IN (?) AND s = ?'
    );
    expect(normalizeStatement('EXPIRE 5f1c-uuid 60')).toBe('EXPIRE ?');
    expect(normalizeStatement('SELECT $1')).toBe('SELECT ?');
  });

  it('highlights only the command word of non-sql', () => {
    const types = highlight('GET key')
      .filter((t) => t.type !== 'space')
      .map((t) => t.type);
    expect(types).toEqual(['keyword', 'word']);
  });
  it('treats @name, :name and $1 as parameters', () => {
    const q = 'SELECT * FROM t WHERE a = @p0 AND b = :name AND c = $1';
    expect(highlight(q).filter((t) => t.type === 'param').map((t) => t.text)).toEqual(['@p0', ':name', '$1']);
    expect(formatSql(q)).toContain('a = @p0');
    expect(formatSql(q)).not.toContain('@ p0');
    expect(normalizeStatement(q)).toBe('SELECT * FROM t WHERE a = ? AND b = ? AND c = ?');
  });

  it('keeps a :: cast out of the parameters', () => {
    expect(highlight('SELECT a::int').some((t) => t.type === 'param')).toBe(false);
  });

  it('tokenises a uuid as one literal', () => {
    const id = '7b9bce8a-1c2d-4e3f-8a9b-0c1d2e3f4a5b';
    const tokens = highlight(`EXPIRE cart:${id} 60`).filter((t) => t.type !== 'space');
    expect(tokens.map((t) => t.text)).toEqual(['EXPIRE', 'cart', ':', id, '60']);
    expect(tokens[3].type).toBe('string');
  });

  it('a command system is never read as SQL', () => {
    expect(isSql('SET cart:1 abc', true)).toBe(false);
    expect(normalizeStatement('SET cart:1 abc', true)).toBe('SET ?');
    expect(formatSql('SET cart:1 abc', true)).toBe('SET cart:1 abc');
  });
});
