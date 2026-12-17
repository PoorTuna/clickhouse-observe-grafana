/** Deployment markers (feature 18) for a service's charts: version changes in the range. */
import { useMemo } from 'react';
import { useApm } from '../ApmContext';
import { deploymentsQuery } from '../contracts/deployments';
import { useContract } from '../contracts/useContract';
import { ApmAnnotation } from './ApmChart';

export function useDeployments(service: string): ApmAnnotation[] {
  const { config, database, search, refreshNonce } = useApm();
  const query = useMemo(() => deploymentsQuery({ database, service }), [database, service]);
  const { data } = useContract(query, config.datasourceUid, search.timeRange, refreshNonce);
  return useMemo(() => (data ?? []).map((d) => ({ time: d.time, text: d.version })), [data]);
}
