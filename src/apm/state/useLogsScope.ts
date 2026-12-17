/**
 * The APM logs data view and the shared search compiled for it (APM-LOGS-01/03). The shell compiles
 * the search for the traces view; logs need their own compile: the KQL against the logs view's
 * columns, and only the pills that exist on both tables (service, resource, trace / span ids).
 */
import { useContext, useMemo } from 'react';
import { DataViewContext } from '../../components/App/App';
import { buildFilterConditions, buildSearchClause } from '../../sql/queryBuilder';
import { DataView } from '../../types';
import { useApm } from '../ApmContext';
import { environmentCondition } from '../contracts/environments';
import { LogRoles, sharedWithLogs } from '../contracts/logs';
import { logRolesOf, resolveApmSettings, useApmSettings } from '../settings';

export interface LogsScopeState {
  /** Null = no logs data view: logs features are hidden (APM-LOGS-01). */
  view: DataView | null;
  conditions: string[];
  roles: LogRoles;
  /** The search did not compile for the logs view (shown as a note; the search is then not applied). */
  searchError: string | null;
  /** Pills left out because their field is not on the logs table. */
  droppedPills: number;
}

export function useLogsScope(): LogsScopeState {
  const { views } = useContext(DataViewContext);
  const settings = useApmSettings();
  const { search } = useApm();
  const roles = useMemo(() => logRolesOf(settings), [settings]);
  const view = useMemo(() => resolveApmSettings(settings, views).logsView, [settings, views]);
  return useMemo(() => {
    if (!view) {
      return { view: null, roles, conditions: [], searchError: null, droppedPills: 0 };
    }
    const pills = search.filters.filter((f) => sharedWithLogs(f.field, view, roles));
    const conditions = buildFilterConditions(pills, view);
    let searchError: string | null = null;
    if (search.search.trim()) {
      try {
        conditions.unshift(`(${buildSearchClause(search.search, view)})`);
      } catch (e) {
        searchError = e instanceof Error ? e.message : String(e);
      }
    }
    const env = environmentCondition(search.environment);
    return {
      view,
      roles,
      conditions: env ? [...conditions, env] : conditions,
      searchError,
      droppedPills: search.filters.length - pills.length,
    };
  }, [view, roles, search.filters, search.search, search.environment]);
}
