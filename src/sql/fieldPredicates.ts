/**
 * Per-field predicate shapes shared by the KQL compiler (kql/toSql.ts) and filter pills
 * (queryBuilder.ts buildFilterClause), so both read a field kind the same way. Every `expr`
 * arrives already quoted (quoteIdentifier) and every value already escaped by the caller.
 *
 *  - a whole JSON column (`jsonContainer`) is present when it holds any path; its text is never
 *    empty (`{}`), and it has no single value to compare;
 *  - a JSON array path is present when it has an element, and matches a value when any element does
 *    (`arr = 'x'` itself fails in ClickHouse), its text is never empty either (`[]`);
 *  - a JSON path is NULL where missing, so presence is NULL-safe (`NOT NULL` is NULL, not true);
 *  - a dynamic JSON path read as a typed subcolumn (`a.b.:Int64`, see jsonPaths.ts) is NULL on rows
 *    whose value has another type than the sampled one, and `typed = 'abc'` throws. Scalar filters
 *    therefore read the bare path as text (`toString(a.b)`), which keeps every row's value; the
 *    typed form stays for GROUP BY / aggregates (where Dynamic is refused) and for arrays;
 *  - a path read bare because its values have several types or hold lists of objects (`dynamic`)
 *    compares as text too: `path = 'x'` throws as soon as one row holds a list. A list or object is
 *    compared with its JSON, which is what the grid shows.
 */
import type { ResolvedField } from './fields';
import { IntSpec, isIntegerLiteral } from './fieldModel';
import { stripTypedSubcolumn, hasScalarTypedSubcolumn } from './jsonPaths';

export type PredicateField =
  | Pick<ResolvedField, 'kind' | 'array' | 'dynamic' | 'jsonContainer'> & Partial<Pick<ResolvedField, 'integer'>>
  | null
  | undefined;

/** The expression scalar filters read: the bare path of a typed scalar JSON subcolumn, else `expr`. */
function filterExpr(expr: string, f: PredicateField): string {
  return f?.kind === 'json' && !f.array && hasScalarTypedSubcolumn(expr) ? stripTypedSubcolumn(expr) : expr;
}

/** Whether filters on this field compare its text rather than its typed value. */
export function comparesAsText(expr: string, f: PredicateField): boolean {
  return f?.dynamic === true || filterExpr(expr, f) !== expr;
}

/** `field:*` / "exists". */
export function existsPredicate(expr: string, f: PredicateField): string {
  if (f?.jsonContainer) {
    return `notEmpty(JSONAllPaths(${expr}))`;
  }
  if (f?.array) {
    return `notEmpty(${expr})`;
  }
  if (f?.kind === 'json') {
    return `notEmpty(ifNull(toString(${filterExpr(expr, f)}), ''))`;
  }
  return `notEmpty(toString(${expr}))`;
}

/** "does not exist" — the exact complement of existsPredicate (never NULL). */
export function missingPredicate(expr: string, f: PredicateField): string {
  if (f?.jsonContainer) {
    return `empty(JSONAllPaths(${expr}))`;
  }
  if (f?.array) {
    return `empty(${expr})`;
  }
  if (f?.kind === 'json') {
    return `empty(ifNull(toString(${filterExpr(expr, f)}), ''))`;
  }
  return `empty(toString(${expr}))`;
}

/** Left side of an ILIKE: a JSON path can be numeric / boolean, which ILIKE refuses. */
export function likeLhs(expr: string, f: PredicateField): string {
  return f?.kind === 'json' ? `toString(${filterExpr(expr, f)})` : expr;
}

/** Left side of `= 'v'` / `IN (...)`: the text of a typed scalar JSON subcolumn, else `expr`. */
export function equalsLhs(expr: string, f: PredicateField): string {
  return comparesAsText(expr, f) ? `toString(${filterExpr(expr, f)})` : expr;
}

/** A value as JSON text, spelled like `JSON.stringify` (ClickHouse writes `/` as `\/`); never NULL. */
function jsonText(expr: string): string {
  return `replaceAll(ifNull(toJSONString(${expr}), ''), '\\\\/', '/')`;
}

const looksLikeJson = (v: string) => /^\s*[[{]/.test(v);

/**
 * The field equals one of `values` (unquoted; `quote` makes the literals). For an array path: any
 * element does, or the whole list. Undefined when a plain `=` / `IN` is right.
 */
export function listPredicate(
  expr: string,
  f: PredicateField,
  values: string[],
  quote: (v: string) => string
): string | undefined {
  const json = values.filter(looksLikeJson);
  if (!f?.array && !(f?.dynamic && json.length > 0)) {
    return undefined;
  }
  const parts = f.array
    ? values.map((v) => anyElementPredicate(expr, quote(v), false))
    : [`${equalsLhs(expr, f)} IN (${values.map(quote).join(', ')})`];
  if (json.length > 0) {
    parts.push(`${jsonText(filterExpr(expr, f))} IN (${json.map(quote).join(', ')})`);
  }
  return f.array && parts.length === 1 ? parts[0] : `(${parts.join(' OR ')})`;
}

/** The expression `IS NULL` tests (the bare path: a typed subcolumn is NULL for other types too). */
export function nullLhs(expr: string, f: PredicateField): string {
  return filterExpr(expr, f);
}

/** Numeric reading of a Map value / JSON path: NULL when missing or not a number (never 0). */
export function numericLhs(expr: string, f: PredicateField): string {
  return `toFloat64OrNull(toString(${filterExpr(expr, f)}))`;
}

/** Any element of an array path matches: `toString(x) = 'v'`, or ILIKE for a LIKE pattern. */
export function anyElementPredicate(arrayExpr: string, quotedValue: string, like: boolean): string {
  return `arrayExists(x -> toString(x) ${like ? 'ILIKE' : '='} ${quotedValue}, ${arrayExpr})`;
}

const NUMBER_LITERAL_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** The integer spec when `f` is compared by value (not as text), else undefined. */
export function integerCompareSpec(expr: string, f: PredicateField): IntSpec | undefined {
  return f?.integer && !f.array && !comparesAsText(expr, f) ? f.integer : undefined;
}

/**
 * `expr` equals one of `values` on an integer field. Whole numbers that fit stay `expr IN ('5')`;
 * a decimal ("1.5"), out-of-range or signed-for-unsigned number is compared as `toFloat64(expr) IN
 * (1.5)` (never a float string against the integer column, which ClickHouse refuses to parse); a
 * non-number matches nothing. Undefined when every value is a plain whole number (the caller's
 * ordinary `=` / `IN` is right).
 */
export function integerEqualsPredicate(expr: string, spec: IntSpec, values: string[]): string | undefined {
  const ints: string[] = [];
  const floats: string[] = [];
  for (const raw of values) {
    const v = raw.trim();
    if (isIntegerLiteral(v, spec)) {
      ints.push(v);
    } else if (NUMBER_LITERAL_RE.test(v) && Number.isFinite(Number(v))) {
      floats.push(String(Number(v)));
    }
  }
  if (ints.length === values.length) {
    return undefined;
  }
  const parts = [
    ints.length > 0 ? `${expr} IN (${ints.map((v) => `'${v}'`).join(', ')})` : '',
    floats.length > 0 ? `toFloat64(${expr}) IN (${floats.join(', ')})` : '',
  ].filter(Boolean);
  return parts.length === 0 ? '0' : parts.length === 1 ? parts[0] : `(${parts.join(' OR ')})`;
}
