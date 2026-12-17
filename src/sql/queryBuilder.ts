/**
 * ClickHouse SQL generation for logs and volume queries.
 * Adapted from grafana/clickhouse-datasource src/data/sqlGenerator.ts (Apache-2.0).
 *
 * Uses $__fromTime / $__toTime macros — the CH datasource backend expands these
 * from the query request's time range automatically.
 */

import { isCondGroup, isDateBound, isNumericBound } from './filters';
import { isIntegerLiteral } from './fieldModel';
import { BreakdownSel, FilterCondGroup, FilterPill, FilterOp, LogsQueryState, SelectedColumn, SourceConfig } from '../types';
import { resolveField, FieldIndex } from './fields';
import { parseKql, kqlToSql } from './kql';
import {
  anyElementPredicate,
  equalsLhs,
  existsPredicate,
  integerCompareSpec,
  integerEqualsPredicate,
  likeLhs,
  listPredicate,
  missingPredicate,
  numericLhs,
} from './fieldPredicates';
import { configSettingsFragments, queryTimeoutFragments, withSettings } from './settings';
import { readRowId, rowIdSelects } from './rowId';
import { isConvertedTimestamp, timeExpr } from './timeExpr';

/**
 * Row-object keys for buildLogsQuery's core (fixed-role) columns. `__`-prefixed so they can't
 * collide with an arbitrary table's own real column of the same plain name — see buildLogsQuery.
 * Consumers (LogsTable, LogDetailDrawer, defaultColumns()) import this instead of hardcoding the
 * literal strings so the two sides can't drift.
 */
export const CORE_ALIAS = {
  timestamp: '__timestamp',
  body: '__body',
  severity: '__severity',
  traceId: '__traceId',
  serviceName: '__serviceName',
} as const;

/**
 * Content key for matching a narrow ('grid' projection) row to its later-hydrated ('full'
 * projection) counterpart — used by LogsExplorer to attach full-row data (Map attribute columns,
 * "All fields", JSON) to the detail drawer without depending on row offset/order, which
 * ClickHouse doesn't guarantee to be stable across two separate queries when sort keys tie.
 *
 * Grid rows always carry the `__`-aliased core values (buildLogsQuery's grid projection still
 * emits them). Full/detail rows no longer do — they're a bare `SELECT *`, so the same value is
 * only reachable under its real mapped column name (see H2 in the audit plan: aliasing an already-
 * selected column a second time just to have a fixed key name was pure duplicate cost). `config`
 * (optional — omit it for tests/callers that only ever compare same-shaped rows) lets this read
 * either shape and land on the same key either way: `row[CORE_ALIAS.timestamp] ?? row[config
 * .columns.timestamp]` finds the value whichever query produced the row.
 */
export function logRowKey(row: Record<string, unknown>, config?: SourceConfig): string {
  const c = config?.columns;
  const read = (alias: string, raw: string | undefined) =>
    row[alias] ?? (raw !== undefined ? row[raw] : undefined) ?? null;
  return JSON.stringify([
    read(CORE_ALIAS.timestamp, c?.timestamp),
    read(CORE_ALIAS.body, c?.body),
    read(CORE_ALIAS.severity, c?.severity),
    read(CORE_ALIAS.serviceName, c?.serviceName),
  ]);
}

const BARE_IDENT = '[A-Za-z_][A-Za-z0-9_]*';
/** A double-quoted SQL identifier exactly as ClickHouse's lexer reads one: inside the quotes a
 *  backslash escapes the next character and `""` is an escaped quote. Mirroring the lexer (not just
 *  "doubled quotes") matters: `"x\""` is ONE identifier to ClickHouse, so a regex that ignored the
 *  backslash would end it early and let the rest pass as trusted SQL. */
const QUOTED_IDENT = '"(?:[^"\\\\]|""|\\\\[\\s\\S])*"';
const IDENT = `(?:${BARE_IDENT}|${QUOTED_IDENT})`;
const QUOTED_IDENT_RE = new RegExp(`^${QUOTED_IDENT}$`);

/** Whether `expr` is exactly one double-quoted identifier (as ClickHouse's lexer reads it). */
export function isQuotedIdentifier(expr: string): boolean {
  return QUOTED_IDENT_RE.test(expr);
}
/** A single-quoted SQL string literal using this file's own quoteString() escaping convention
 *  (backslash escaped first, then embedded single quotes) — matches what quoteString() actually
 *  produces, so this only recognizes a literal that really is safely escaped, not just "has quotes
 *  around it somewhere". */
const SAFE_STRING_LITERAL = `'(?:[^'\\\\]|\\\\.)*'`;

const MAP_ACCESSOR_RE = new RegExp(`^${IDENT}\\[${SAFE_STRING_LITERAL}\\]$`);
/** Optional typed-subcolumn suffix of a dynamic JSON path (`.:Int64`, `` .:`Array(Nullable(String))` ``,
 *  see sql/jsonPaths.ts): a bare type name, or a backticked one of letters, digits and parentheses only. */
const TYPED_SUBCOLUMN = '(?:\\.:(?:[A-Za-z][A-Za-z0-9]*|`[A-Za-z0-9()]+`))?';
const DOTTED_PATH_RE = new RegExp(`^${IDENT}(\\.${IDENT})+${TYPED_SUBCOLUMN}$`);

/**
 * Recognizes a `name` that is a well-formed Map accessor (`Col['key']`, with a properly escaped
 * key) — nothing else. Deliberately narrower than `looksLikeTrustedExpr()` below: this is what
 * `resolveField()` (fields.ts) uses for its own "already an expression, pass through" branch, and
 * that branch must NOT also recognize a bare dotted chain like `user.id` — without field discovery
 * confirming such a name is a real JSON/Tuple path, treating it as one is exactly the "blind
 * guessing" this codebase's field resolution deliberately avoids (see resolveField's own doc
 * comment). A discovered JSON/Tuple path still reaches SQL emission correctly: it's returned
 * *before* this branch, via the `index.bySqlExpr`/`index.byName` lookups at the top of
 * `resolveField()`, so the narrower check here never needs to cover that case.
 */
export function looksLikeMapAccessor(name: string): boolean {
  return MAP_ACCESSOR_RE.test(name);
}

const MAP_PARTS_RE = new RegExp(`^(${IDENT})\\[(${SAFE_STRING_LITERAL})\\]$`);
/**
 * `mapContains(col, 'key')` of a Map accessor, or null for any other expression. ClickHouse reads a
 * key the record does not have as '' / 0, so "has a value" must be asked for.
 */
export function mapHasKey(expr: string): string | null {
  const m = MAP_PARTS_RE.exec(expr);
  return m ? `mapContains(${m[1]}, ${m[2]})` : null;
}

const SAFE_ALIAS_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const BARE_IDENT_RE = new RegExp(`^${BARE_IDENT}$`);

/**
 * A SELECT alias / ORDER BY name that is safe to emit unquoted: a plain identifier. Column keys are
 * generated this way (makeColumnKey, CORE_ALIAS), so anything else came from a URL or storage.
 */
export function isSafeAlias(name: unknown): name is string {
  return typeof name === 'string' && SAFE_ALIAS_RE.test(name);
}

/**
 * A column expression that is safe to emit as-is: a bare identifier, a well-formed Map accessor
 * (`Col['key']`) or a dotted identifier path (`Payload.user.id`, quoted segments allowed) — the
 * shapes field discovery produces. None of these grammars can express anything but a column
 * reference, so a hostile string from a URL or saved search can't pass.
 */
export function isSafeColumnExpr(expr: unknown): expr is string {
  return typeof expr === 'string' && (BARE_IDENT_RE.test(expr) || looksLikeTrustedExpr(expr));
}

/** `expr AS key` for the user-added (non-core) columns that pass both checks; others are skipped. */
/** Id of the virtual "Document" grid column (every field of the row, like Kibana's Document /
 *  _source column). It has no SQL expression of its own: selecting it makes the grid projection
 *  also carry `*`, so the row has every field to render. */
export const DOCUMENT_COLUMN_ID = '__document';

function extraColumnSelects(columns: SelectedColumn[]): string[] {
  return columns
    .filter((col) => !col.isCore && isSafeAlias(col.key) && isSafeColumnExpr(col.sqlExpr))
    .map((col) => `${col.sqlExpr} AS ${col.key}`);
}

/**
 * Recognizes a `name` that is already a well-formed, self-contained SQL expression this codebase
 * itself constructed — a Map accessor (see `looksLikeMapAccessor`) or a dotted identifier chain
 * (`Payload.user.id` / `Payload."user-id"`, every segment either a bare identifier or a properly
 * quoted one, matching what `quoteDottedPath()` produces). Anything else — including a string that
 * merely *contains* `(`/`[`/`.` — is untrusted and must be quoted, never passed through.
 *
 * Used by `quoteIdentifier()`, which sees both trusted `resolved.sqlExpr` values (including
 * genuine discovered JSON/Tuple dotted paths — this is where those need to be recognized) *and*
 * raw untrusted fallback text when field resolution failed. The dotted-path branch is safe to
 * apply even to untrusted text: its character class is limited to identifier characters, dots, and
 * balanced quoting, which cannot express `OR 1=1`-style injection — unlike the old loose
 * `includes('(')` check this replaces (see C1 in the audit plan), which trusted *any* string
 * containing a paren, unquoted, straight into the WHERE clause.
 */
export function looksLikeTrustedExpr(name: string): boolean {
  return MAP_ACCESSOR_RE.test(name) || DOTTED_PATH_RE.test(name);
}

/**
 * Double-quotes one identifier part. ClickHouse treats `\` as an escape inside quoted identifiers,
 * so backslashes are escaped first, then quotes doubled: a name ending in `\"` can't close the
 * identifier early and smuggle SQL after it.
 */
export function quoteIdentPart(name: string): string {
  return `"${name.replace(/\\/g, '\\\\').replace(/"/g, '""')}"`;
}

export function quoteIdentifier(name: string): string {
  if (looksLikeTrustedExpr(name)) {
    return name;
  }
  return quoteIdentPart(name);
}

export function quoteString(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/**
 * Builds a safe dotted-path SQL expression (`root.seg1.seg2…`) from field-discovery *data* — a
 * JSON path or Tuple element name reported back by ClickHouse, not something this codebase
 * controls the shape of. A discovered segment that isn't already a bare-safe identifier (e.g.
 * `user-id`, `k8s.io/name`, a segment starting with a digit) is double-quoted, same escaping
 * quoteIdentifier() already uses for its own safe branch — so callers get one consistent
 * identifier-quoting convention instead of two. `root` gets the same treatment: it's normally a
 * real column name from system.columns, lower risk than a data-driven path segment, but not zero
 * risk, so it isn't exempted.
 *
 * Deliberately does not attempt to disambiguate a `.` that is legitimately *part of* one segment's
 * name from the `.` ClickHouse itself uses as the path separator in the dotted notation it reports
 * — that's an inherent ambiguity of dot-notation paths, not something a quoting fix can resolve.
 */
export function quoteDottedPath(root: string, path: string): string {
  const quoteSegment = (seg: string) =>
    /^[A-Za-z_][A-Za-z0-9_]*$/.test(seg) ? seg : quoteIdentPart(seg);
  return [root, ...path.split('.')].map(quoteSegment).join('.');
}

/**
 * Escape ILIKE metacharacters in a literal value so user input matches exactly.
 * Must be called BEFORE any wildcard-sentinel substitution — a real ILIKE wildcard is added only
 * after this has already neutralized any %/_ that came from the user's literal text.
 *
 * The resulting string is then passed to quoteString(), which doubles backslashes, so the SQL
 * value `\%` (escaped percent) is reached via:
 *   escapeLike('%') → '\%' (JS: backslash + percent)
 *   quoteString('\%') → SQL '\\%'    ← ClickHouse reads \\ as \, so pattern is \%
 *   ClickHouse ILIKE \% → literal %
 *
 * Shared by the KQL path (kql/toSql.ts) and the legacy free-text fallback below — both build
 * ILIKE patterns from user-typed text and need the same escaping, or %/_ act as wildcards in one
 * path but not the other.
 */
export function escapeLike(value: string): string {
  return value
    .replace(/\\/g, '\\\\')  // escape backslash first (must be first!)
    .replace(/%/g, '\\%')    // literal % → not an ILIKE wildcard
    .replace(/_/g, '\\_');   // literal _ → not an ILIKE single-char wildcard
}

export function tableRef(config: SourceConfig, table: string): string {
  return `${quoteIdentPart(config.database)}.${quoteIdentPart(table)}`;
}

/**
 * Core aliases for mapped columns only, omitted entirely when unmapped. Aliased under a
 * `__`-prefixed name (CORE_ALIAS.*) rather than the field's plain name — an arbitrary table's own
 * real column can legitimately be named `timestamp`/`body`/`severity`/etc (unrelated to what the
 * user mapped to that role); a `__`-prefixed alias can't collide with a pre-existing column the
 * way a bare name can, closing off the whole collision class rather than special-casing individual
 * instances of it. Note: ResourceAttributes/LogAttributes/ScopeAttributes are deliberately NOT
 * aliased here — groupAttributes() (schema.ts) already reads them by their raw mapped column name
 * via SELECT *, so a fixed alias was dead weight.
 *
 * Grid-projection only. A `SELECT *` projection (buildLogsQuery's 'full', buildLogDetailQuery)
 * already returns each mapped column under its own real name — aliasing it again would just select
 * it a second time (see H2 in the audit plan) — so those callers no longer use this. Grid has no
 * `*` to fall back on, so it's the one projection that still needs a fixed, collision-proof name
 * here; logRowKey() bridges the two shapes by also checking the raw name when the alias is absent.
 */
function buildCoreSelectAliases(config: SourceConfig): string[] {
  const c = config.columns;
  return [
    c.timestamp ? `${timeExpr(config)} AS ${CORE_ALIAS.timestamp}` : null,
    c.body ? `${c.body} AS ${CORE_ALIAS.body}` : null,
    c.severity ? `${c.severity} AS ${CORE_ALIAS.severity}` : null,
    c.traceId ? `${c.traceId} AS ${CORE_ALIAS.traceId}` : null,
    c.serviceName ? `${c.serviceName} AS ${CORE_ALIAS.serviceName}` : null,
  ].filter(Boolean) as string[];
}

function filterOpToSql(op: FilterOp): string {
  switch (op) {
    case '=':
      return '=';
    case '!=':
      return '!=';
    case 'contains':
      return 'ILIKE';
    case 'not_contains':
      return 'NOT ILIKE';
    case 'one_of':
      return 'IN';
    case 'not_one_of':
      return 'NOT IN';
    case 'exists':
    case 'not_exists':
    case 'gte':
    case 'lt':
    case 'between':
    case 'not_between':
      return ''; // handled separately below
  }
}

/** Compiles a compound pill: each leaf through buildFilterClause (values / identifiers quoted
 *  there), every item and group parenthesised so precedence never leaks. */
function buildCondGroupClause(g: FilterCondGroup, config: SourceConfig, index?: FieldIndex): string {
  const parts = g.items.map((it) =>
    isCondGroup(it)
      ? buildCondGroupClause(it, config, index)
      : buildFilterClause({ id: '', field: it.field, op: it.op, value: it.value, values: it.values }, config, index)
  );
  if (parts.length === 0) {
    return '1=1';
  }
  return parts.length === 1 ? parts[0] : `(${parts.map((c) => `(${c})`).join(g.join === 'or' ? ' OR ' : ' AND ')})`;
}

function buildFilterClause(filter: FilterPill, config: SourceConfig, index?: FieldIndex): string {
  if (filter.cond) {
    const clause = buildCondGroupClause(filter.cond, config, index);
    return filter.negate ? `NOT (${clause})` : clause;
  }
  const value = filter.value.trim();
  const resolved = resolveField(filter.field, config, index);
  const sqlExprRaw = resolved ? resolved.sqlExpr : filter.field;

  // exists / not_exists — value is irrelevant. quoteIdentifier() here is load-bearing, not
  // cosmetic: unlike every other branch below, this one used to interpolate sqlExprRaw directly
  // with no quoting at all, so a hostile filter.field reached raw SQL regardless of the
  // looksLikeTrustedExpr() fix elsewhere in this file (see C1 in the audit plan).
  // Shapes per field kind (JSON array / whole JSON column / NULL-safe path) shared with KQL `field:*`.
  if (filter.op === 'exists') {
    return existsPredicate(quoteIdentifier(sqlExprRaw), resolved);
  }
  if (filter.op === 'not_exists') {
    return missingPredicate(quoteIdentifier(sqlExprRaw), resolved);
  }

  // one_of / not_one_of — use IN (...) / NOT IN (...)
  if (filter.op === 'one_of' || filter.op === 'not_one_of') {
    const vals = filter.values?.length ? filter.values : value ? [value] : [];
    if (vals.length === 0) {
      // guard: empty value set → always false / always true
      return filter.op === 'one_of' ? '1=0' : '1=1';
    }
    const listed = listPredicate(quoteIdentifier(sqlExprRaw), resolved, vals, quoteString);
    if (listed) {
      return filter.op === 'one_of' ? listed : `NOT ${listed}`;
    }
    const intSpec = integerCompareSpec(quoteIdentifier(sqlExprRaw), resolved);
    const intList = intSpec && integerEqualsPredicate(quoteIdentifier(sqlExprRaw), intSpec, vals);
    if (intList) {
      return filter.op === 'one_of' ? intList : `NOT (${intList})`;
    }
    const col = equalsLhs(quoteIdentifier(sqlExprRaw), resolved);
    const list = vals.map(quoteString).join(', ');
    return filter.op === 'one_of'
      ? `${col} IN (${list})`
      : `${col} NOT IN (${list})`;
  }

  // Range ops — gte / lt / between / not_between.
  //  - Bounds must be a plain number or an ISO-like date (isNumericBound / isDateBound), so
  //    `BETWEEN '1s' AND '5s'` can never reach ClickHouse; a pill with an invalid or missing bound
  //    is skipped (matches nothing: 1=0; not_between: 1=1, like an empty one_of set).
  //  - Every bound still goes through quoteString(), the column through quoteIdentifier().
  //  - A Map value (always read as text) compares numerically: toFloat64OrNull(toString(col)) so
  //    '9' < '10' and Map(String, Float64) values work too; only numeric bounds are valid there.
  //    On that path the negative ops (lt, not_between) are NOT ifNull(positive, 0), so a row whose
  //    key is missing or non-numeric lands on exactly one side of an include / exclude pair.
  if (filter.op === 'gte' || filter.op === 'lt' || filter.op === 'between' || filter.op === 'not_between') {
    // JSON paths compare the same way: a Dynamic / Nullable value, missing on some rows.
    const mapValue = resolved?.kind === 'map' || resolved?.kind === 'json';
    const isPair = filter.op === 'between' || filter.op === 'not_between';
    const bounds = (isPair ? (filter.values ?? []).slice(0, 2) : [value]).map((v) => v.trim());
    // An integer column takes numbers only (a date string fails to parse as one).
    const intSpec = mapValue ? undefined : integerCompareSpec(quoteIdentifier(sqlExprRaw), resolved);
    const validBound = (v: string) => (mapValue || intSpec ? isNumericBound(v) : isNumericBound(v) || isDateBound(v));
    if (bounds.length !== (isPair ? 2 : 1) || !bounds.every(validBound)) {
      return filter.op === 'not_between' ? '1=1' : '1=0';
    }
    const col = quoteIdentifier(sqlExprRaw);
    // A decimal / out-of-range bound compares as Float64: `intCol >= '1.5'` fails to parse in ClickHouse.
    const floatBound = !!intSpec && !bounds.every((b) => isIntegerLiteral(b, intSpec));
    const lhs = mapValue ? numericLhs(col, resolved) : floatBound ? `toFloat64(${col})` : col;
    const lit = (v: string) => (mapValue ? `toFloat64OrNull(${quoteString(v)})` : quoteString(v));
    const positive = isPair
      ? `${lhs} BETWEEN ${lit(bounds[0])} AND ${lit(bounds[1])}`
      : `${lhs} >= ${lit(bounds[0])}`;
    switch (filter.op) {
      case 'gte':
      case 'between':
        return positive;
      case 'lt':
        return mapValue ? `NOT ifNull(${positive}, 0)` : `${lhs} < ${lit(bounds[0])}`;
      default: // not_between
        return mapValue ? `NOT ifNull(${positive}, 0)` : `${lhs} NOT BETWEEN ${lit(bounds[0])} AND ${lit(bounds[1])}`;
    }
  }

  // Standard single-value ops: =, !=, contains, not_contains
  const negate = filter.op === '!=' || filter.op === 'not_contains';

  if (resolved === null) {
    // Unknown field: treat the field name as a direct column, same as the KQL path.
    // Avoids emitting `undefined ILIKE …` when body is unmapped.
    const col = quoteIdentifier(sqlExprRaw);
    const op = filterOpToSql(filter.op);
    if (op === 'ILIKE' || op === 'NOT ILIKE') {
      return `${col} ${op} ${quoteString('%' + value + '%')}`;
    }
    return `${col} ${op} ${quoteString(value)}`;
  }

  const { sqlExpr, kind } = resolved;

  if (kind === 'text') {
    return negate
      ? `${sqlExpr} NOT ILIKE ${quoteString('%' + value + '%')}`
      : `${sqlExpr} ILIKE ${quoteString('%' + value + '%')}`;
  }

  const col = quoteIdentifier(sqlExpr);
  const op = filterOpToSql(filter.op);
  const like = op === 'ILIKE' || op === 'NOT ILIKE';
  if (resolved.jsonContainer) {
    // A whole JSON column has no single value (`Payload = 'x'` fails parsing 'x' as JSON), as in KQL.
    return negate ? 'NOT 0' : '0';
  }
  if (resolved.array && like) {
    // A JSON array path: any element matches (`arr ILIKE 'x'` itself fails in ClickHouse).
    const any = anyElementPredicate(col, quoteString('%' + value + '%'), true);
    return negate ? `NOT ${any}` : any;
  }
  const listed = like ? undefined : listPredicate(col, resolved, [value], quoteString);
  if (listed) {
    return negate ? `NOT ${listed}` : listed;
  }
  if (like) {
    // A JSON path can be numeric / boolean, which ILIKE refuses.
    return `${likeLhs(col, resolved)} ${op} ${quoteString('%' + value + '%')}`;
  }
  const hasKey = value === '' ? mapHasKey(col) : null;
  if (hasKey) {
    // An empty Map value: a record without the key has no value, not an empty one.
    return `${negate ? 'NOT ' : ''}(${hasKey} AND ${equalsLhs(col, resolved)} = '')`;
  }
  const intSpec = integerCompareSpec(col, resolved);
  const intEq = intSpec && integerEqualsPredicate(col, intSpec, [value]);
  if (intEq) {
    return negate ? `NOT (${intEq})` : intEq;
  }
  return `${equalsLhs(col, resolved)} ${op} ${quoteString(value)}`;
}

/**
 * Build the WHERE fragment for a search string, parsing it as KQL first.
 *
 * The live search bar (SearchBar.commit()) rejects an unparseable query before it ever reaches
 * here — same as Kibana, which never sends a query it couldn't parse client-side. This used to
 * fall back to a legacy free-text body search (tokenize + ILIKE) on any parse error, so a query
 * that failed to parse would silently run as something else entirely instead of surfacing the
 * error. Callers that build a WHERE clause from a search string (buildWhereConditions below) must
 * now catch KqlSyntaxError themselves and show it — see SearchBar.commit(), which already gates
 * typed queries this way, and LogsExplorer.tsx's query-building, which now does the same for
 * restored saved searches / URL state / dashboard-panel export.
 */
export function buildSearchClause(search: string, config: SourceConfig, index?: FieldIndex): string {
  const term = search.trim();
  if (!term) {
    return '';
  }
  const ast = parseKql(term);
  return kqlToSql(ast, config, index);
}

/**
 * Appends a redundant, purely-for-pruning WHERE predicate on `config.columns.partitionTimestamp`
 * (the coarse column — see sql/pruneColumn.ts) alongside the fine-grained predicate on the mapped
 * timestamp column, so ClickHouse's MinMax/partition indexes can skip whole granules/parts instead
 * of reading `Condition: true, Parts: N/N` on every query.
 *
 * Safety argument — this must never change which rows match, only how fast ClickHouse finds them:
 * pruneColumn.ts only resolves a coarse column `P` when it is provably `P = f(ts)` for the mapped
 * fine column `ts`, with `f` monotonic non-decreasing AND truncating (`f(t) <= t` for every `t`,
 * e.g. toDate/toStartOfHour/toDateTime never round a value *up*). For any row the fine predicate
 * already keeps (`ts BETWEEN from AND to`):
 *   - upper bound: `f` truncates, so `P = f(ts) <= ts <= to`, i.e. `P <= to` always holds — never
 *     needs widening at all (the `+ 1 SECOND` below is symmetry/margin, not load-bearing).
 *   - lower bound: `f` is monotonic non-decreasing, so `ts >= from` implies `P >= f(from)`, and
 *     `f(from)` sits below `from` by at most one truncation unit. The bound is therefore widened by
 *     that unit (`config.pruneWidenSeconds`: 1 s for toDateTime, an hour for toStartOfHour, two days
 *     for a `Date`, which ClickHouse compares as midnight in the server's zone). The predicate is a
 *     real row filter, so a bound that is too tight would drop rows, not just prune less.
 * This is why pruneColumn.ts requires the whitelist (rather than accepting any DEFAULT/
 * MATERIALIZED expression) and why this predicate is additive, never a replacement.
 */
export function coarsePrunePredicate(config: SourceConfig): string | null {
  return pruneBetween(config, '$__fromTime', '$__toTime');
}

/** `P` within [from, to] (SQL time expressions; null = open side), widened; null without a prune column. */
export function pruneBetween(config: SourceConfig, from: string | null, to: string | null): string | null {
  const p = config.columns.partitionTimestamp;
  if (!p || p === '-') {
    return null;
  }
  const widen = `INTERVAL ${config.pruneWidenSeconds ?? 1} SECOND`;
  return [from && `${p} >= ${from} - ${widen}`, to && `${p} <= ${to} + ${widen}`].filter(Boolean).join(' AND ') || null;
}

/** Build the WHERE conditions shared across logs, volume, and field-stats queries. */
export function buildWhereConditions(config: SourceConfig, state: LogsQueryState, index?: FieldIndex): string[] {
  const conditions: string[] = [];
  // Only add the time filter when a timestamp column is mapped (no-time views skip this).
  if (config.columns.timestamp) {
    const ts = timeExpr(config);
    conditions.push(`${ts} >= $__fromTime AND ${ts} <= $__toTime`);
    const coarse = coarsePrunePredicate(config);
    if (coarse) {
      conditions.push(coarse);
    }
  }
  if (state.search.trim()) {
    conditions.push(buildSearchClause(state.search, config, index));
  }
  conditions.push(...buildFilterConditions(state.filters, config, index));
  return conditions;
}

/**
 * One WHERE condition per enabled filter, except that the enabled pills of an OR group
 * (`group` + `groupOp: 'or'`) become a single `(a OR b)` condition placed where the group's first
 * enabled pill stands. AND groups are the plain top-level AND. Every clause still goes through
 * buildFilterClause (values quoted there).
 */
export function buildFilterConditions(filters: FilterPill[], config: SourceConfig, index?: FieldIndex): string[] {
  const out: string[] = [];
  const orGroups = new Map<string, number>(); // group id -> index into `out`
  const orClauses = new Map<string, string[]>();
  for (const f of filters) {
    if (f.disabled) {
      continue;
    }
    const clause = buildFilterClause(f, config, index);
    if (f.group && f.groupOp === 'or') {
      const list = orClauses.get(f.group);
      if (list) {
        list.push(clause);
      } else {
        orClauses.set(f.group, [clause]);
        orGroups.set(f.group, out.length);
        out.push('');
      }
    } else {
      out.push(clause);
    }
  }
  for (const [group, at] of orGroups) {
    const list = orClauses.get(group)!;
    out[at] = list.length === 1 ? list[0] : `(${list.map((c) => `(${c})`).join(' OR ')})`;
  }
  return out;
}

export interface BuildLogsQueryOpts {
  /**
   * 'full' (default): bare SELECT * — every real column, needed by the log detail drawer
   * (Resource/Log/Scope/Span Attributes, "All fields", JSON tab all read the raw row). No core
   * aliasing here: `*` already includes each mapped column under its own real name, so aliasing
   * Timestamp/Body/etc a second time (the old behavior) just sent them twice — see H2 in the audit
   * plan. 'grid': omit the `*` — only the core aliases + extra columns the results grid actually
   * renders (still aliased, since this is the one projection that has no `*` to fall back on).
   * Callers that don't pass this get the historical SELECT * behavior unchanged.
   */
  projection?: 'grid' | 'full';
  /**
   * Grid projection only: also select the table's row id (`_part` + `_part_offset`, see
   * sql/rowId.ts) when `config.rowId` says the table has one, so the detail drawer can fetch the
   * row by id. Only Discover's own list queries ask for it — exports and panels don't need it.
   */
  rowIds?: boolean;
}

/** Maps a CORE_ALIAS name back to the real column it was standing in for, so a sort column chosen
 *  against the grid projection (which is always aliased) still resolves against a non-grid
 *  projection (bare SELECT *, no aliases) — see buildLogsQuery's sortCol handling below. */
function coreAliasToRawColumn(alias: string, config: SourceConfig): string | undefined {
  const c = config.columns;
  switch (alias) {
    case CORE_ALIAS.timestamp: return timeExpr(config);
    case CORE_ALIAS.body: return c.body;
    case CORE_ALIAS.severity: return c.severity;
    case CORE_ALIAS.serviceName: return c.serviceName;
    case CORE_ALIAS.traceId: return c.traceId;
    default: return undefined;
  }
}

export function buildLogsQuery(
  config: SourceConfig,
  state: LogsQueryState,
  pagination?: { limit: number; offset: number },
  opts?: BuildLogsQueryOpts,
  index?: FieldIndex
): string {
  const c = config.columns;
  const tbl = tableRef(config, config.logsTable);
  const isGrid = opts?.projection === 'grid';

  // Extra SELECT for user-added non-core columns — kept in every projection, including the bare
  // SELECT * one: a user-added column's sqlExpr can be an arbitrary expression (a Map accessor, a
  // JSON path, a function call), not necessarily a real column `*` would already cover.
  // Defence in depth: columns are rebuilt from trusted sources when restored (sanitizeColumns in
  // data/columns.ts), and an unsafe alias or expression is still never emitted here.
  const extraSelect = extraColumnSelects(state.columns ?? []);

  // Grid projection has no `*` to fall back on, so it still needs the core columns aliased
  // in — that's the one thing this projection's own SELECT list has to provide. Grid projection
  // only ever omits `*` when there's at least one aliased/extra column to take its place — an
  // arbitrary table with nothing mapped and no user-added columns would otherwise produce an
  // empty (invalid) SELECT list, so fall back to `*` in that case.
  const coreSelect = isGrid ? buildCoreSelectAliases(config) : [];
  const idSelect = isGrid && opts?.rowIds ? rowIdSelects(config.rowId) : [];
  const gridSelect = [...coreSelect, ...extraSelect, ...idSelect];
  // A converted time field (PLAN #16d) is not a real column, so a bare SELECT * row would only
  // carry the raw epoch / text value. Alias the converted value in every projection so grid and
  // hydrated rows share the same time value (logRowKey, detail panel, compare).
  const convertedTime = !isGrid && isConvertedTimestamp(config) ? [`${timeExpr(config)} AS ${CORE_ALIAS.timestamp}`] : [];
  // The Document column needs every field of the row: grid projection keeps its aliases (sort,
  // level, time) and adds `*` in front.
  const wantsDocument = isGrid && (state.columns ?? []).some((col) => col.id === DOCUMENT_COLUMN_ID);
  const selectParts = wantsDocument
    ? ['*', ...gridSelect]
    : isGrid && gridSelect.length > 0
      ? gridSelect
      : ['*', ...convertedTime, ...extraSelect];
  const conditions = buildWhereConditions(config, state, index);

  // The sort column comes from the URL / saved searches: only a plain identifier (a CORE_ALIAS or
  // a column key) is accepted; anything else falls back to the default sort.
  const defaultSort = c.timestamp ? CORE_ALIAS.timestamp : null;
  let sortCol = isSafeAlias(state.sort?.col) ? state.sort!.col : defaultSort;
  if (sortCol && !isGrid) {
    // A sort column carried over from the grid (either the default above, or a value the user
    // picked by clicking a grid column header — those are always CORE_ALIAS names, since that's
    // what the grid's own SELECT list exposes) has nothing to resolve against in a bare SELECT *
    // query, which emits no such alias. Translate it back to the real column name `*` already
    // provides. Anything else — an extraSelect column's own key, or an already-raw name — passes
    // through unchanged; extraSelect's aliases are still emitted in every projection.
    sortCol = coreAliasToRawColumn(sortCol, config) ?? sortCol;
  }
  const sortDir = state.sort?.dir === 'asc' ? 'ASC' : 'DESC';
  // Kibana breaks ties of any non-time sort by time, newest first: without it, rows sharing a
  // sort value come back in arbitrary (and page-to-page unstable) order.
  const timeTie = c.timestamp ? (isGrid ? CORE_ALIAS.timestamp : timeExpr(config)) : null;
  const tieBreak = sortCol && timeTie && sortCol !== timeTie && sortCol !== CORE_ALIAS.timestamp ? `, ${timeTie} DESC` : '';

  return withSettings(
    [
      `SELECT ${selectParts.join(', ')}`,
      `FROM ${tbl}`,
      conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : null,
      sortCol ? `ORDER BY ${sortCol} ${sortDir}${tieBreak}` : null,
      pagination
        ? `LIMIT ${pagination.limit} OFFSET ${pagination.offset}`
        : `LIMIT ${state.limit}`,
    ],
    // Previously had no execution guardrail at all — every other query builder in this file caps
    // max_execution_time, but the grid/full-row list query (the one query guaranteed to run on
    // every mount and every page load) didn't. See sql/settings.ts's queryTimeoutFragments doc
    // comment for why one shared budget replaced the old per-builder spread.
    [...queryTimeoutFragments(config), ...configSettingsFragments(config)]
  );
}

/**
 * Execution guardrail for buildLogDetailQuery — a narrow point lookup should be near-instant.
 *
 * Previously used `max_rows_to_read` + `read_overflow_mode = 'break'` on the theory that the 1ms
 * WHERE window (see buildLogDetailQuery's doc comment) never has enough rows in scope for a
 * rows-read cap to bite. That's only true if the timestamp column is a prefix of the table's
 * ORDER BY — on a table sorted by e.g. (ServiceName, Timestamp) the 1ms window can't be
 * index-pruned, the scan can hit the rows cap, and 'break' silently returned 0 rows: a real match
 * indistinguishable from "not found," which is exactly the "1 row, then 0 rows on the same click"
 * bug this file exists to fix. `throw` on timeout instead — the caller (hydrateRow in
 * LogsExplorer.tsx) already has a real error path via its catch block, and a loud failure beats a
 * quietly wrong "not found."
 *
 * The number itself comes from queryTimeoutFragments(config) (sql/settings.ts) — a shared budget
 * across every query builder in this codebase, not a bespoke "10 second" figure for this one.
 */
function detailQuerySettings(config: SourceConfig): string[] {
  return queryTimeoutFragments(config);
}

/**
 * Best-effort coercion of a log row's timestamp cell (DateTime-like object, epoch-ms number, or
 * a raw ClickHouse DateTime64 string such as "2026-06-29 06:00:00.123456789") to epoch
 * milliseconds. Mirrors formatTimestamp's (components/LogsTable.tsx) branching, but self-
 * contained here since queryBuilder.ts has no dependency on @grafana/data's time helpers.
 * Deliberately lossy below millisecond precision — buildLogDetailQuery only needs a millisecond-
 * wide WHERE window, not an exact instant (see its doc comment for why exact equality is unsafe).
 */
function coerceEpochMs(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'object' && 'valueOf' in (value as object)) {
    const v = (value as { valueOf(): unknown }).valueOf();
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  }
  const str = String(value).trim();
  const match = str.match(/^(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})(\.\d+)?/);
  if (!match) {
    return null;
  }
  const fracMs = match[2] ? Math.round(Number(`0${match[2].slice(0, 4)}`) * 1000) : 0;
  const baseMs = Date.parse(`${match[1].replace(' ', 'T')}Z`);
  return Number.isFinite(baseMs) ? baseMs + fracMs : null;
}

/**
 * WHERE conditions matching one grid row (1 ms window around its timestamp + equality on the
 * mapped body / severity / service) — shared by buildLogDetailQuery and the surrounding-documents
 * anchor lookup. null when no timestamp is mapped or the row's timestamp can't be parsed.
 */
function detailRowConditions(config: SourceConfig, row: Record<string, unknown>): string[] | null {
  const time = detailTimeConditions(config, row);
  return time ? [...time, ...detailContentConditions(config, row)] : null;
}

/** The 1 ms window around a grid row's timestamp (+ coarse pruning); null when unmapped/unparsable. */
function detailTimeConditions(config: SourceConfig, row: Record<string, unknown>): string[] | null {
  if (!config.columns.timestamp) {
    return null;
  }
  const tsMs = coerceEpochMs(row[CORE_ALIAS.timestamp]);
  if (tsMs === null) {
    return null;
  }
  // timeExpr: a converted (epoch / text) time field compares as DateTime64 (PLAN #16d).
  const ts = timeExpr(config);
  const conditions = [
    `${ts} >= fromUnixTimestamp64Milli(${tsMs})`,
    `${ts} < fromUnixTimestamp64Milli(${tsMs + 1})`,
  ];
  const coarse = pruneBetween(config, `fromUnixTimestamp64Milli(${tsMs})`, `fromUnixTimestamp64Milli(${tsMs + 1})`);
  if (coarse) {
    conditions.push(coarse);
  }
  return conditions;
}

/** Equality on the grid row's mapped body / severity / service values. */
function detailContentConditions(config: SourceConfig, row: Record<string, unknown>): string[] {
  const c = config.columns;
  const conditions: string[] = [];
  if (c.body && row[CORE_ALIAS.body] !== undefined) {
    conditions.push(`${c.body} = ${quoteString(String(row[CORE_ALIAS.body] ?? ''))}`);
  }
  if (c.severity && row[CORE_ALIAS.severity] !== undefined) {
    conditions.push(`${c.severity} = ${quoteString(String(row[CORE_ALIAS.severity] ?? ''))}`);
  }
  if (c.serviceName && row[CORE_ALIAS.serviceName] !== undefined) {
    conditions.push(`${c.serviceName} = ${quoteString(String(row[CORE_ALIAS.serviceName] ?? ''))}`);
  }
  return conditions;
}

/**
 * Fetches just the single row the log detail drawer was opened for, instead of hydratePage's
 * whole-page `SELECT *` (see hydratePage's doc comment in LogsExplorer.tsx for the cost that
 * replaces). WHERE narrows to a one-millisecond window around the clicked row's timestamp rather
 * than an exact-equality match — the client only ever has the timestamp at millisecond precision
 * or as a string it can't losslessly round-trip against a DateTime64(9) column, so an exact match
 * can miss the very row it's looking for. Combined with equality on whichever other core fields
 * are mapped (body/severity/serviceName) — the same fields logRowKey() already uses to treat two
 * rows as identical throughout this codebase — a match found this way is exactly as "correct" as
 * what hydratePage's whole-page fetch would have matched by content key. Returns '' (no query) if
 * no timestamp is mapped or the row's timestamp can't be parsed — caller falls back to hydratePage.
 *
 * Bare `SELECT *` — no core aliasing. `*` already returns each mapped column under its own real
 * name, so the fetched row still produces the same logRowKey() as the grid row it's replacing in
 * `hydratedRows`, as long as logRowKey() is given `config` to read those raw names by (see H2 in
 * the audit plan and logRowKey's own doc comment).
 *
 * Also gets the same coarse index-pruning predicate buildWhereConditions applies (see
 * coarsePrunePredicate's doc comment for the safety argument) — this query's 1ms WHERE window was
 * previously assumed cheap to scan unconditionally, which is only true when the mapped timestamp
 * is a prefix of the table's ORDER BY; on a table sorted by e.g. (ServiceName, Timestamp) it isn't,
 * and this point lookup pays the same unpruned full-column scan every other query on this page
 * did before item 0. Deliberately still no `max_rows_to_read`/`read_overflow_mode = 'break'` here
 * — see this function's own history above for why that silently turned "not found yet" into
 * "not found," which is worse than a loud timeout.
 */
export function buildLogDetailQuery(
  config: SourceConfig,
  row: Record<string, unknown>,
  index?: FieldIndex
): string {
  const conditions = detailRowConditions(config, row);
  // index is accepted (not used) to keep this builder's signature interchangeable with
  // buildLogsQuery at call sites — point-match conditions above are raw core columns, never
  // Map-key/JSON-path field references that would need index resolution.
  void index;
  return conditions ? pointLookup(config, conditions) : '';
}

function pointLookup(config: SourceConfig, conditions: string[]): string {
  return withSettings(
    [
      `SELECT *`,
      `FROM ${tableRef(config, config.logsTable)}`,
      `WHERE ${conditions.join(' AND ')}`,
      `LIMIT 1`,
    ],
    [...detailQuerySettings(config), ...configSettingsFragments(config)]
  );
}

/**
 * The detail drawer's lookups for one grid row, cheapest first; the caller runs them in order and
 * keeps the first that returns a row (see sql/rowId.ts):
 *
 *   1. by part id (`_part` + `_part_offset`, + `_shard_num` on a Distributed table) — one granule;
 *   2. by block id (`_block_number` + `_block_offset` in `_partition_id`) — stable across merges,
 *      only on tables that store them;
 *   3. by the 1 ms timestamp window (buildLogDetailQuery) — the lookup used before row ids.
 *
 * 1 and 2 also carry the row's content conditions, so a lookup after a merge moved the row finds
 * nothing (and the next one runs) instead of another row. Empty when none can be built (no row
 * id, no timestamp mapped): the caller falls back to the whole-page fetch.
 */
export function buildLogDetailQueries(config: SourceConfig, row: Record<string, unknown>): string[] {
  const out: string[] = [];
  const time = detailTimeConditions(config, row);
  const verify = [...(time ?? []), ...detailContentConditions(config, row)];
  const id = readRowId(config.rowId, row);
  if (id) {
    out.push(
      pointLookup(config, [
        ...(id.shard !== undefined ? [`_shard_num = ${id.shard}`] : []),
        `_part = ${quoteString(id.part)}`,
        `_part_offset = ${id.offset}`,
        ...verify,
      ])
    );
    if (id.block) {
      out.push(
        pointLookup(config, [
          `_partition_id = ${quoteString(id.block.partition)}`,
          `_block_number = ${id.block.number}`,
          `_block_offset = ${id.block.offset}`,
          ...verify,
        ])
      );
    }
  }
  if (time) {
    out.push(pointLookup(config, verify));
  }
  return out;
}

/** Most rows one add-column lookup covers; more loaded rows re-run the grid query instead. */
export const COLUMN_LOOKUP_MAX_ROWS = 1000;
/** Most distinct data parts one add-column lookup names. */
const COLUMN_LOOKUP_MAX_PARTS = 100;

/** `part|offset` key of a grid row's id, or null when it has none. */
export function rowIdKey(config: SourceConfig, row: Record<string, unknown>): string | null {
  const id = readRowId(config.rowId, row);
  return id ? `${id.part}|${id.offset}` : null;
}

/**
 * Fetches only the given extra columns for rows the grid already loaded, by row id
 * (`_part` + `_part_offset`): ClickHouse reads just those granules instead of re-running the whole
 * search. Also selects the row id and the time alias so the caller can check every row is the one
 * it asked for (a merge between the two queries moves rows). Null when it cannot be built (no row
 * ids, Distributed table, raw rows without ids, too many rows/parts, nothing to select): the
 * caller re-runs the grid query.
 */
export function buildColumnsByRowIdQuery(
  config: SourceConfig,
  columns: SelectedColumn[],
  rows: Array<Record<string, unknown>>
): string | null {
  const extra = extraColumnSelects(columns);
  if (!config.rowId || config.rowId.shard || extra.length === 0 || extra.length !== columns.length) {
    return null;
  }
  if (rows.length === 0 || rows.length > COLUMN_LOOKUP_MAX_ROWS || !config.columns.timestamp) {
    return null;
  }
  const byPart = new Map<string, string[]>();
  for (const row of rows) {
    const id = readRowId(config.rowId, row);
    if (!id) {
      return null;
    }
    const list = byPart.get(id.part) ?? [];
    list.push(id.offset);
    byPart.set(id.part, list);
  }
  if (byPart.size > COLUMN_LOOKUP_MAX_PARTS) {
    return null;
  }
  const where = [...byPart].map(([part, offsets]) => `(_part = ${quoteString(part)} AND _part_offset IN (${offsets.join(', ')}))`);
  return withSettings(
    [
      `SELECT ${[...rowIdSelects({ shard: false, block: false }), `${timeExpr(config)} AS ${CORE_ALIAS.timestamp}`, ...extra].join(', ')}`,
      `FROM ${tableRef(config, config.logsTable)}`,
      `WHERE ${where.join(' OR ')}`,
      `LIMIT ${rows.length}`,
    ],
    [...queryTimeoutFragments(config), ...configSettingsFragments(config)]
  );
}

export type CHIntervalUnit = 'MILLISECOND' | 'SECOND' | 'MINUTE' | 'HOUR' | 'DAY' | 'WEEK' | 'MONTH' | 'YEAR';

export type VolumeBreakdown =
  /** One bar per bucket, no per-series coloring. */
  | { kind: 'none' }
  /** Stack by severity column — no CTE, same as the original query. */
  | { kind: 'severity'; expr: string }
  /** Top-N breakdown by a chosen field expression + 'Other' catch-all via CTE. */
  | { kind: 'field'; expr: string; limit?: number };

/**
 * Execution guardrail for the volume/histogram query — unlike the grid query (bounded by a
 * `LIMIT` on the ordering key) and field discovery (see introspection.ts's DISCOVERY_SETTINGS),
 * buildVolumeQuery's GROUP BY has no LIMIT and scans the full time range, so on a large dataset
 * it's the single most expensive query this page fires on every mount.
 *
 * Deliberately no `max_rows_to_read` / `read_overflow_mode = 'break'` here, unlike the other
 * guardrails in this file — counting rows is this query's entire job, so a rows-read cap doesn't
 * bound cost, it just truncates the count. Which granules get read before the cap fires follows
 * part/primary-key order across parallel reading threads, not chronological order, so 'break'
 * silently zeroes out whole time buckets rather than shaving a bit off every bucket. Those zeroed
 * buckets are then indistinguishable from genuine no-data gaps once fillEmptyBuckets
 * (VolumeHistogram.tsx) runs, so the chart (and the summed document count above it) reports a
 * confidently wrong answer instead of a visibly incomplete one — worse than the hung request this
 * was meant to avoid. `throw` on timeout instead: a real error the user can act on (narrow the
 * range, pick a coarser interval) beats a histogram that lies.
 *
 * The number itself comes from queryTimeoutFragments(config) — shared with every other builder in
 * this file, replacing what used to be a bespoke 60s figure here alone.
 */
function volumeQuerySettings(config: SourceConfig): string[] {
  return queryTimeoutFragments(config);
}

/**
 * Number of documents matching the search and filters: one cheap `count()`, no bucketing. Used for
 * data views without a time field (no histogram to take the total from). Empty without a table.
 */
export function buildCountQuery(config: SourceConfig, state: LogsQueryState, index?: FieldIndex): string {
  const conditions = buildWhereConditions(config, state, index);
  return withSettings(
    [
      `SELECT count() AS count`,
      `FROM ${tableRef(config, config.logsTable)}`,
      conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : null,
    ],
    [...volumeQuerySettings(config), ...configSettingsFragments(config)]
  );
}

export interface VolumeQueryOpts {
  /**
   * Fixed bucket width, or `{ macro: true }` to defer bucketing to the CH datasource's
   * `$__timeInterval(...)` macro — used when exporting to a dashboard panel so the bucket
   * width adapts to whatever time range the dashboard is showing, not the range at export time.
   */
  interval: { unit: CHIntervalUnit; value: number } | { macro: true };
  breakdown: VolumeBreakdown;
}

export function buildVolumeQuery(
  config: SourceConfig,
  state: LogsQueryState,
  opts: VolumeQueryOpts,
  index?: FieldIndex
): string {
  const c = config.columns;
  // Bucketing by time is the entire point of a volume query — meaningless without a mapped
  // timestamp column. Callers already gate execution on caps.hasTime, but the builder itself
  // shouldn't rely on every caller remembering that (panelExport.ts is a second such caller).
  if (!c.timestamp) {
    return '';
  }
  const tbl = tableRef(config, config.logsTable);
  const { interval, breakdown } = opts;
  const ts = timeExpr(config);
  // The datasource's $__timeInterval macro splits its argument on commas and counts parentheses,
  // so a converted time field (e.g. `toDateTime64(toInt64("ts"), 3)`) gets the explicit form —
  // same rule as Lens's dashboard export (compile.ts).
  const bucketExpr = 'macro' in interval
    ? /[(),]/.test(ts)
      ? `toStartOfInterval(toDateTime(${ts}), INTERVAL $__interval_s second)`
      : `$__timeInterval(${ts})`
    : interval.unit === 'MILLISECOND'
      ? // Sub-second buckets need DateTime64 (a DateTime column has whole seconds only).
        `toStartOfInterval(toDateTime64(${ts}, 3), INTERVAL ${interval.value} MILLISECOND)`
      : `toStartOfInterval(${ts}, INTERVAL ${interval.value} ${interval.unit})`;
  const conditions = buildWhereConditions(config, state, index);
  const condSql = conditions.join(' AND ');

  const whereSql = condSql ? `WHERE ${condSql}` : '';

  if (breakdown.kind === 'none') {
    // Single series: constant empty-string level so the fold loop stays generic.
    return withSettings(
      [
        `SELECT ${bucketExpr} AS time, '' AS level, count() AS count`,
        `FROM ${tbl}`,
        whereSql || null,
        `GROUP BY time, level`,
        `ORDER BY time ASC`,
      ],
      [...volumeQuerySettings(config), ...configSettingsFragments(config)]
    );
  }

  if (breakdown.kind === 'severity') {
    // Stack by severity column — no CTE, identical to the original behaviour.
    // No case normalization: 'INFO' and 'info' are genuinely separate values unless the data
    // itself normalizes them — silently lower()-ing here just meant the value shown, colored, and
    // filterable was never what was actually in the column, which is its own bug (filter clicks
    // on a breakdown segment produced `SeverityText = 'error'` against data stored as 'ERROR',
    // matching nothing). If a table's severity values are genuinely inconsistently cased, that's
    // real data to show as real data, not something to paper over here.
    return withSettings(
      [
        `SELECT ${bucketExpr} AS time, toString(${breakdown.expr}) AS level, count() AS count`,
        `FROM ${tbl}`,
        whereSql || null,
        `GROUP BY time, level`,
        `ORDER BY time ASC`,
      ],
      [...volumeQuerySettings(config), ...configSettingsFragments(config)]
    );
  }

  // Field breakdown: compute top-N server-side so 'Other' is one aggregated series.
  const limit = breakdown.limit ?? 10;
  const exprStr = `toString(${breakdown.expr})`;
  return withSettings(
    [
      `WITH top AS (`,
      `  SELECT ${exprStr} AS v`,
      `  FROM ${tbl}`,
      whereSql ? `  ${whereSql}` : null,
      `  GROUP BY v ORDER BY count() DESC LIMIT ${limit}`,
      `)`,
      `SELECT ${bucketExpr} AS time,`,
      `       if(${exprStr} GLOBAL IN (SELECT v FROM top), ${exprStr}, 'Other') AS level,`,
      `       count() AS count`,
      `FROM ${tbl}`,
      whereSql || null,
      `GROUP BY time, level`,
      `ORDER BY time ASC`,
    ],
    [...volumeQuerySettings(config), ...configSettingsFragments(config)]
  );
}

/**
 * Map the UI-level breakdown selection to the SQL-level VolumeBreakdown.
 * Shared by the live histogram query (LogsExplorer) and dashboard-panel export so the two
 * never drift apart.
 */
export function resolveVolumeBreakdown(breakdown: BreakdownSel, config: SourceConfig): VolumeBreakdown {
  switch (breakdown.kind) {
    case 'none':
      return { kind: 'none' };
    case 'severity':
      return config.columns.severity ? { kind: 'severity', expr: config.columns.severity } : { kind: 'none' };
    case 'field':
      return { kind: 'field', expr: breakdown.field.sqlExpr };
  }
}

/** How a field-statistics sample is drawn (see buildSampleSource). */
export type SamplePlan =
  /** The newest rows (`ORDER BY time DESC LIMIT n`). Exact when fewer than n rows match. */
  | { kind: 'newest' }
  /** The time range cut into `slices` equal slices, the newest ~n / slices rows of each. */
  | { kind: 'sliced'; slices: number }
  /** ClickHouse `SAMPLE <fraction>` on the table's sampling key (needs SAMPLE BY). */
  | { kind: 'native'; fraction: number };

export const SAMPLE_SLICES = 10;

/** SAMPLE fraction as a plain decimal literal (never exponent notation), 3 significant digits. */
export function sampleFractionLiteral(fraction: number): string {
  const f = Math.min(1, Math.max(1e-9, fraction));
  return Number(f.toPrecision(3)).toFixed(10).replace(/\.?0+$/, '');
}

export interface SampleSourceOpts {
  table: string;
  /** Select list of the sample (e.g. `toString(x) AS value`). Built by the caller, never user text. */
  select: string;
  /** Pre-built WHERE conditions (buildWhereConditions), time range included. */
  conditions: string[];
  sampleSize: number;
  plan?: SamplePlan;
  /** Indent of the generated lines. */
  indent?: string;
}

/**
 * The SELECT (no outer parentheses) every field-statistics query draws its rows from. All the
 * stats queries of one request use the same plan, so a summary and its distribution bars describe
 * the same rows.
 * - newest (default): `ORDER BY time DESC LIMIT n`; without a time field, `LIMIT n`.
 * - sliced: the range [$__fromTime, $__toTime] cut into equal slices (bounds are constant
 *   expressions of the macros, so ClickHouse prunes partitions / granules per slice), newest rows
 *   of each slice, UNION ALL. Covers the whole range at about the cost of newest-n.
 * - native: `SAMPLE f` on the sampling key, capped at n rows. No ORDER BY: deterministic for a
 *   given table state, so the bars query sees the same rows as the summary.
 */
export function buildSampleSource(config: SourceConfig, o: SampleSourceOpts): string[] {
  const ind = o.indent ?? '  ';
  const tbl = tableRef(config, o.table);
  const ts = timeExpr(config);
  const n = Math.max(1, Math.floor(o.sampleSize));
  const plan = o.plan ?? { kind: 'newest' };
  const where = (extra: string[]) => {
    const all = [...o.conditions, ...extra];
    return all.length > 0 ? `WHERE ${all.join(' AND ')}` : null;
  };
  const lines = (l: Array<string | null>) => l.filter((x): x is string => x !== null);
  if (plan.kind === 'native') {
    const w = where([]);
    return lines([`${ind}SELECT ${o.select}`, `${ind}FROM ${tbl} SAMPLE ${sampleFractionLiteral(plan.fraction)}`, w && `${ind}${w}`, `${ind}LIMIT ${n}`]);
  }
  if (plan.kind === 'sliced' && ts && plan.slices > 1) {
    const slices = Math.floor(plan.slices);
    const per = Math.ceil(n / slices);
    const from = 'toUnixTimestamp($__fromTime)';
    const span = '(toUnixTimestamp($__toTime) - toUnixTimestamp($__fromTime))';
    const edge = (k: number) => `toDateTime(${from} + intDiv(${span} * ${k}, ${slices}))`;
    const out: string[] = [];
    for (let k = 0; k < slices; k++) {
      const extra: string[] = [];
      if (k > 0) {
        extra.push(`${ts} >= ${edge(k)}`);
      }
      if (k < slices - 1) {
        extra.push(`${ts} < ${edge(k + 1)}`);
      }
      // The slice's own bounds on the coarse (partition) column, so a slice reads only its parts.
      const prune = pruneBetween(config, k > 0 ? edge(k) : null, k < slices - 1 ? edge(k + 1) : null);
      if (prune) {
        extra.push(prune);
      }
      const w = where(extra);
      out.push(
        ...lines([
          k > 0 ? `${ind}UNION ALL` : null,
          `${ind}(SELECT ${o.select}`,
          `${ind} FROM ${tbl}`,
          w && `${ind} ${w}`,
          `${ind} ORDER BY ${ts} DESC LIMIT ${per})`,
        ])
      );
    }
    return out;
  }
  const w = where([]);
  return lines([`${ind}SELECT ${o.select}`, `${ind}FROM ${tbl}`, w && `${ind}${w}`, ts ? `${ind}ORDER BY ${ts} DESC` : null, `${ind}LIMIT ${n}`]);
}

export interface FieldTopValuesOpts {
  /** Table to sample from (e.g. config.logsTable). */
  table: string;
  /** Pre-built WHERE conditions (from buildWhereConditions). */
  conditions: string[];
  limit?: number;
  sampleSize?: number;
  /** How the sample is drawn; default: the newest `sampleSize` rows. */
  plan?: SamplePlan;
}

export function buildFieldTopValuesQuery(
  config: SourceConfig,
  sqlExpr: string,
  opts: FieldTopValuesOpts
): string {
  const { table, conditions, limit = 10, sampleSize = 500 } = opts;

  // Aggregate within a bounded sample (see buildSampleSource): query cost is O(sampleSize)
  // regardless of table size. `total` = sampled rows with a value so the UI can show
  // "Calculated from N records" with real percentages; `ndistinct` = distinct values in the
  // sample (window over the groups, before LIMIT) for the high-cardinality hint.
  return withSettings(
    [
      `WITH sample AS (`,
      ...buildSampleSource(config, { table, select: `toString(${sqlExpr}) AS value`, conditions, sampleSize, plan: opts.plan }),
      `)`,
      `SELECT value, count() AS count, sum(count()) OVER () AS total, count() OVER () AS ndistinct`,
      `FROM sample`,
      // notEmpty() alone lets through non-null-but-meaningless stand-ins for "absent" — a JSON
      // path missing from a given row's dynamic structure can stringify to '{}', '[]', or the
      // literal text 'null' rather than SQL NULL/''. Exclude those too, or a field made mostly of
      // rows without that path renders as if every sampled value were "empty."
      `WHERE notEmpty(value) AND value NOT IN ('{}', '[]', 'null')`,
      `GROUP BY value`,
      `ORDER BY count DESC`,
      `LIMIT ${limit}`,
    ],
    configSettingsFragments(config)
  );
}

export interface NumericStatsOpts {
  table: string;
  /** Pre-built WHERE conditions (from buildWhereConditions). */
  conditions: string[];
  sampleSize: number;
  plan?: SamplePlan;
}

/**
 * Numeric field statistics for the field stats popover (DISC-SIDEBAR-02): over the most recent
 * `sampleSize` rows, min / median / max / count of numeric values plus a 10-bucket equal-width
 * distribution, returned as one row (`buckets` = array of 10 counts).
 *
 * The sample is read exactly once (aggregated into `vals`), so the summary and the buckets always
 * describe the same rows even when timestamps tie at the cut-off. The bucket index guards the
 * division itself (`if(hi > lo, …, 0)` inside floor), so a constant field never reaches a NaN.
 */
export function buildNumericStatsQuery(config: SourceConfig, sqlExpr: string, opts: NumericStatsOpts): string {
  return withSettings(
    [
      `SELECT lo, hi, med, n,`,
      `  arrayMap(i -> arrayCount(x -> least(9, toUInt32(floor(if(hi > lo, (x - lo) / (hi - lo), 0) * 10))) = i, vals), range(10)) AS buckets`,
      `FROM (`,
      `  SELECT min(v) AS lo, max(v) AS hi, quantileExact(0.5)(v) AS med, count(v) AS n, groupArray(v) AS vals`,
      `  FROM (`,
      ...buildSampleSource(config, {
        table: opts.table,
        select: `toFloat64OrNull(toString(${sqlExpr})) AS v`,
        conditions: opts.conditions,
        sampleSize: opts.sampleSize,
        plan: opts.plan,
        indent: '    ',
      }),
      `  )`,
      `  WHERE v IS NOT NULL`,
      `)`,
    ],
    configSettingsFragments(config)
  );
}

/**
 * A document's position in the surrounding-documents order (DISC-DOC-02): its timestamp in epoch
 * nanoseconds and a row id (`cityHash64` of the mapped core columns, see contextIdExpr). Both are
 * decimal digit strings — 64-bit values a JS number can't hold exactly. They come from a URL or a
 * query result, so they are validated (isContextAnchor) before reaching SQL.
 */
export interface ContextAnchor {
  ns: string;
  id: string;
}

const INT64_MAX = '9223372036854775807';
const UINT64_MAX = '18446744073709551615';

function isDecimalAtMost(s: unknown, max: string): s is string {
  if (typeof s !== 'string' || !/^(0|[1-9][0-9]*)$/.test(s)) {
    return false;
  }
  return s.length < max.length || (s.length === max.length && s <= max);
}

/** True for a well-formed anchor: plain decimal digits within Int64 (ns) / UInt64 (id). */
export function isContextAnchor(a: unknown): a is ContextAnchor {
  const v = a as ContextAnchor | null;
  return !!v && isDecimalAtMost(v.ns, INT64_MAX) && isDecimalAtMost(v.id, UINT64_MAX);
}

/**
 * Row id that orders documents sharing a timestamp: `cityHash64` over the timestamp and the mapped
 * body / severity / trace id / service columns (the fields logRowKey compares). Rows equal on all
 * of these are indistinguishable everywhere in the app anyway. '' when no timestamp is mapped.
 */
export function contextIdExpr(config: SourceConfig): string {
  const c = config.columns;
  if (!c.timestamp) {
    return '';
  }
  return `cityHash64(${[c.timestamp, c.body, c.severity, c.traceId, c.serviceName].filter(Boolean).join(', ')})`;
}

/** Epoch nanoseconds of the mapped timestamp as a string (DateTime and DateTime64 alike). */
function contextNsExpr(tsCol: string): string {
  return `toString(toUnixTimestamp64Nano(toDateTime64(${tsCol}, 9)))`;
}

/** Row-object keys of the anchor values every surrounding-documents row carries. */
export const CONTEXT_ALIAS = { ns: '__ctxNs', id: '__ctxId' } as const;

/** Upper bound on neighbours fetched per direction. */
export const MAX_CONTEXT_SIZE = 500;

/**
 * Resolves a grid row to its ContextAnchor (one point lookup, same match as buildLogDetailQuery).
 * '' when no timestamp is mapped or the row's timestamp can't be parsed.
 */
export function buildContextAnchorLookupQuery(config: SourceConfig, row: Record<string, unknown>): string {
  const conditions = detailRowConditions(config, row);
  if (!conditions) {
    return '';
  }
  const tsCol = timeExpr(config);
  return withSettings(
    [
      `SELECT ${contextNsExpr(tsCol)} AS ${CONTEXT_ALIAS.ns}, toString(${contextIdExpr(config)}) AS ${CONTEXT_ALIAS.id}`,
      `FROM ${tableRef(config, config.logsTable)}`,
      `WHERE ${conditions.join(' AND ')}`,
      `LIMIT 1`,
    ],
    [...queryTimeoutFragments(config), ...configSettingsFragments(config)]
  );
}

/**
 * The full row of one document named by its ContextAnchor ("View single document" permalink,
 * PARITY-GRID): `SELECT *` (plus the converted time under CORE_ALIAS.timestamp, like a hydrated
 * Discover row) matched on the anchor's timestamp and row id. Both anchor parts are validated
 * decimal strings (isContextAnchor), so nothing but digits reaches the SQL. '' when no timestamp is
 * mapped or the anchor is malformed.
 */
export function buildDocumentByAnchorQuery(config: SourceConfig, anchor: ContextAnchor): string {
  const c = config.columns;
  if (!c.timestamp || !isContextAnchor(anchor)) {
    return '';
  }
  const ts = timeExpr(config);
  const at = `fromUnixTimestamp64Nano(${anchor.ns})`;
  const conditions = [`${ts} = ${at}`, `${contextIdExpr(config)} = ${anchor.id}`];
  const prune = pruneBetween(config, at, at);
  if (prune) {
    conditions.push(prune);
  }
  const convertedTime = isConvertedTimestamp(config) ? [`${ts} AS ${CORE_ALIAS.timestamp}`] : [];
  return withSettings(
    [
      `SELECT ${['*', ...convertedTime].join(', ')}`,
      `FROM ${tableRef(config, config.logsTable)}`,
      `WHERE ${conditions.join(' AND ')}`,
      `LIMIT 1`,
    ],
    [...queryTimeoutFragments(config), ...configSettingsFragments(config)]
  );
}

export interface SurroundingDocsOpts {
  /** 'anchor' fetches the anchor itself; 'newer' / 'older' its neighbours. */
  direction: 'anchor' | 'newer' | 'older';
  /** Number of neighbours (ignored for 'anchor'); clamped to 1..MAX_CONTEXT_SIZE. */
  size: number;
  /** Grid columns to select (trusted: rebuilt from discovered fields by the caller). */
  columns: SelectedColumn[];
  /** Filters for the neighbours; disabled ones are skipped, the anchor ignores them. The search
   *  query never applies here (spec). */
  filters: FilterPill[];
  /**
   * Half-width in seconds of the time window searched on the far side of the anchor (PERF-QUERIES #6):
   * bounds both the timestamp and the partition column so ClickHouse reads a few granules instead of
   * every part. Omitted = unbounded (the last step of CONTEXT_WINDOWS_SEC). Positive integers only.
   */
  windowSec?: number;
}

/** Widening ladder for surrounding documents: retry with the next window while too few rows came back. */
export const CONTEXT_WINDOWS_SEC: Array<number | undefined> = [60, 3600, 86400, 30 * 86400, undefined];

/**
 * Surrounding documents (DISC-DOC-02): Kibana's two `search_after` searches around the anchor's
 * sort values, here a tuple comparison on (timestamp, row id). Newer rows are read ascending and
 * older rows descending, `size` each, so documents sharing the anchor's timestamp are split
 * deterministically by row id. Not bound to the time picker. The plain timestamp bound (and the
 * coarse partition bound) lets ClickHouse prune parts; the tuple comparison does the exact cut.
 * '' when no timestamp is mapped or the anchor is malformed.
 */
export function buildSurroundingDocsQuery(
  config: SourceConfig,
  anchor: ContextAnchor,
  opts: SurroundingDocsOpts,
  index?: FieldIndex
): string {
  const c = config.columns;
  if (!c.timestamp || !isContextAnchor(anchor)) {
    return '';
  }
  const ts = timeExpr(config);
  const at = `fromUnixTimestamp64Nano(${anchor.ns})`;
  const idExpr = contextIdExpr(config);
  const prune = pruneBetween(config, opts.direction === 'older' ? null : at, opts.direction === 'newer' ? null : at);
  const conditions: string[] = [];
  let order: string | null = null;
  let limit = 1;
  if (opts.direction === 'anchor') {
    conditions.push(`${ts} = ${at}`, `${idExpr} = ${anchor.id}`);
    if (prune) {
      conditions.push(prune);
    }
  } else {
    const newer = opts.direction === 'newer';
    const cmp = newer ? '>' : '<';
    conditions.push(`${ts} ${cmp}= ${at}`, `(${ts}, ${idExpr}) ${cmp} (${at}, ${anchor.id})`);
    if (prune) {
      conditions.push(prune);
    }
    const w = opts.windowSec;
    if (typeof w === 'number' && Number.isInteger(w) && w > 0) {
      conditions.push(newer ? `${ts} <= ${at} + INTERVAL ${w} SECOND` : `${ts} >= ${at} - INTERVAL ${w} SECOND`);
      if (prune) {
        const p = c.partitionTimestamp;
        const far = w + (config.pruneWidenSeconds ?? 1);
        conditions.push(newer ? `${p} <= ${at} + INTERVAL ${far} SECOND` : `${p} >= ${at} - INTERVAL ${far} SECOND`);
      }
    }
    const dir = newer ? 'ASC' : 'DESC';
    order = `ORDER BY ${ts} ${dir}, ${idExpr} ${dir}`;
    limit = Math.min(MAX_CONTEXT_SIZE, Math.max(1, Math.floor(opts.size) || 1));
  }
  // Like Kibana, the anchor is fetched by its id alone: filters only narrow the neighbours.
  if (opts.direction !== 'anchor') {
    conditions.push(...buildFilterConditions(opts.filters, config, index));
  }
  const extraSelect = extraColumnSelects(opts.columns);
  return withSettings(
    [
      `SELECT ${[
        ...buildCoreSelectAliases(config),
        ...extraSelect,
        `${contextNsExpr(ts)} AS ${CONTEXT_ALIAS.ns}`,
        `toString(${idExpr}) AS ${CONTEXT_ALIAS.id}`,
      ].join(', ')}`,
      `FROM ${tableRef(config, config.logsTable)}`,
      `WHERE ${conditions.join(' AND ')}`,
      order,
      `LIMIT ${limit}`,
    ],
    [...queryTimeoutFragments(config), ...configSettingsFragments(config)]
  );
}
