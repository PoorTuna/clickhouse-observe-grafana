/** Links between the dependency pages and to service overviews; every link keeps the search context. */
import { prefixRoute } from '../../utils/utils.routing';
import { APM_ROUTE, APM_URL } from '../constants';

export type DependencyTab = 'overview' | 'operations' | 'operation';

/** Keys that belong to one dependency / operation and must not leak into another one. */
const SCOPED_KEYS = [APM_URL.dependency, APM_URL.spanName, APM_URL.sampleIndex, APM_URL.flyoutTab, APM_URL.spanId, APM_URL.latencyRange];

export interface DependencyTarget {
  pathname: string;
  search: string;
}

/** The inventory (no dependency selected). */
export function inventoryLink(currentSearch: string): DependencyTarget {
  return { pathname: prefixRoute(`${APM_ROUTE}/dependencies`), search: withParams(currentSearch, {}) };
}

/** A dependency page; `operation` is the span name of the operation tab's detail. */
export function dependencyLink(currentSearch: string, tab: DependencyTab, name: string, operation?: string): DependencyTarget {
  return {
    pathname: prefixRoute(`${APM_ROUTE}/dependencies/${tab}`),
    search: withParams(currentSearch, {
      [APM_URL.dependency]: name,
      ...(operation === undefined ? {} : { [APM_URL.spanName]: operation }),
    }),
  };
}

/** The overview of an instrumented service. */
export function serviceLink(currentSearch: string, service: string): DependencyTarget {
  return {
    pathname: prefixRoute(`${APM_ROUTE}/services/${encodeURIComponent(service)}/overview`),
    search: withParams(currentSearch, {}),
  };
}

function withParams(currentSearch: string, set: Record<string, string>): string {
  const params = new URLSearchParams(currentSearch);
  SCOPED_KEYS.forEach((k) => params.delete(k));
  Object.entries(set).forEach(([k, v]) => params.set(k, v));
  return params.toString();
}
