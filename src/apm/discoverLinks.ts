/**
 * Discover -> APM links for a log row (APM-LOGS-06/09): the trace page (with the span selected) and
 * the service page. Pure; the row flyout shows them only when APM is configured and the row has ids.
 */
import { PLUGIN_BASE_URL } from '../constants';
import { APM_ROUTE, APM_URL } from './constants';
import { isTraceId } from './contracts/trace';

/** The trace window around the log line: spans start before the log and finish after it. */
export const APM_LINK_PAD_MS = 5 * 60 * 1000;

export interface LogRowIds {
  traceId?: string;
  spanId?: string;
  service?: string;
  /** Epoch ms of the log line. */
  timestampMs?: number;
}

export interface ApmRowLinks {
  trace?: string;
  service?: string;
}

export function apmLinksForRow(ids: LogRowIds): ApmRowLinks {
  const range = rangeParams(ids.timestampMs);
  const links: ApmRowLinks = {};
  if (ids.traceId && isTraceId(ids.traceId)) {
    const params = new URLSearchParams(range);
    if (ids.spanId) {
      params.set(APM_URL.spanId, ids.spanId);
    }
    links.trace = withQuery(`${PLUGIN_BASE_URL}/${APM_ROUTE}/traces/${ids.traceId}`, params);
  }
  if (ids.service) {
    links.service = withQuery(
      `${PLUGIN_BASE_URL}/${APM_ROUTE}/services/${encodeURIComponent(ids.service)}`,
      new URLSearchParams(range)
    );
  }
  return links;
}

function rangeParams(timestampMs: number | undefined): URLSearchParams {
  const params = new URLSearchParams();
  if (timestampMs !== undefined && Number.isFinite(timestampMs)) {
    params.set('from', String(Math.round(timestampMs - APM_LINK_PAD_MS)));
    params.set('to', String(Math.round(timestampMs + APM_LINK_PAD_MS)));
  }
  return params;
}

function withQuery(path: string, params: URLSearchParams): string {
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}
