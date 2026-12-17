/** In-app links out of the waterfall (View error, dependency, transaction). Keep the search context. */
import { prefixRoute } from '../../../utils/utils.routing';
import { APM_ROUTE, APM_URL } from '../../constants';

export function withParam(search: string, key: string, value: string): string {
  const params = new URLSearchParams(search);
  params.set(key, value);
  return params.toString();
}

/** The service's Errors tab scoped to a trace and span (APM-WATERFALL-05 "View error"). */
export function viewErrorLink(service: string, traceId: string, spanId: string, search: string) {
  return {
    pathname: prefixRoute(`${APM_ROUTE}/services/${encodeURIComponent(service)}/errors`),
    search: withParam(withParam(search, APM_URL.traceId, traceId), APM_URL.spanId, spanId),
  };
}
