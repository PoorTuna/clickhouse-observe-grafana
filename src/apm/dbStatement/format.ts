/**
 * A small SQL / command tokenizer, pretty-printer and normaliser for the span view and the Databases
 * pages (no npm dependency). Non-SQL statements (redis, mongo ...) are tokenized too: the command
 * word is a keyword, nothing is re-flowed.
 */

export type TokenType = 'keyword' | 'string' | 'number' | 'comment' | 'param' | 'ident' | 'punct' | 'space' | 'word';

export interface Token {
  type: TokenType;
  text: string;
}

/** Clauses that start a new line at the statement's own nesting level (longest first). */
const CLAUSES = [
  'LEFT OUTER JOIN',
  'RIGHT OUTER JOIN',
  'INSERT INTO',
  'DELETE FROM',
  'ON CONFLICT',
  'GROUP BY',
  'ORDER BY',
  'UNION ALL',
  'LEFT JOIN',
  'RIGHT JOIN',
  'INNER JOIN',
  'CROSS JOIN',
  'FULL JOIN',
  'SELECT',
  'FROM',
  'WHERE',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'UNION',
  'VALUES',
  'UPDATE',
  'SET',
  'RETURNING',
  'WITH',
  'JOIN',
];
/** Clauses whose comma separated items go one per line. */
const LIST_CLAUSES = new Set(['SELECT', 'GROUP BY', 'ORDER BY', 'SET']);
const INDENTED = new Set(['AND', 'OR']);
const PLACEHOLDER = '?';

const KEYWORDS = new Set(
  (
    'SELECT FROM WHERE GROUP BY ORDER HAVING LIMIT OFFSET UNION ALL INSERT INTO VALUES UPDATE SET DELETE RETURNING WITH ' +
    'AS ON AND OR NOT IN IS NULL LIKE ILIKE BETWEEN EXISTS CASE WHEN THEN ELSE END DISTINCT JOIN LEFT RIGHT INNER OUTER ' +
    'CROSS FULL USING ASC DESC CREATE TABLE ALTER DROP INDEX BEGIN COMMIT ROLLBACK CONFLICT DO NOTHING COUNT SUM AVG MIN MAX ' +
    'TRUE FALSE ANY SOME OVER PARTITION FOR SHARE SKIP LOCKED FETCH FIRST ROWS ONLY'
  ).split(' ')
);

const CLAUSE_WORDS = CLAUSES.map((c) => c.split(' '));

const SQL_START =
  /^\s*(\/\*[\s\S]*?\*\/\s*)?(select|insert|update|delete|with|create|alter|drop|begin|commit|rollback|merge|explain|call|set|show|truncate|replace)\b/i;

/** A canonical uuid, one literal (it would otherwise split into number and word tokens). */
const UUID_SRC = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

// Groups, in order: space, comment, string, quoted ident, uuid, parameter ($1 ? @name :name %s), number, word, other.
// `:name` must start with a letter and not be a uuid, and not follow another `:` (a `::` cast).
const TOKEN_RE = new RegExp(
  [
    String.raw`(\s+)`,
    String.raw`(--[^\n]*|\/\*[\s\S]*?\*\/)`,
    String.raw`('(?:[^']|'')*'?)`,
    String.raw`("(?:[^"]|"")*"|\`[^\`]*\`)`,
    `(${UUID_SRC})`,
    String.raw`(\$\d+|\?|@\w+|(?<!:):(?!${UUID_SRC})[A-Za-z_]\w*|%s)`,
    String.raw`(\d+(?:\.\d+)?(?:e[+-]?\d+)?\b)`,
    String.raw`([A-Za-z_][\w$.]*)`,
    String.raw`([\s\S])`,
  ].join('|'),
  'iy'
);

/** `command`: the span's system is a command protocol (redis ...), so the text is never SQL ("SET k v" is a redis command). */
export function isSql(statement: string, command = false): boolean {
  return !command && SQL_START.test(statement);
}

export function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  const re = new RegExp(TOKEN_RE.source, 'iy');
  let m: RegExpExecArray | null;
  while (re.lastIndex < input.length && (m = re.exec(input))) {
    const [text, space, comment, str, ident, uuid, param, num, word] = m;
    if (space) {
      tokens.push({ type: 'space', text });
    } else if (comment) {
      tokens.push({ type: 'comment', text });
    } else if (str || uuid) {
      tokens.push({ type: 'string', text });
    } else if (ident) {
      tokens.push({ type: 'ident', text });
    } else if (param) {
      tokens.push({ type: 'param', text });
    } else if (num) {
      tokens.push({ type: 'number', text });
    } else if (word) {
      tokens.push({ type: KEYWORDS.has(word.toUpperCase()) ? 'keyword' : 'word', text });
    } else {
      tokens.push({ type: 'punct', text });
    }
  }
  return tokens;
}

/** Tokens to colour: SQL keeps its keywords, a command (redis ...) only its first word. */
export function highlight(statement: string, command = false): Token[] {
  const tokens = tokenize(statement);
  if (isSql(statement, command)) {
    return tokens;
  }
  const first = tokens.findIndex((t) => t.type === 'word' || t.type === 'keyword');
  return tokens.map((t, i): Token => {
    if (i === first) {
      return { ...t, type: 'keyword' };
    }
    return t.type === 'keyword' ? { ...t, type: 'word' } : t;
  });
}

/** Pretty print: clauses on their own line, AND/OR indented, list items per line, subqueries indented. */
export function formatSql(statement: string, command = false): string {
  if (!isSql(statement, command)) {
    return statement.trim();
  }
  const tokens = tokenize(statement).filter((t) => t.type !== 'space');
  const out: string[] = [];
  const parens: number[] = [];
  let level = 0;
  let line = '';
  let clause = '';
  const flush = () => {
    if (line.trim()) {
      out.push(line.replace(/\s+$/, ''));
    }
    line = '';
  };
  const newLine = (lvl: number) => {
    flush();
    line = '  '.repeat(Math.max(0, lvl));
  };
  const append = (text: string) => {
    const glue = line.trim() !== '' && !/[(.]$/.test(line) && !/^[).,;]/.test(text);
    line += (glue ? ' ' : '') + text;
  };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const upper = t.text.toUpperCase();
    const match = t.type === 'keyword' ? matchClause(tokens, i) : null;
    if (match) {
      newLine(level);
      clause = match.name;
      line += match.words.join(' ');
      i += match.length - 1;
      if (LIST_CLAUSES.has(clause)) {
        newLine(level + 1);
      }
    } else if (t.type === 'keyword' && INDENTED.has(upper) && parens.length === 0 && clause !== 'VALUES') {
      newLine(level + 1);
      line += t.text;
    } else if (t.text === '(') {
      append('(');
      if (tokens[i + 1]?.text.toUpperCase() === 'SELECT') {
        parens.push(level);
        level += 1;
        newLine(level);
      } else {
        parens.push(-1);
      }
    } else if (t.text === ')') {
      const prev = parens.pop();
      if (prev !== undefined && prev >= 0) {
        level = prev;
        newLine(level);
      }
      line += ')';
    } else if (t.text === ',') {
      line += ',';
      if (parens.length === 0 && LIST_CLAUSES.has(clause)) {
        newLine(level + 1);
      }
    } else {
      append(t.text);
    }
  }
  flush();
  return out.join('\n');
}

function matchClause(tokens: Token[], at: number): { name: string; words: string[]; length: number } | null {
  for (let c = 0; c < CLAUSES.length; c++) {
    const words = CLAUSE_WORDS[c];
    if (words.every((w, k) => tokens[at + k]?.text.toUpperCase() === w)) {
      return { name: CLAUSES[c], words: words.map((_, k) => tokens[at + k].text), length: words.length };
    }
  }
  return null;
}

/**
 * Display normal form of a statement ("normalised" toggle): literals become `?`, IN lists and VALUES
 * rows collapse, commands (redis ...) keep the command word and replace the arguments.
 */
export function normalizeStatement(statement: string, command = false): string {
  if (!isSql(statement, command)) {
    const words = statement.trim().split(/\s+/);
    return words.length > 1 ? `${words[0].toUpperCase()} ${PLACEHOLDER}` : (words[0] ?? '');
  }
  return tokenize(statement)
    .filter((t) => t.type !== 'comment')
    .map((t) =>
      t.type === 'space' ? ' ' : t.type === 'string' || t.type === 'number' || t.type === 'param' ? PLACEHOLDER : t.text
    )
    .join('')
    .replace(/\(\s*\?(\s*,\s*\?)+\s*\)/g, '(?)')
    .replace(/\s+/g, ' ')
    .trim();
}
