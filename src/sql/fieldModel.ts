export type FieldType = 'time' | 'number' | 'string' | 'boolean' | 'map' | 'json' | 'tuple' | 'array' | 'unknown';

export interface FieldModel {
  id: string;           // stable: 'col:ServiceName' | 'map:LogAttributes:http.method' | 'json:Payload:user.id' | 'tuple:MyTuple:a'
  name: string;         // 'ServiceName' | 'http.method' | 'user.id' | 'a'
  displayName: string;
  sqlExpr: string;      // SQL expression for SELECT / WHERE
  type: FieldType;
  source: 'column' | 'map' | 'json' | 'tuple';
  mapColumn?: string;   // 'LogAttributes' — set when source === 'map'
  jsonColumn?: string;  // 'Payload' — set when source === 'json'
  jsonPath?: string;    // 'user.id' — set when source === 'json'
  tupleColumn?: string; // 'MyTuple' — set when source === 'tuple'
  /** Raw ClickHouse type string (e.g. "Tuple(a String, b Int64)") — set on source === 'column'
   *  entries so it survives the columnCache and stays available for parseTupleElements() even on
   *  a cache hit, where the original system.columns rows aren't re-fetched. */
  rawType?: string;
  /** Set only by the plugin's own computed fields (e.g. APM virtual fields): sqlExpr is code, emitted as is, never quoted as a name. */
  trustedExpr?: boolean;
}

/** Strip ClickHouse type wrappers and infer a semantic FieldType. */
export function inferFieldType(chType: string): FieldType {
  const inner = chType.replace(/LowCardinality\(|Nullable\(/g, '').replace(/\)+$/, '');
  if (/^DateTime/.test(inner) || inner === 'Date') {
    return 'time';
  }
  if (/^(U?Int\d+|Float\d+|Decimal)/.test(inner)) {
    return 'number';
  }
  if (/^Bool/.test(inner)) {
    return 'boolean';
  }
  if (/^Map\(/.test(chType)) {
    return 'map';
  }
  // Checked against the raw type string, same reasoning as the JSON check below: a Tuple's own
  // trailing `)` is part of its own syntax, not a wrapper the top of this function should strip.
  if (/^Tuple\(/.test(chType)) {
    return 'tuple';
  }
  // Array(...) — includes ClickHouse Nested(...) columns, which system.columns already flattens
  // into dotted Array(T) rows (e.g. a `Nested(a String, b Int64)` column named `N` shows up as two
  // separate rows `N.a Array(String)` / `N.b Array(Int64)`, not as one Nested-typed row) — those
  // dotted rows were already reaching Phase A as ordinary columns before this branch existed, just
  // silently falling through to 'unknown'. Also covers Array(Tuple(...)) (array-of-tuples): typed
  // 'array' rather than descending into the element Tuple — full per-row flattening of an array of
  // structs needs arrayMap/tupleElement SQL, a materially bigger feature than this fixes; this only
  // makes such a column visible/selectable as a raw array instead of an unlabeled 'unknown'.
  if (/^Array\(/.test(chType)) {
    return 'array';
  }
  // Native ClickHouse JSON type, e.g. `JSON`, `JSON(max_dynamic_paths=100)`,
  // `JSON(user.id UInt32)`. Older syntax `Object('json')` is equivalent — treat both the same.
  // Checked against the raw type string (not `inner`) since the trailing-`)` strip above would
  // otherwise mangle Object('json')'s closing parens.
  if (/^JSON\b/.test(inner) || /^Object\('json'\)/.test(chType)) {
    return 'json';
  }
  if (/^(String|UUID|IPv4|IPv6|Enum|FixedString)/.test(inner)) {
    return 'string';
  }
  return 'unknown';
}

/**
 * Narrows a list of configured attribute-column names down to the ones that are actually
 * Map-typed per the discovered columns. Map-key discovery (`mapKeys(...)`) throws
 * `ILLEGAL_TYPE_OF_ARGUMENT` (ClickHouse error 43) if run against a non-Map column — e.g. when a
 * schema stores ResourceAttributes/LogAttributes/ScopeAttributes as JSON or String instead of the
 * OTel-default Map(String,String). Mirrors the type gate JSON-path discovery already applies via
 * `columns.filter((f) => f.type === 'json')`.
 */
export function selectMapColumns(configuredNames: Array<string | undefined>, columns: FieldModel[]): string[] {
  const mapTypedNames = new Set(columns.filter((f) => f.type === 'map').map((f) => f.name));
  return configuredNames.filter((name): name is string => !!name && mapTypedNames.has(name));
}

/** Depth cap for recursive tuple flattening — real ClickHouse type strings are always finite
 *  (they mirror an actual finite schema), so this only guards against a malformed/adversarial
 *  type string, not any real nesting level a user would define. */
const MAX_TUPLE_DEPTH = 10;

/** Splits a comma-separated type-list string only on top-level commas (paren-depth 0) — an
 *  element's own type can itself contain commas (a nested Tuple/Map, or `Decimal(p, s)`), which a
 *  naive `.split(',')` would incorrectly break apart. */
function splitTopLevel(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
    } else if (ch === ',' && depth === 0) {
      parts.push(s.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(s.slice(start));
  return parts;
}

/** Value type of a `Map(K, V)` type string (`Map(LowCardinality(String), String)` → `String`); undefined otherwise. */
export function mapValueType(chType: string | undefined): string | undefined {
  const match = /^Map\((.*)\)$/s.exec((chType ?? '').trim());
  if (!match) {
    return undefined;
  }
  const parts = splitTopLevel(match[1]);
  return parts.length === 2 ? parts[1].trim() : undefined;
}

/** Parses exactly one Tuple(...) level into its element name/type pairs, without recursing into
 *  nested Tuple elements — the building block parseTupleElements recurses on top of. */
function parseTupleLevel(chType: string): Array<{ name: string; type: string }> {
  const match = /^Tuple\((.*)\)$/.exec(chType.trim());
  if (!match) {
    return [];
  }
  return splitTopLevel(match[1])
    .map((part, i) => {
      const trimmed = part.trim();
      // A named element looks like `name Type` (identifier, whitespace, then the rest). An
      // unnamed element's type never has that identifier-then-space shape at its very start
      // (e.g. "Nullable(String)" has no space before its "(") — so this correctly falls through
      // to the positional case for unnamed elements.
      // ClickHouse backtick-quotes names that are not bare identifiers (`service.name` String).
      const nameMatch = /^([A-Za-z_][A-Za-z0-9_]*|`(?:[^`\\]|``|\\.)+`)\s+(.+)$/s.exec(trimmed);
      if (nameMatch) {
        return { name: unquoteIdent(nameMatch[1]), type: nameMatch[2].trim() };
      }
      return { name: String(i + 1), type: trimmed };
    })
    .filter((el) => el.type.length > 0);
}

/**
 * Parses a ClickHouse `Tuple(...)` type string into fully-flattened leaf name/type pairs —
 * recurses through any element that is itself a nested Tuple, producing dotted leaf names (e.g.
 * `Tuple(a Tuple(x Int64, y Int64))` → `a.x`, `a.y`), the same way Map keys and JSON paths already
 * get flattened into individually filterable/selectable fields (see FieldsContext.tsx's Phase D).
 * Unlike Map/JSON, no query is needed: the full element tree is already determined by the type
 * string `system.columns` returns for Phase A — this is a synchronous parse, not a scan.
 *
 * Named tuple:   "Tuple(a String, b Int64)" → [{name:'a',type:'String'}, {name:'b',type:'Int64'}]
 * Unnamed tuple: "Tuple(String, Int64)"     → [{name:'1',type:'String'}, {name:'2',type:'Int64'}]
 *   (positional names match ClickHouse's own `col.1`/`col.2` dot-access for unnamed tuples)
 * Nested tuple:  "Tuple(a Tuple(x Int64, y Int64), b String)"
 *                → [{name:'a.x',type:'Int64'}, {name:'a.y',type:'Int64'}, {name:'b',type:'String'}]
 * Mixed named/unnamed elements are handled per-element (ClickHouse allows this, though rare).
 *
 * Recursion is Tuple-into-Tuple only. An element whose own type is Map/JSON/Array (including
 * Array(Tuple(...)) — array-of-tuples) is a leaf here, not expanded further: Map/JSON already have
 * their own dedicated discovery phases (keyed by runtime scan, not static type parsing), and
 * array-of-tuples needs per-row SQL flattening (arrayMap/tupleElement) to be individually
 * filterable — a materially bigger feature than a static type-string parse can produce.
 */
export function parseTupleElements(
  chType: string,
  depth = 0
): Array<{ name: string; type: string }> {
  const level = parseTupleLevel(chType);
  if (depth >= MAX_TUPLE_DEPTH) {
    return level;
  }
  const leaves: Array<{ name: string; type: string }> = [];
  for (const el of level) {
    if (/^Tuple\(/.test(el.type)) {
      for (const nested of parseTupleElements(el.type, depth + 1)) {
        leaves.push({ name: `${el.name}.${nested.name}`, type: nested.type });
      }
    } else {
      leaves.push(el);
    }
  }
  return leaves;
}

/** Strips ClickHouse identifier backtick quoting (`` `a b` `` → `a b`, doubled `` `` `` → `` ` ``). */
function unquoteIdent(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('`') && trimmed.endsWith('`') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/``/g, '`');
  }
  return trimmed;
}

/**
 * Parses the *declared* paths out of a native JSON column's type string, e.g.
 * `JSON(user.id UInt32, `odd name` String, max_dynamic_paths=8, SKIP secret, SKIP REGEXP '^tmp')`
 * → `[{ path: 'user.id', type: 'UInt32' }, { path: 'odd name', type: 'String' }]`.
 *
 * Exists because path *discovery* (`distinctJSONPaths`, sql/introspection.ts) returns no types —
 * the typed variant of that function isn't covered by the subcolumn optimization the bare one
 * depends on, so asking ClickHouse for types would cost a full column scan. Every path a schema
 * actually declares already has its type in `system.columns.type`, which Phase A fetches anyway,
 * so this recovers types for free for the declared subset; dynamic paths stay untyped (callers
 * fall back to 'string').
 *
 * Non-path entries inside `JSON(...)` are skipped: `max_dynamic_paths=N` / `max_dynamic_types=N`
 * hints and `SKIP path` / `SKIP REGEXP '...'` exclusions. Reuses `splitTopLevel` for the same
 * reason parseTupleLevel does — a declared path's own type can contain commas
 * (`Decimal(10, 2)`, a nested `Tuple(...)`).
 */
export function parseJsonTypedPaths(chType: string): Array<{ path: string; type: string }> {
  const match = /^JSON\((.*)\)$/s.exec(chType.trim());
  if (!match) {
    // Bare `JSON`, or the legacy `Object('json')` spelling — no declared paths either way.
    return [];
  }
  const paths: Array<{ path: string; type: string }> = [];
  for (const part of splitTopLevel(match[1])) {
    const trimmed = part.trim();
    if (!trimmed || /^SKIP\b/i.test(trimmed)) {
      continue;
    }
    // `name Type` — a declared path name may itself be dotted (nested) or backtick-quoted.
    const nameMatch = /^(`(?:[^`]|``)+`|[A-Za-z_][A-Za-z0-9_.]*)\s+(.+)$/.exec(trimmed);
    if (!nameMatch) {
      continue; // `max_dynamic_paths=8` and friends: a hint, not a `name Type` pair.
    }
    const type = nameMatch[2].trim();
    if (type.startsWith('=')) {
      continue; // same hint, written with spaces around the `=`.
    }
    paths.push({ path: unquoteIdent(nameMatch[1]), type });
  }
  return paths;
}

const CONTAINER_FIELD_TYPES: ReadonlySet<FieldType> = new Set(['map', 'json', 'tuple', 'array']);

/** Whether a field can split the histogram (a single scalar per row — not a whole Map/JSON/Tuple/
 *  Array container). Shared by the breakdown picker and the field stats popover action. */
export function isBreakdownField(field: FieldModel): boolean {
  return !CONTAINER_FIELD_TYPES.has(field.type);
}

/** An integer ClickHouse type: its signedness and width. */
export interface IntSpec {
  unsigned: boolean;
  bits: number;
}

/** The integer spec of a ClickHouse type string (`Nullable`/`LowCardinality` wrappers stripped), else undefined. */
export function integerSpec(chType: string | undefined): IntSpec | undefined {
  let t = (chType ?? '').trim();
  for (let m = /^(?:Nullable|LowCardinality)\((.*)\)$/.exec(t); m; m = /^(?:Nullable|LowCardinality)\((.*)\)$/.exec(t)) {
    t = m[1].trim();
  }
  const m = /^(U?)Int(8|16|32|64|128|256)$/.exec(t);
  return m ? { unsigned: m[1] === 'U', bits: Number(m[2]) } : undefined;
}

/** A whole-number literal that fits the type ("5", "-3"; no sign for unsigned; no decimals or exponent). */
export function isIntegerLiteral(v: string, spec: IntSpec): boolean {
  const t = v.trim();
  if (!/^-?\d{1,80}$/.test(t)) {
    return false;
  }
  const n = BigInt(t);
  const lo = spec.unsigned ? BigInt(0) : -(BigInt(1) << BigInt(spec.bits - 1));
  const hi = (BigInt(1) << BigInt(spec.unsigned ? spec.bits : spec.bits - 1)) - BigInt(1);
  return n >= lo && n <= hi;
}

/** Message for a value an integer field cannot hold, or null. */
export function integerValueError(v: string, spec: IntSpec): string | null {
  const t = v.trim();
  if (t === '' || isIntegerLiteral(t, spec)) {
    return null;
  }
  if (spec.unsigned && /^-\d+$/.test(t)) {
    return `"${t}" is negative; this field is unsigned`;
  }
  if (/^-?\d+$/.test(t)) {
    return `"${t}" is out of range for this field`;
  }
  return `"${t}" is not a whole number; this field is an integer`;
}
