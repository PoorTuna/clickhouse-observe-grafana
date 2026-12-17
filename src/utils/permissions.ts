/**
 * Minimal RBAC gate for actions that write dashboards (e.g. "Add to dashboard").
 * No permission-checking existed anywhere in this plugin before — this is the first one.
 */
import { config } from '@grafana/runtime';

// Saving dashboards is NOT gated here by org role: a Viewer can have Editor permission on a
// dashboard or folder. Use data/saveAccess (Grafana's search with permission=Edit) instead.

/** True when the user may create alert rules (`alert.rules:create`, else Editor or above). */
export function canCreateAlertRules(): boolean {
  const user = config.bootData?.user;
  if (!user) {
    return false;
  }
  const perms = (user as unknown as { permissions?: Record<string, boolean> }).permissions;
  if (perms && 'alert.rules:create' in perms) {
    return Boolean(perms['alert.rules:create']);
  }
  return user.orgRole !== 'Viewer' && user.orgRole !== '';
}

/** True when the user may read dashboards (`dashboards:read`; every signed-in user otherwise). */
export function canViewDashboards(): boolean {
  const user = config.bootData?.user;
  if (!user) {
    return false;
  }
  const perms = (user as unknown as { permissions?: Record<string, boolean> }).permissions;
  return perms && 'dashboards:read' in perms ? Boolean(perms['dashboards:read']) : true;
}
