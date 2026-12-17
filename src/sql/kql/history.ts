/**
 * Recent KQL searches, offered at the end of the autocomplete list like Kibana's "recent searches"
 * (observed on 9.5.6: newest first, de-duplicated, matched by a case-insensitive substring of the
 * whole typed query, all of them on an empty bar). Stored in localStorage; every access is guarded
 * because storage can be blocked.
 */

const KEY = 'poortuna-observe.kql.recent';
const MAX_STORED = 50;
/** How many matching entries one list shows. */
export const MAX_RECENT_SHOWN = 10;

export function loadRecentQueries(): string[] {
  try {
    const raw = window.localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((q): q is string => typeof q === 'string' && q !== '') : [];
  } catch {
    return [];
  }
}

/** Remember a submitted query (moves an existing identical one to the front). */
export function rememberQuery(query: string): void {
  const q = query.trim();
  if (!q) {
    return;
  }
  try {
    const next = [q, ...loadRecentQueries().filter((x) => x !== q)].slice(0, MAX_STORED);
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // storage unavailable: history is a convenience only
  }
}

/** Recent queries to offer for the text typed so far (never the query itself). */
export function matchRecentQueries(typed: string, recent: string[] = loadRecentQueries()): string[] {
  const t = typed.trim().toLowerCase();
  return recent.filter((q) => q !== typed.trim() && q.toLowerCase().includes(t)).slice(0, MAX_RECENT_SHOWN);
}
