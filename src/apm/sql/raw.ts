/**
 * Raw span (otel_traces) SQL fragments shared by every RAW contract (DC-SHARED re-based,
 * docs/spec/apm/rebase/global-inventory.md and service-overview.md).
 */
import { RAW_KIND, RAW_STATUS_ERROR, RES_ATTR } from '../constants';
import { quoteString } from '../../sql/queryBuilder';

/**
 * A transaction: a root span, or a SERVER / CONSUMER span (Kibana's processor.event=transaction).
 * Roots of other kinds (browser, load generator, consumers linked instead of parented) are about
 * 19% of transactions in the lab and only visible here, never in spanmetrics.
 */
export const RAW_TRANSACTION = `(ParentSpanId = '' OR SpanKind IN (${quoteString(RAW_KIND.server)}, ${quoteString(RAW_KIND.consumer)}))`;

/** Root spans that are not SERVER / CONSUMER: the part of the transactions spanmetrics cannot see. */
export const RAW_NON_SM_ROOT = `(ParentSpanId = '' AND SpanKind NOT IN (${quoteString(RAW_KIND.server)}, ${quoteString(RAW_KIND.consumer)}))`;

/**
 * A failed span. Status Error only, the same rule spanmetrics applies (`status.code`), so numbers do
 * not jump when a filter moves a panel from SM to raw. HTTP 5xx with status Unset (seen in the lab)
 * stays a success on both sources.
 */
export const RAW_FAILED = `StatusCode = ${quoteString(RAW_STATUS_ERROR)}`;

/** Span duration in milliseconds (Duration is nanoseconds). */
export const RAW_DURATION_MS = 'Duration / 1e6';

/**
 * Transaction type (DC-SHARED: 'request' for HTTP / RPC servers, 'messaging' for consumers, else
 * 'unknown'). Both old and new semconv spellings occur in one deployment, so every key is read.
 */
export const RAW_TRANSACTION_TYPE = `multiIf(
    SpanKind = ${quoteString(RAW_KIND.consumer)}, 'messaging',
    ${anyAttr(['http.request.method', 'http.method', 'rpc.system', 'rpc.system.name'])} != '', 'request',
    'unknown')`;

/** Service environment from the resource, '' when the app sets none. */
export const RAW_ENVIRONMENT = firstResourceAttr(RES_ATTR.environment);

/** The first non-empty value of several resource attributes (new semconv name first). */
export function firstResourceAttr(keys: readonly string[]): string {
  if (keys.length === 1) {
    return `ResourceAttributes[${quoteString(keys[0])}]`;
  }
  return `coalesce(${keys.map((k) => `nullIf(ResourceAttributes[${quoteString(k)}], '')`).join(', ')}, '')`;
}

/** The first non-empty value of several span attributes. */
function anyAttr(keys: string[]): string {
  return `coalesce(${keys.map((k) => `nullIf(SpanAttributes[${quoteString(k)}], '')`).join(', ')}, '')`;
}
