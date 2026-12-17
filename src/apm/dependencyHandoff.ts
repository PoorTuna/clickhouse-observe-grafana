/**
 * Dependency -> Discover hand-off. A destination is derived from several span attributes
 * (sql/dependency.ts), so the KQL matches the same attributes: the destination's spans are the
 * client / producer spans with any of them equal to the name.
 */
import { RAW_KIND } from './constants';
import { ApmScope, discoverSpansUrl } from './handoff';

const ATTR_PREFIX = 'SpanAttributes.';
const SIMPLE_ATTRS = ['db.system', 'db.system.name', 'peer.service', 'upstream_cluster', 'server.address'];

/** KQL for the exit spans of one destination (`postgresql`, `kafka/orders`, `host:443`). */
export function dependencyKql(name: string, spanName?: string): string {
  const q = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const alternatives = SIMPLE_ATTRS.map((a) => `${ATTR_PREFIX}${a}:${q(name)}`);
  const slash = name.indexOf('/');
  if (slash > 0) {
    alternatives.push(
      `(${ATTR_PREFIX}messaging.system:${q(name.slice(0, slash))} and ${ATTR_PREFIX}messaging.destination.name:${q(name.slice(slash + 1))})`
    );
  }
  const colon = name.lastIndexOf(':');
  if (colon > 0 && /^\d+$/.test(name.slice(colon + 1))) {
    alternatives.push(`(${ATTR_PREFIX}server.address:${q(name.slice(0, colon))} and ${ATTR_PREFIX}server.port:${q(name.slice(colon + 1))})`);
  }
  const kinds = `SpanKind:(${RAW_KIND.client} or ${RAW_KIND.producer})`;
  const span = spanName ? ` and SpanName:${q(spanName)}` : '';
  return `${kinds} and (${alternatives.join(' or ')})${span}`;
}

/** Discover on the destination's exit spans, keeping the page's own search and pills. */
export function dependencyDiscoverUrl(scope: ApmScope, name: string, spanName?: string): string {
  const own = scope.search.trim();
  const kql = dependencyKql(name, spanName);
  return discoverSpansUrl({ ...scope, search: own ? `(${own}) and ${kql}` : kql });
}
