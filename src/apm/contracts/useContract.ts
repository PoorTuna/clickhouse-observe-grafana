/**
 * Runs one APM contract: SQL from a contract builder, rows through `runQueryRows` (so Observe's
 * diagnostics drawer, tracing and abort-on-unmount cover APM), mapped by the contract.
 *
 * A contract is data, not a component (APM build plan, Code style): `build(state) -> ContractQuery`.
 * Components never build SQL.
 */
import { useEffect, useState } from 'react';
import { TimeRange } from '@grafana/data';
import { runQueryRows } from '../../data/runQuery';
import { errMsg } from '../../errMsg';
import { SpanSource } from '../sql/source';

export type Row = Record<string, unknown>;

export interface ContractQuery<T> {
  /** Spec id, e.g. 'DC-INV-01'; used as the request refId in diagnostics. */
  id: string;
  /** The source the request was built for (shown in the panel's info tooltip). */
  source: SpanSource;
  sql: string;
  map: (rows: Row[]) => T;
}

export interface ContractState<T> {
  data: T | undefined;
  loading: boolean;
  error: string | undefined;
  source: SpanSource | undefined;
}

/**
 * True until the first answer (data or error): a query that has not started yet (waiting for another one,
 * or the first render) counts, so a panel says "Loading" rather than "No data". Display only: the shell's
 * progress chip keeps reading `loading`, which a query that never runs never sets.
 */
export function pending(s: Pick<ContractState<unknown>, 'loading' | 'data' | 'error'>): boolean {
  return s.loading || (s.data === undefined && s.error === undefined);
}

/**
 * Runs `query` whenever its SQL, the range's raw bounds or the refresh nonce change; null = nothing to run yet. While a new
 * request runs the previous data stays (Observe shows stale data dimmed, never an empty pane).
 */
export function useContract<T>(
  query: ContractQuery<T> | null,
  datasourceUid: string,
  timeRange: TimeRange,
  refreshNonce = 0
): ContractState<T> {
  const [state, setState] = useState<ContractState<T>>({ data: undefined, loading: false, error: undefined, source: undefined });
  const sql = query?.sql;
  // The raw bounds ('now-24h' or absolute ms) identify the range: any URL change re-resolves a relative
  // range to a new "now", which must not re-run the query (a refresh does, through the nonce).
  const from = String(timeRange.raw.from.valueOf());
  const to = String(timeRange.raw.to.valueOf());
  useEffect(() => {
    if (!query || !datasourceUid) {
      // A request aborted because the query went away (a gated page) must not stay "loading" forever.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setState((s) => (s.loading ? { ...s, loading: false } : s));
      return undefined;
    }
    const abort = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState((s) => ({ ...s, loading: true, error: undefined }));
    runQueryRows({ datasourceUid, sql: query.sql, timeRange, op: 'apm', refId: query.id, signal: abort.signal })
      .then((rows) => {
        if (!abort.signal.aborted) {
          setState({ data: query.map(rows), loading: false, error: undefined, source: query.source });
        }
      })
      .catch((e) => {
        if (!abort.signal.aborted) {
          setState((s) => ({ ...s, loading: false, error: errMsg(e) }));
        }
      });
    return () => abort.abort();
    // The SQL text and the range identify the request; `query` is rebuilt every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sql, datasourceUid, from, to, refreshNonce]);
  return state;
}
