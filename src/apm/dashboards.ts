/**
 * Grafana dashboards as APM sees them: the rule form's "Related dashboards" selector and the service
 * Dashboards tab (APM-OVR-02). A dashboard belongs to a service when it carries the tag
 * `service.name:<service>` (the same tag the rule form puts on rules).
 */
import { getBackendSrv } from '@grafana/runtime';

const SEARCH_API = '/api/search';
const SEARCH_LIMIT = 100;
const DASHBOARD_TYPE = 'dash-db';

export interface DashboardRef {
  uid: string;
  title: string;
  /** Path inside Grafana (with the sub path), as the search API returns it. */
  url: string;
  tags: string[];
  folder?: string;
}

/** Tag that links a dashboard to a service. */
export function serviceDashboardTag(service: string): string {
  return `service.name:${service}`;
}

/** Search API rows to refs; rows without a uid or title are dropped. */
export function toDashboardRefs(rows: Array<Record<string, unknown>>): DashboardRef[] {
  return rows
    .filter((r) => r.uid && r.title)
    .map((r) => ({
      uid: String(r.uid),
      title: String(r.title),
      url: String(r.url ?? `/d/${String(r.uid)}`),
      tags: Array.isArray(r.tags) ? r.tags.map(String) : [],
      folder: r.folderTitle ? String(r.folderTitle) : undefined,
    }));
}

/** Dashboards matching `query` (title), optionally only those with `tag`. */
export async function searchDashboards(query: string, tag?: string): Promise<DashboardRef[]> {
  const rows = await getBackendSrv().get<Array<Record<string, unknown>>>(SEARCH_API, {
    type: DASHBOARD_TYPE,
    query,
    limit: SEARCH_LIMIT,
    ...(tag ? { tag } : {}),
  });
  return toDashboardRefs(rows);
}
