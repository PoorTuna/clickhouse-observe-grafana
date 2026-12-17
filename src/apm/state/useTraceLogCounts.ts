/**
 * Log counts of one trace (APM-LOGS-07/09): total, errors and logs per span, for the "Logs (N)"
 * badge of the trace card and the log glyph / "Logs (n)" button of a span. Null view = no logs
 * source: the result stays undefined and hosts show no badge.
 */
import { useApm } from '../ApmContext';
import { TraceLogCounts, traceLogCountsQuery } from '../contracts/logs';
import { ContractState, useContract } from '../contracts/useContract';
import { useLogsScope } from './useLogsScope';
import { traceLogsRange } from '../components/TraceLogs';

export function useTraceLogCounts(traceId: string | undefined, start: number, end: number): ContractState<TraceLogCounts> {
  const { refreshNonce } = useApm();
  const { view, roles } = useLogsScope();
  const query = view && traceId ? traceLogCountsQuery(view, traceId, roles) : null;
  return useContract(query, view?.datasourceUid ?? '', traceLogsRange(start, end), refreshNonce);
}
