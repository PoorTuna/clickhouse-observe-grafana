/**
 * KQL autocomplete suggestion engine.
 *
 *   field       – matching field names, insert "fieldName " (trailing space)
 *   operator    – :  >=  <=  >  <  :*   with exact insert-text + descriptions
 *   value       – top distinct values from ClickHouse, insert '"value" ' (quoted)
 *   mapkey      – a Map column's leaf keys, insert "mapCol.key " (trailing space); accepting a Map
 *                 *container* field (fieldSuggestions, below) instead inserts "mapCol." with no
 *                 trailing space, so the same token immediately becomes a mapkey prefix
 *   conjunction – "and " / "or "
 *
 * getSuggestions() is synchronous (uses already-loaded values/keys).
 * resolveValueContext() exposes which field + prefix needs an async value fetch.
 * A returned SuggestResult.mapKeyContext exposes which Map column + key-prefix needs an async key
 * fetch — same shape/contract as valueContext, just backed by sql/keys.ts's loadColumnKeys instead
 * of kql/_values.ts's loadFieldValues. Map keys are never published into the discovered `fields`
 * list (they're sample-scoped, not schema — see sql/keys.ts's doc comment), so this engine accepts
 * them as a separate, caller-supplied lookup rather than finding them in `fields` the way a JSON
 * path or Tuple element already does.
 */

import { lex } from './_lexer';
import { rankFields } from '../../autocomplete/rankFields';
import { FieldModel } from '../fieldModel';
import { FieldValue } from './_values';
import { escapeKqlIdent } from './_escape';
import { isSafeColumnExpr, quoteIdentPart, quoteString } from '../queryBuilder';

export type SuggestionType = 'field' | 'operator' | 'value' | 'mapkey' | 'conjunction' | 'recent';

export interface Suggestion {
  type: SuggestionType;
  text: string;          // display text
  description?: string;  // shown on the right
  insertText: string;    // string to splice into the query
  replaceStart: number;  // offset in the original query string
  replaceEnd: number;    // offset in the original query string (= cursor when inserting)
}

/** Describes what value data is still needed from ClickHouse. */
export interface ValueContext {
  fieldName: string;
  sqlExpr: string;
  prefix: string;       // text already typed after the colon
  replaceStart: number; // where the partial value starts
  replaceEnd: number;   // = cursor
}

/** Describes which Map column's key list is still needed from sql/keys.ts's loadColumnKeys. */
export interface MapKeyContext {
  column: string;       // the Map container column's name
  prefix: string;       // key text already typed after "column."
  replaceStart: number; // start of the whole "column.prefix" token
  replaceEnd: number;   // = cursor
}

export interface SuggestResult {
  suggestions: Suggestion[];
  valueContext?: ValueContext;
  mapKeyContext?: MapKeyContext;
}

// ── Operator table ───────────────────────────────────────────────────────

const OPERATORS = [
  // Kibana's order (observed on 9.5.6): `:` then the range operators, `:*` last.
  { text: ':',    description: 'equals some value',             insert: ': '   },
  { text: '<=',   description: 'is less than or equal to',      insert: '<= '  },
  { text: '>=',   description: 'is greater than or equal to',   insert: '>= '  },
  { text: '<',    description: 'is less than',                  insert: '< '   },
  { text: '>',    description: 'is greater than',               insert: '> '   },
  { text: ':*',   description: 'exists in any form',            insert: ':* '  },
];

const CONJUNCTIONS = [
  { text: 'and', description: 'Requires both arguments to be true',          insert: 'and ' },
  { text: 'or',  description: 'Requires one or more arguments to be true',   insert: 'or '  },
  // No 'not' here: after a complete expression only and/or are valid (`a:b not c:d` is a syntax
  // error) — Kibana lists only these two in that spot too.
];

/** Field types a range operator (> >= < <=) makes sense for — Kibana offers ranges only for
 *  number / date / ip fields. An unknown field (e.g. typed by hand) keeps the full list. */
const RANGE_TYPES: ReadonlyArray<FieldModel['type'] | undefined> = ['number', 'time', undefined];

// ── Main API ─────────────────────────────────────────────────────────────────

/**
 * Compute suggestions for the given cursor position.
 *
 * @param query    The full query string
 * @param cursor   Cursor position (0 = start of string)
 * @param fields   Available field models (from useFields())
 * @param values   Pre-fetched values to inject (pass [] until async fetch completes)
 * @param mapKeys  Pre-fetched Map key lists, keyed by container column name (pass an empty/absent
 *                 entry until the async key fetch for that column completes — mirrors `values`)
 */
export function getSuggestions(
  query: string,
  cursor: number,
  fields: FieldModel[],
  values: FieldValue[] = [],
  mapKeys?: Map<string, string[]>
): SuggestResult {
  const text = query.slice(0, cursor);
  const tailsSpace = /\s$/.test(text);

  // Tokenize just the text before the cursor for context detection.
  const rawTokens = lex(text);
  const tokens = rawTokens.filter((t) => t.type !== 'EOF');

  const last  = tokens[tokens.length - 1];
  const prev  = tokens[tokens.length - 2];
  const prev2 = tokens[tokens.length - 3];
  // Where a token being typed ends in the FULL query: accepting a suggestion with the caret in
  // the middle of a word replaces the whole word (Kibana's cursor-term rule), not just its head.
  const wordEnd = identEnd(query, cursor);
  const listField = valueListField(tokens);

  // ── A phrase still being typed: `field:"err` or `field:("a" or "er` ──────
  if (last?.type === 'QUOTED' && last.unclosed) {
    const fieldName =
      listField ?? (prev?.type === 'COLON' && prev2?.type === 'IDENT' ? prev2.value : null);
    if (fieldName === null) {
      return { suggestions: [] };
    }
    // An auto-paired closing quote right after the caret is part of the replaced phrase.
    const end = query[cursor] === '"' ? cursor + 1 : cursor;
    return valueResult(fieldName, last.value, last.start, end, fields, values);
  }

  // ── Inside a value list: `field:(a or b)` ─────────────────────────────────
  if (listField !== null && last) {
    if (last.type === 'LPAREN' || last.type === 'OR' || last.type === 'AND' || last.type === 'NOT') {
      return valueResult(listField, '', cursor, cursor, fields, values);
    }
    if (last.type === 'IDENT' && !tailsSpace) {
      return valueResult(listField, last.value, last.start, wordEnd, fields, values);
    }
    // A complete value: the list goes on with and/or (or is closed with ")").
    return { suggestions: conjunctionSuggestions(cursor) };
  }

  // ── Nothing typed yet ─────────────────────────────────────────────────────
  if (!last) {
    return { suggestions: fieldSuggestions(fields, '', cursor, cursor) };
  }

  // ── After AND / OR keyword: fields ──────────────────────────────────
  // (A group's "(" too: `(` / `not (` / `a:b and (` start a new sub-query.)
  if (last.type === 'AND' || last.type === 'OR' || last.type === 'LPAREN') {
    return { suggestions: fieldSuggestions(fields, '', cursor, cursor) };
  }

  // ── After NOT keyword: only fields ────────────────────────────────────────
  if (last.type === 'NOT') {
    return { suggestions: fieldSuggestions(fields, '', cursor, cursor) };
  }

  // ── After COLON: suggest values (empty prefix) ───────────────────────────
  if (last.type === 'COLON' && prev?.type === 'IDENT') {
    return valueResult(prev.value, '', cursor, cursor, fields, values);
  }

  // ── IDENT after COLON: value typing or completed value ──────────────────
  if (last.type === 'IDENT' && prev?.type === 'COLON' && prev2?.type === 'IDENT') {
    if (tailsSpace) {
      // `field:value ` (space after value) → user is done with the value
      return { suggestions: conjunctionSuggestions(cursor) };
    }
    return valueResult(prev2.value, last.value, last.start, wordEnd, fields, values);
  }

  // ── IDENT with trailing space (field typed, not after colon) ─────────────
  if (last.type === 'IDENT' && tailsSpace) {
    // `fieldName ` → suggest operators (range operators only for fields that can be ranged)
    // Kibana lists and/or after the operators (the word may be a free-text term).
    return {
      suggestions: [
        ...operatorSuggestions(cursor, fieldTypeFor(last.value, fields)),
        ...conjunctionSuggestions(cursor),
      ],
    };
  }

  // ── RPAREN / QUOTED with trailing space → conjunctions ───────────────────
  if ((last.type === 'RPAREN' || last.type === 'QUOTED') && tailsSpace) {
    return { suggestions: conjunctionSuggestions(cursor) };
  }

  // ── IDENT being typed (no trailing space) ─────────────────────────────────
  if (last.type === 'IDENT' && !tailsSpace) {
    // Dot-drilldown into a Map column's keys — "LogAttributes." (just accepted the container
    // suggestion) or "LogAttributes.htt" (typing a key). Checked before the afterConjOrStart split
    // below since it applies at every position an IDENT can start (query start, after and/or/not,
    // after a paren) the same way. Unlike resolveField's matchMapKeyPath (sql/fields.ts), an empty
    // key prefix ("LogAttributes." with nothing after the dot) still matches here — that's exactly
    // the state right after accepting the container suggestion, when the key list should already
    // start populating.
    const mapMatch = matchMapKeyPrefix(last.value, fields);
    if (mapMatch) {
      const mapKeyCtx: MapKeyContext = {
        column: mapMatch.column,
        prefix: mapMatch.keyPrefix,
        replaceStart: last.start,
        replaceEnd: cursor,
      };
      const loadedKeys = mapKeys?.get(mapMatch.column);
      const keySugg =
        loadedKeys !== undefined
          ? mapKeySuggestions(mapMatch.column, loadedKeys, mapMatch.keyPrefix, last.start, wordEnd)
          : [];
      // Escape hatch: with nothing typed after the dot yet, also offer accepting the whole map
      // as-is (undoes the dot, same as pre-drilldown) — keeps "LogAttributes:*" reachable without
      // forcing the user to backspace over the dot first.
      const wholeMapSugg =
        mapMatch.keyPrefix === ''
          ? [
              {
                type: 'field' as const,
                text: mapMatch.column,
                description: 'map · whole column',
                insertText: escapeKqlIdent(mapMatch.column) + ' ',
                replaceStart: last.start,
                replaceEnd: wordEnd,
              },
            ]
          : [];
      // Still append ordinary field matches for the same typed text — a real dotted column or a
      // JSON/Tuple path that happens to share this prefix must keep showing, not be shadowed by
      // the Map-key context.
      const fieldSugg = fieldSuggestions(fields, last.value, last.start, wordEnd);
      return { suggestions: [...keySugg, ...wholeMapSugg, ...fieldSugg], mapKeyContext: mapKeyCtx };
    }

    const afterConjOrStart =
      !prev ||
      prev.type === 'AND' ||
      prev.type === 'OR'  ||
      prev.type === 'NOT' ||
      prev.type === 'LPAREN';
    if (afterConjOrStart) {
      const fieldSugg = fieldSuggestions(fields, last.value, last.start, wordEnd);
      return { suggestions: fieldSugg };
    }
    // A stray word after a complete value (`a:b c`): Kibana suggests nothing.
    return { suggestions: [] };
  }

  // ── RPAREN / QUOTED without trailing space → also offer conjunctions ──────
  if (last.type === 'RPAREN' || last.type === 'QUOTED') {
    return { suggestions: conjunctionSuggestions(cursor) };
  }

  return { suggestions: [] };
}

/**
 * Expose the value-context from a previous getSuggestions call so the
 * caller can decide whether to fire an async value fetch.
 */
export function resolveValueContext(
  query: string,
  cursor: number,
  fields: FieldModel[]
): ValueContext | undefined {
  return getSuggestions(query, cursor, fields, []).valueContext;
}

// ── Context helpers ──────────────────────────────────────────────────────────

const WORD_DELIMITER = /[\s(){}<>:"]/;

/** End offset of the unquoted word the caret sits in (the caret itself when it is not inside one). */
function identEnd(query: string, cursor: number): number {
  let i = cursor;
  while (i < query.length && !WORD_DELIMITER.test(query[i])) {
    if (query[i] === '\\') {
      i++; // an escaped character belongs to the word
    }
    i++;
  }
  return Math.min(i, query.length);
}

/**
 * The field whose value list `field:( … )` the caret is in, or null when the innermost open paren
 * is a plain group `( … )` (or there is none). Walks the tokens before the caret with a paren stack.
 */
function valueListField(tokens: Array<{ type: string; value: string }>): string | null {
  const stack: Array<string | null> = [];
  tokens.forEach((t, i) => {
    if (t.type === 'LPAREN') {
      const colon = tokens[i - 1];
      const field = tokens[i - 2];
      stack.push(colon?.type === 'COLON' && field?.type === 'IDENT' ? field.value : null);
    } else if (t.type === 'RPAREN') {
      stack.pop();
    }
  });
  return stack.length > 0 ? stack[stack.length - 1] : null;
}

/** Value suggestions (filtered by `prefix`) plus the context for the async value fetch. */
function valueResult(
  fieldName: string,
  prefix: string,
  replaceStart: number,
  replaceEnd: number,
  fields: FieldModel[],
  values: FieldValue[]
): SuggestResult {
  const sqlExpr = fieldSqlExpr(fieldName, fields);
  if (sqlExpr === null) {
    // Not a field we know: no value lookup (the typed name must never reach SQL).
    return { suggestions: [] };
  }
  const isNumeric = fieldTypeFor(fieldName, fields) === 'number';
  const valueContext: ValueContext = { fieldName, sqlExpr, prefix, replaceStart, replaceEnd };
  const lp = prefix.toLowerCase();
  const suggestions = values
    .filter((v) => v.value !== '' && v.value.toLowerCase().includes(lp))
    .map((v) => valueToSuggestion(v, replaceStart, replaceEnd, isNumeric));
  return { suggestions, valueContext };
}

// ── Builders ──────────────────────────────────────────────────────────────────

function fieldSuggestions(
  fields: FieldModel[],
  prefix: string,
  replaceStart: number,
  replaceEnd: number
): Suggestion[] {
  // Shared ranking (SHARED-AUTOCOMPLETE-01): name or display name, prefix matches first.
  return rankFields(fields, prefix)
    .map<Suggestion>((f) => {
      // A Map *container* column (source==='column', type==='map') has no single "value" of its
      // own to complete against — accepting it opens the dot-drilldown into its keys instead of
      // ending the field, so it inserts a trailing "." with no space rather than the usual
      // trailing space. The next getSuggestions() call (fired right after, see SearchBar's
      // applySuggestion) then matches matchMapKeyPrefix and switches into mapkey suggestions.
      const isMapContainer = f.source === 'column' && f.type === 'map';
      // A native JSON column drills down the same way: "Payload." lists its discovered paths (they
      // are ordinary fields, so the next call's field ranking on "Payload." finds them). Inserting
      // "Payload " used to lead to `Payload : value`, which compares a whole JSON object.
      const isJsonContainer = f.source === 'column' && f.type === 'json';
      const isContainer = isMapContainer || isJsonContainer;
      const displayed = isContainer ? `${f.displayName}.` : f.displayName;
      return {
        type: 'field',
        // Shown as-is to the user: for a Map/JSON key this is prefixed with its source column
        // ("ResourceAttributes.k8s.namespace.name") — same reasoning as the field sidebar, so this
        // never reads like a standalone top-level column that was made up.
        text: displayed,
        description: isMapContainer ? 'map · browse keys' : isJsonContainer ? 'json · browse paths' : f.type,
        // Insert exactly what's shown — the displayName, escaped so it round-trips through the
        // lexer as one token (see _escape.ts). Previously this inserted the bare leaf key (or, for
        // Map fields, the bracket-accessor sqlExpr) instead of the prefixed name the user typed and
        // saw highlighted, silently deleting the "ResourceAttributes." / "Payload." prefix on
        // accept. resolveField (fields.ts) now resolves a full displayName directly — including for
        // Map fields, via its byDisplayName index — so no accessor rewrite is needed here anymore.
        insertText: isContainer ? escapeKqlIdent(f.displayName) + '.' : escapeKqlIdent(f.displayName) + ' ',
        replaceStart,
        replaceEnd,
      };
    });
}

/**
 * Matches `text` (the IDENT token currently being typed) against `<mapColumn>.<keyPrefix>` for
 * every discovered Map container field, longest-container-name-wins on a tie — same rule
 * resolveField's matchMapKeyPath (sql/fields.ts) uses, kept as a separate, deliberately looser
 * implementation here: unlike resolveField (which only ever sees a *complete* field reference), an
 * empty keyPrefix ("LogAttributes." with nothing typed after the dot yet) must still match, since
 * that's exactly the state immediately after accepting the container suggestion.
 */
function matchMapKeyPrefix(text: string, fields: FieldModel[]): { column: string; keyPrefix: string } | null {
  let best: { column: string; keyPrefix: string } | null = null;
  for (const f of fields) {
    if (f.source !== 'column' || f.type !== 'map') {
      continue;
    }
    const prefix = `${f.name}.`;
    if (text.toLowerCase().startsWith(prefix.toLowerCase())) {
      if (!best || f.name.length > best.column.length) {
        best = { column: f.name, keyPrefix: text.slice(prefix.length) };
      }
    }
  }
  return best;
}

/** Builds suggestions from an already-fetched Map key list, filtered/ranked by `keyPrefix` the
 *  same substring + prefix-first way fieldSuggestions ranks field names. */
function mapKeySuggestions(
  column: string,
  keys: string[],
  keyPrefix: string,
  replaceStart: number,
  replaceEnd: number
): Suggestion[] {
  const lp = keyPrefix.toLowerCase();
  return keys
    .filter((k) => k.toLowerCase().includes(lp))
    .sort((a, b) => {
      const aStarts = a.toLowerCase().startsWith(lp) ? 0 : 1;
      const bStarts = b.toLowerCase().startsWith(lp) ? 0 : 1;
      return aStarts - bStarts || a.localeCompare(b);
    })
    .map<Suggestion>((k) => ({
      type: 'mapkey',
      // Full prefixed form, same insert-equals-display contract as fieldSuggestions — accepting a
      // key never leaves the "column." prefix looking like it belongs to a different field.
      text: `${column}.${k}`,
      description: 'key',
      insertText: escapeKqlIdent(`${column}.${k}`) + ' ',
      replaceStart,
      replaceEnd,
    }));
}

function operatorSuggestions(cursor: number, fieldType?: FieldModel['type']): Suggestion[] {
  const ranged = RANGE_TYPES.includes(fieldType);
  return OPERATORS.filter((op) => ranged || op.text === ':' || op.text === ':*').map<Suggestion>((op) => ({
    type: 'operator',
    text: op.text,
    description: op.description,
    insertText: op.insert,
    replaceStart: cursor,
    replaceEnd: cursor,
  }));
}

function conjunctionSuggestions(cursor: number): Suggestion[] {
  return CONJUNCTIONS.map<Suggestion>((c) => ({
    type: 'conjunction',
    text: c.text,
    description: c.description,
    insertText: c.insert,
    replaceStart: cursor,
    replaceEnd: cursor,
  }));
}

// Matches Kibana's value-suggestion quoting (kql_query_suggestion/value.ts): a string value is
// always wrapped in quotes, a numeric value never is — and, same as Kibana, the *displayed*
// suggestion text is the exact string that gets inserted (no separate unquoted label), so
// accepting a suggestion never changes what was on screen.
function valueToSuggestion(v: FieldValue, replaceStart: number, replaceEnd: number, isNumeric: boolean): Suggestion {
  const inserted = isNumeric ? v.value : `"${v.value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  return {
    type: 'value',
    text: inserted,
    description: String(v.count),
    insertText: `${inserted} `,
    replaceStart,
    replaceEnd,
  };
}

/**
 * The SQL expression the value lookup samples for a typed field name, or null to refuse the lookup.
 * Only discovered fields (their own expression, quoted unless it is already a trusted column shape)
 * and `<MapColumn>.<key>` of a discovered Map column (key quoted) build SQL. Any other typed name
 * used to be returned verbatim and spliced into the sampled value query — SQL injection.
 */
function fieldSqlExpr(fieldName: string, fields: FieldModel[]): string | null {
  // displayName is unique per discovered field (source-column-prefixed for nested Map/JSON
  // keys); bare `name` is not — two different Map/JSON columns can both surface a leaf key
  // like "id". Check displayName first so an exact match there can't be shadowed by an
  // unrelated field that merely shares the same bare name.
  const found =
    fields.find((f) => f.displayName === fieldName) ?? fields.find((f) => f.name === fieldName);
  if (found) {
    return isSafeColumnExpr(found.sqlExpr) ? found.sqlExpr : quoteIdentPart(found.sqlExpr);
  }
  // Not a discovered field — a Map key never is (they're sample-scoped, not published into
  // `fields`; see sql/keys.ts). "ResourceAttributes.k8s.pod.name" reaches here whether it was
  // typed by hand or accepted from a mapkey suggestion (accepting one only inserts text, it
  // doesn't add anything to `fields`), so without this fallback the value fetch would run against
  // the literal string "ResourceAttributes.k8s.pod.name" as if it were a raw SQL expression —
  // invalid ClickHouse syntax, silently swallowed by loadFieldValues' try/catch into an empty
  // dropdown. Same longest-prefix rule as matchMapKeyPrefix's own callers.
  const mapMatch = matchMapKeyPrefix(fieldName, fields);
  if (mapMatch && mapMatch.keyPrefix !== '') {
    const col = isSafeColumnExpr(mapMatch.column) ? mapMatch.column : quoteIdentPart(mapMatch.column);
    const expr = `${col}[${quoteString(mapMatch.keyPrefix)}]`;
    return isSafeColumnExpr(expr) ? expr : null;
  }
  return null;
}

/** Look up a typed field's FieldType by the same name-resolution order fieldSqlExpr uses, so the
 *  value-quoting decision (valueToSuggestion) matches whichever field the query will resolve to. */
function fieldTypeFor(fieldName: string, fields: FieldModel[]): FieldModel['type'] | undefined {
  const found =
    fields.find((f) => f.displayName === fieldName) ?? fields.find((f) => f.name === fieldName);
  if (found) {
    return found.type;
  }
  // A Map value is always a string (Map(String,String)) — never the 'number' type that would
  // make valueToSuggestion insert it unquoted.
  const mapMatch = matchMapKeyPrefix(fieldName, fields);
  return mapMatch && mapMatch.keyPrefix !== '' ? 'string' : undefined;
}
