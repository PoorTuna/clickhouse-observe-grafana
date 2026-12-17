/** Where a map node's and edge's popover links lead (service overview, dependency detail, Discover, focus). */
import { TimeRange } from '@grafana/data';
import { DataView, FilterPill } from '../../types';
import { prefixRoute } from '../../utils/utils.routing';
import { APM_ROUTE, APM_URL, RAW_KIND } from '../constants';
import { dependencyKql } from '../dependencyHandoff';
import { discoverSpansUrl } from '../handoff';
import { MapLinks } from './flow/model';
import { GraphEdge, GraphNode, ServiceGraph } from './graph';

export interface UrlContext {
  /** Current query string: every link keeps the shared search context. */
  search: string;
  view: DataView;
  query: string;
  filters: FilterPill[];
  timeRange: TimeRange;
}

export function nodeUrls(graph: ServiceGraph, ctx: UrlContext): (node: GraphNode) => MapLinks {
  return (node) => ({
    details: detailsUrl(node, ctx.search),
    discover: discoverUrl(node, graph, ctx),
    focus: focusUrl(node.name, ctx.search),
  });
}

/**
 * An edge: the exit spans of the calling service that name the edge's target (the destination
 * attributes the map derives it from: server address, peer service, db / messaging system...).
 * A two-way edge covers both directions.
 */
export function edgeDiscoverUrl(edge: GraphEdge, graph: ServiceGraph, ctx: UrlContext): string {
  const forward = callsKql(nameOf(graph, edge.source), targetNames(graph, edge.target));
  const reverse = edge.bidirectional ? callsKql(nameOf(graph, edge.target), [nameOf(graph, edge.source)]) : '';
  return queryUrl(reverse ? `(${forward}) or (${reverse})` : forward, ctx);
}

export function serviceUrl(service: string, search: string): string {
  return `${prefixRoute(`${APM_ROUTE}/services/${encodeURIComponent(service)}/overview`)}?${keep(search).toString()}`;
}

/** The service's Alerts tab. */
export function alertsUrl(service: string, search: string): string {
  return `${prefixRoute(`${APM_ROUTE}/services/${encodeURIComponent(service)}/alerts`)}?${keep(search).toString()}`;
}

export function dependencyUrl(dependency: string, search: string): string {
  const params = keep(search);
  params.set(APM_URL.dependency, dependency);
  return `${prefixRoute(`${APM_ROUTE}/dependencies/overview`)}?${params.toString()}`;
}

export function focusUrl(name: string, search: string): string {
  const params = keep(search);
  params.set(APM_URL.mapFocus, name);
  return `${prefixRoute(`${APM_ROUTE}/service-map`)}?${params.toString()}`;
}

/** Group nodes have no overview page: the link is empty and the popover hides the button. */
function detailsUrl(node: GraphNode, search: string): string {
  if (node.kind === 'group') {
    return '';
  }
  return node.kind === 'service' ? serviceUrl(node.name, search) : dependencyUrl(node.name, search);
}

/** A service: its spans. A dependency or group: the client spans of the services that call it. */
function discoverUrl(node: GraphNode, graph: ServiceGraph, ctx: UrlContext): string {
  if (node.kind === 'service') {
    return discoverSpansUrl({
      view: ctx.view,
      search: ctx.query,
      filters: ctx.filters,
      timeRange: ctx.timeRange,
      service: node.name,
    });
  }
  const callers = [...new Set(graph.edges.filter((e) => e.target === node.id).map((e) => nameOf(graph, e.source)))];
  return clientSpansUrl(callers, ctx);
}

function clientSpansUrl(callers: string[], ctx: UrlContext): string {
  return queryUrl(`ServiceName:(${quoted(callers)}) and SpanKind:${RAW_KIND.client}`, ctx);
}

/** The exit spans `caller` made to any of `targets`. */
function callsKql(caller: string, targets: string[]): string {
  const to = targets.map((t) => `(${dependencyKql(t)})`).join(' or ');
  return `ServiceName:(${quoted([caller])}) and (${to})`;
}

/** A group node stands for several dependencies: its members are the targets. */
function targetNames(graph: ServiceGraph, id: string): string[] {
  const node = graph.nodes.find((n) => n.id === id);
  return node?.kind === 'group' && node.members?.length ? node.members : [node?.name ?? id];
}

function quoted(names: string[]): string {
  return names.map((c) => `"${c.replace(/[\\"]/g, '\\$&')}"`).join(' or ');
}

function queryUrl(kql: string, ctx: UrlContext): string {
  const query = ctx.query.trim();
  return discoverSpansUrl({
    view: ctx.view,
    filters: ctx.filters,
    timeRange: ctx.timeRange,
    search: query ? `(${query}) and ${kql}` : kql,
  });
}

function nameOf(graph: ServiceGraph, id: string): string {
  return graph.nodes.find((n) => n.id === id)?.name ?? id;
}

function keep(search: string): URLSearchParams {
  const params = new URLSearchParams(search);
  // Focus and hops belong to the map page; other pages must not inherit them.
  params.delete(APM_URL.mapFocus);
  params.delete(APM_URL.mapHops);
  return params;
}
