/**
 * Log pattern filters of the Logs tab (APM-LOGS-04): include / exclude a pattern from a row action.
 * They live in the URL (`lpat`) as JSON `[[pattern, exclude]]`, so a shared link keeps them.
 */
export interface PatternFilter {
  pattern: string;
  exclude: boolean;
}

/** URL value to filters; anything that does not parse is no filters. */
export function parsePatternFilters(raw: string | null | undefined): PatternFilter[] {
  if (!raw) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter((e): e is [string, unknown] => Array.isArray(e) && typeof e[0] === 'string' && e[0] !== '')
      .map(([pattern, exclude]) => ({ pattern, exclude: exclude === true }));
  } catch {
    return [];
  }
}

/** Filters to the URL value; none = undefined (the key is dropped). */
export function serializePatternFilters(filters: PatternFilter[]): string | undefined {
  return filters.length === 0 ? undefined : JSON.stringify(filters.map((f) => [f.pattern, f.exclude]));
}

/** Adds a filter; the same pattern replaces its earlier one (include <-> exclude). */
export function withPatternFilter(filters: PatternFilter[], next: PatternFilter): PatternFilter[] {
  return [...filters.filter((f) => f.pattern !== next.pattern), next];
}

export function withoutPatternFilter(filters: PatternFilter[], pattern: string): PatternFilter[] {
  return filters.filter((f) => f.pattern !== pattern);
}
