/**
 * Baseline deviation per service for the current scope, loaded once per page (inventory Health column,
 * service map rings). Empty while loading or when the query fails: the badges are just not drawn.
 */
import { baselineQuery } from '../contracts/baseline';
import { useContract } from '../contracts/useContract';
import { useApm } from '../ApmContext';
import { ServiceHealth } from './model';

const NO_HEALTH: ReadonlyMap<string, ServiceHealth> = new Map();

export function useBaseline(enabled = true): ReadonlyMap<string, ServiceHealth> {
  const { config, database, conditions, search, refreshNonce } = useApm();
  const query = useContract(
    enabled ? baselineQuery({ database, tracesTable: config.logsTable, conditions }) : null,
    config.datasourceUid,
    search.timeRange,
    refreshNonce
  );
  return query.data ?? NO_HEALTH;
}
