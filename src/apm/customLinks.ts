/**
 * Custom links (Kibana "Custom links", APM-LIC-09/10): admin-defined URL templates shown in the
 * Investigate menu. `{{service.name}}`-style placeholders are filled from the open transaction or
 * span and URL-encoded; an unknown placeholder becomes empty. Links may carry filters that decide
 * where they appear. Stored in the APM settings (jsonData.apm.customLinks).
 */

export const LINK_FIELDS = ['service.name', 'service.environment', 'transaction.type', 'transaction.name'] as const;
export type LinkFilterField = (typeof LINK_FIELDS)[number];

/** Placeholders a template may use (the filter fields plus the trace and span ids). */
export const LINK_VARIABLES = [...LINK_FIELDS, 'trace.id', 'span.id'] as const;

export const MAX_LINK_FILTERS = LINK_FIELDS.length;

export interface CustomLinkFilter {
  key: LinkFilterField;
  value: string;
}

export interface CustomLink {
  id: string;
  label: string;
  /** http(s) URL with `{{field}}` placeholders. */
  url: string;
  /** All must match (AND); empty = shown everywhere. */
  filters: CustomLinkFilter[];
}

/** What the open transaction or span provides, keyed by placeholder name; missing = empty. */
export type LinkContext = Partial<Record<(typeof LINK_VARIABLES)[number], string>>;

export interface ResolvedLink {
  id: string;
  label: string;
  href: string;
}

const PLACEHOLDER = /\{\{\s*([\w.]+)\s*\}\}/g;
const SAFE_URL = /^https?:\/\//i;

/** The template with each placeholder replaced by its URL-encoded value ('' when unknown or unset). */
export function resolveTemplate(template: string, context: LinkContext): string {
  return template.replace(PLACEHOLDER, (_m, name: string) => encodeURIComponent((context as Record<string, string | undefined>)[name] ?? ''));
}

/** True when every filter equals the context's value for its field; a link without filters always applies. */
export function linkApplies(link: CustomLink, context: LinkContext): boolean {
  return link.filters.every((f) => f.value === (context[f.key] ?? ''));
}

/** The links to show for a context, resolved. Only http(s) targets are offered (never `javascript:`). */
export function customLinksFor(links: CustomLink[] | undefined, context: LinkContext): ResolvedLink[] {
  return (links ?? [])
    .filter((l) => linkApplies(l, context))
    .map((l) => ({ id: l.id, label: l.label, href: resolveTemplate(l.url, context) }))
    .filter((l) => SAFE_URL.test(l.href));
}

/** Why a link cannot be saved, null when valid. */
export function customLinkError(link: Pick<CustomLink, 'label' | 'url'>): string | null {
  if (!link.label.trim()) {
    return 'A label is required';
  }
  if (!link.url.trim()) {
    return 'A URL is required';
  }
  return SAFE_URL.test(link.url.trim()) ? null : 'The URL must start with http:// or https://';
}

/** Placeholders in a template that are not supported (they resolve to empty). */
export function unknownVariables(template: string): string[] {
  const known: readonly string[] = LINK_VARIABLES;
  return Array.from(template.matchAll(PLACEHOLDER), (m) => m[1]).filter((n) => !known.includes(n));
}

export function newLinkId(now: number = Date.now()): string {
  return `cl_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

/** Example values for the settings preview, like Kibana's sample transaction. */
export const SAMPLE_LINK_CONTEXT: Required<LinkContext> = {
  'service.name': 'checkout',
  'service.environment': 'production',
  'transaction.type': 'request',
  'transaction.name': 'GET /api/orders/{id}',
  'trace.id': '4bf92f3577b34da6a3ce929d0e0e4736',
  'span.id': '00f067aa0ba902b7',
};

/** The sample the preview resolves against: the example values, overridden by the link's own filters. */
export function previewContext(filters: CustomLinkFilter[]): Required<LinkContext> {
  return filters.reduce((ctx, f) => (f.value ? { ...ctx, [f.key]: f.value } : ctx), { ...SAMPLE_LINK_CONTEXT });
}
