/**
 * What every APM page gets from the shell (components/ApmShell.tsx): the traces view, the shared
 * search context and the WHERE conditions compiled from it.
 */
import { createContext, useContext } from 'react';
import { FieldIndex } from '../sql/fields';
import { DataView, SourceConfig } from '../types';
import { ApmSearch } from './state/useApmSearch';

export interface ApmContextValue {
  /** The data view on the traces table (raw spans). */
  view: DataView;
  /** Its runtime config (prune column, row id...), as Discover uses it. */
  config: SourceConfig;
  /** Database of the exporter tables (traces, logs and metrics share it). */
  database: string;
  search: ApmSearch;
  /** The traces view's discovered fields, for compiling KQL outside the search bar (service groups). */
  fieldIndex: FieldIndex;
  /**
   * Conditions from the search bar, filter pills and environment select, without the time range.
   * Raw-span column names; resource-only conditions also fit the spanmetrics tables (sql/source.ts).
   */
  conditions: string[];
  /** Parse error of the search bar's query, null when it parses (pages then run on the last good conditions). */
  queryError: string | null;
  /** Bumped by the Refresh button and the auto-refresh interval. */
  refreshNonce: number;
  /** Pages report their running queries here; the shell draws one progress bar for all of them. */
  setLoading: (key: string, loading: boolean) => void;
}

export const ApmContext = createContext<ApmContextValue | null>(null);

export function useApm(): ApmContextValue {
  const ctx = useContext(ApmContext);
  if (!ctx) {
    throw new Error('useApm() outside ApmShell');
  }
  return ctx;
}
