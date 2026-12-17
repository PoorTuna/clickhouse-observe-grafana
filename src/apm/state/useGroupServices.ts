/**
 * The services a group query selects, over the last 24 hours (Kibana: "Displayed service counts
 * reflect the last 24 hours"). Used by the group cards and the flyout's live preview.
 */
import { useMemo } from 'react';
import { rangeUtil, TimeRange } from '@grafana/data';
import { useApm } from '../ApmContext';
import { ContractState, useContract } from '../contracts/useContract';
import { ServiceRow, serviceInventoryQuery } from '../contracts/inventory';
import { groupCondition, groupQueryError } from '../serviceGroups';

const RANGE_FROM = 'now-24h';
const RANGE_SECONDS = 24 * 3600;

export interface GroupServices extends ContractState<ServiceRow[]> {
  /** Parse error of the query, null when valid. */
  queryError: string | null;
}

/** Runs only for a query that compiles; the page's search bar and environment do not apply. */
export function useGroupServices(query: string): GroupServices {
  const { config, database, fieldIndex, refreshNonce } = useApm();
  const range = useMemo<TimeRange>(() => rangeUtil.convertRawToRange({ from: RANGE_FROM, to: 'now' }), []);
  const queryError = groupQueryError(query, config, fieldIndex);
  const contract = useMemo(
    () =>
      queryError
        ? null
        : serviceInventoryQuery({
            database,
            tracesTable: config.logsTable,
            conditions: [groupCondition({ query }, config, fieldIndex)],
            rangeSeconds: RANGE_SECONDS,
          }),
    [queryError, query, config, database, fieldIndex]
  );
  const state = useContract(contract, config.datasourceUid, range, refreshNonce);
  return { ...state, queryError };
}
