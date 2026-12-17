/** Links to the Databases pages and the Discover hand-off of one query; every link keeps the search context. */
import { prefixRoute } from '../utils/utils.routing';
import { escapeKqlIdent } from '../sql/kql';
import { APM_ROUTE, APM_URL, RAW_KIND } from './constants';
import { ApmScope, discoverSpansUrl } from './handoff';
import { isCommandSystem } from './sql/dbStatement';

/** Keys of one query / list page that must not leak into the next page. */
const SCOPED_KEYS = [
  APM_URL.dbQuery,
  APM_URL.dbSystem,
  APM_URL.dbNamespace,
  APM_URL.dbSort,
  APM_URL.page,
  APM_URL.spanId,
];

/** Router state key: the list was opened because the query link was invalid. */
export const DB_QUERY_NOT_FOUND = 'dbQueryNotFound';

export interface DbTarget {
  pathname: string;
  search: string;
}

export function databasesLink(currentSearch: string): DbTarget {
  return { pathname: prefixRoute(`${APM_ROUTE}/databases`), search: withoutScoped(currentSearch).toString() };
}

/** The detail page of a query: the URL contract shared with the span flyout (`dbq`, `dbsys`). */
export function dbQueryLink(currentSearch: string, system: string, hash: string): DbTarget {
  const params = withoutScoped(currentSearch);
  params.set(APM_URL.dbQuery, hash);
  params.set(APM_URL.dbSystem, system);
  return { pathname: prefixRoute(`${APM_ROUTE}/databases/query`), search: params.toString() };
}

/** A trace, opened on the span that ran the query. */
export function dbTraceLink(currentSearch: string, traceId: string, spanId: string): DbTarget {
  const params = withoutScoped(currentSearch);
  params.set(APM_URL.spanId, spanId);
  return { pathname: prefixRoute(`${APM_ROUTE}/traces/${traceId}`), search: params.toString() };
}

/** What narrows a query's spans beyond its statement; both come from the query's own spans (DC-DB-02). */
export interface DbQueryScope {
  namespaces?: string[];
  spanNames?: string[];
}

/** Longest statement prefix the Discover filter matches on. */
const KQL_PREFIX_CHARS = 60;
/** The statement prefix ends before the first literal (quote, digit, parameter marker). */
const LITERAL_START = /['"\d$?]/;
/** More namespaces / span names than this are not listed (the filter stays readable). */
const MAX_KQL_VALUES = 8;

/**
 * KQL for the spans of one query. Discover cannot filter by the query hash, so the filter is
 * approximate: client spans of the system (and its namespace and span names), plus a statement
 * prefix up to the first literal with a wildcard (SQL), or the command and a wildcard for its
 * arguments (redis...). Another query that starts the same way can match too.
 */
export function dbQueryKql(system: string, statement: string, scope: DbQueryScope = {}): string {
  const parts = [
    `SpanKind:${RAW_KIND.client}`,
    `(SpanAttributes.db.system:${quoteKql(system)} or SpanAttributes.db.system.name:${quoteKql(system)})`,
    anyOf(['SpanAttributes.db.namespace', 'SpanAttributes.db.name'], scope.namespaces),
    anyOf(['SpanName'], scope.spanNames),
    statementKql(system, statement),
  ];
  return parts.filter(Boolean).join(' and ');
}

export function dbQueryDiscoverUrl(
  scope: ApmScope,
  system: string,
  statement: string,
  querySpans: DbQueryScope = {}
): string {
  const own = scope.search.trim();
  const kql = dbQueryKql(system, statement, querySpans);
  return discoverSpansUrl({ ...scope, search: own ? `(${own}) and ${kql}` : kql });
}

function statementKql(system: string, statement: string): string {
  const prefix = isCommandSystem(system) ? commandPrefix(statement) : sqlPrefix(statement);
  if (!prefix.text) {
    return '';
  }
  const value = escapeKqlIdent(prefix.text) + (prefix.open ? '*' : '');
  return `(SpanAttributes.db.query.text:${value} or SpanAttributes.db.statement:${value})`;
}

/** `HGET ?` is the command and any arguments (an empty key included); `PING` is the command alone. */
function commandPrefix(statement: string): { text: string; open: boolean } {
  const [command, ...args] = statement.trim().split(' ');
  return args.length > 0 ? { text: `${command} `, open: true } : { text: command, open: false };
}

/** The start of a SQL statement before its first literal, so every literal variant matches. */
function sqlPrefix(statement: string): { text: string; open: boolean } {
  const head = statement.trimStart().slice(0, KQL_PREFIX_CHARS);
  const literal = head.search(LITERAL_START);
  const cut = literal >= 0 ? head.slice(0, literal) : head;
  const complete = literal < 0 && head.length === statement.trimStart().length;
  return { text: cut, open: !complete };
}

function anyOf(fields: string[], values: string[] | undefined): string {
  if (!values || values.length === 0 || values.length > MAX_KQL_VALUES) {
    return '';
  }
  const alternatives = values.flatMap((v) => fields.map((f) => `${f}:${quoteKql(v)}`));
  return alternatives.length > 1 ? `(${alternatives.join(' or ')})` : alternatives[0];
}

function withoutScoped(currentSearch: string): URLSearchParams {
  const params = new URLSearchParams(currentSearch);
  SCOPED_KEYS.forEach((k) => params.delete(k));
  return params;
}

function quoteKql(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}
