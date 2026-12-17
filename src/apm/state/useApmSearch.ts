/**
 * The APM pages' search context: the same URL keys as Discover and Visualize (q, filters, from, to,
 * ds; decision D7) plus APM's own (env, type, txn, cmp, ...). Every write is one history entry, like
 * Visualize, so Back undoes the last filter or range change.
 */
import { useCallback, useContext, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { TimeRange } from '@grafana/data';
import { decodeLogsState, encodeLogsState } from '../../data/urlState';
import { addFilterPill } from '../../sql/filters';
import { FilterPill } from '../../types';
import { DefaultTimeRangeContext, resolveDefaultTimeRange } from '../../utils/defaultTimeRange';
import { useTimeZoneSettings } from '../../utils/timeZone';
import { APM_URL, ENVIRONMENT_ALL } from '../constants';
import { effectiveEnvironment, useApmSettings } from '../settings';

export type ApmUrlKey = (typeof APM_URL)[keyof typeof APM_URL];

export interface ApmSearch {
  search: string;
  filters: FilterPill[];
  timeRange: TimeRange;
  /** ENVIRONMENT_ALL, ENVIRONMENT_NOT_DEFINED or an environment name. */
  environment: string;
  /** Raw APM-only URL value (undefined when absent). */
  get: (key: ApmUrlKey) => string | undefined;
  setSearch: (q: string) => void;
  setFilters: (filters: FilterPill[]) => void;
  addFilters: (pills: FilterPill[]) => void;
  setTimeRange: (range: TimeRange) => void;
  /** Sets (or with undefined, removes) APM-only keys in one history entry. */
  setApm: (values: Partial<Record<ApmUrlKey, string | undefined>>) => void;
  /** Query menu "Clear all": search and filters. */
  clearQuery: () => void;
  /** The current URL query string, for links that keep the context. */
  params: URLSearchParams;
}

export function useApmSearch(): ApmSearch {
  const [params, setParams] = useSearchParams();
  const defaultTime = useContext(DefaultTimeRangeContext);
  const settings = useApmSettings();
  // Relative ranges (now/d) resolve in the chosen zone: re-decode when it changes.
  const tz = useTimeZoneSettings();
  const key = params.toString();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const decoded = useMemo(() => decodeLogsState(new URLSearchParams(key)), [key, tz]);
  const search = decoded.search ?? '';
  const filters = useMemo(() => decoded.filters ?? [], [decoded]);
  const timeRange = useMemo(() => decoded.timeRange ?? resolveDefaultTimeRange(defaultTime), [decoded, defaultTime]);

  const update = useCallback(
    (edit: (sp: URLSearchParams) => void) => {
      setParams(
        (prev) => {
          const sp = new URLSearchParams(prev);
          edit(sp);
          return sp;
        },
        { replace: false }
      );
    },
    [setParams]
  );

  const setFilters = useCallback(
    (next: FilterPill[]) =>
      update((sp) => {
        const enc = encodeLogsState({ search: '', filters: next, columns: [], timeRange }).get('filters');
        setOrDelete(sp, 'filters', enc ?? undefined);
      }),
    [update, timeRange]
  );

  // One stable object per URL state: a new object every render rebuilt every table's columns, which
  // remounted their cells (an open row Actions menu closed at once) and re-ran memoised work.
  return useMemo(() => ({
    search,
    filters,
    timeRange,
    environment: effectiveEnvironment(params.get(APM_URL.environment), settings, ENVIRONMENT_ALL),
    get: (k) => params.get(k) ?? undefined,
    setSearch: (q) => update((sp) => setOrDelete(sp, 'q', q.trim() ? q : undefined)),
    setFilters,
    addFilters: (pills) => setFilters(pills.reduce(addFilterPill, filters)),
    setTimeRange: (r) =>
      update((sp) => {
        const enc = encodeLogsState({ search: '', filters: [], columns: [], timeRange: r });
        sp.set('from', enc.get('from') ?? '');
        sp.set('to', enc.get('to') ?? '');
      }),
    setApm: (values) =>
      update((sp) => {
        for (const [k, v] of Object.entries(values)) {
          setOrDelete(sp, k, v);
        }
      }),
    clearQuery: () =>
      update((sp) => {
        sp.delete('q');
        sp.delete('filters');
      }),
    params,
  }), [search, filters, timeRange, params, settings, update, setFilters]);
}

function setOrDelete(sp: URLSearchParams, key: string, value: string | undefined): void {
  if (value === undefined || value === '') {
    sp.delete(key);
  } else {
    sp.set(key, value);
  }
}
