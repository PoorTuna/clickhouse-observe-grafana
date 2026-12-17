/**
 * The Metrics / Infrastructure tabs' shared state (APM-MET-02, 05): instances and split from the
 * URL, the query scope for the panels, the catalog and the instance options.
 */
import { useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import { DataViewContext } from '../../components/App/App';
import { useApm } from '../ApmContext';
import { APM_URL, SM_FLUSH_SECONDS } from '../constants';
import {
  CatalogEntry,
  catalogQuery,
  InstanceOption,
  instancesQuery,
  metricConditions,
  splitInstances,
} from '../contracts/metrics';
import { useContract } from '../contracts/useContract';
import { bucketSeconds, CHART_BUCKETS, rangeSecondsOf } from '../sql/buckets';
import { MAX_SELECTED_INSTANCES, MetricsScope } from '../sql/metrics';
import { dispatch, Dispatch } from './dispatch';
import { MetricsHandoffScope } from './handoff';

/** Export interval of the SDKs (APM-MET-03): a finer bucket would show gaps between exports. */
export const EXPORT_INTERVAL_SECONDS = SM_FLUSH_SECONDS;
/** An instance is "ended" when its last point is older than this many export intervals behind the newest. */
export const ENDED_AFTER_EXPORTS = 3;
const SPLIT_VALUE = 'inst';
const INSTANCE_SEPARATOR = ',';
const MAX_INSTANCE_LENGTH = 200;

export interface MetricsState {
  service: string;
  /** Scope for panels (instances = selection, or the top instances when split). */
  scope: MetricsScope;
  /** Scope without the instance filter (the instances table, options, catalog). */
  allInstances: MetricsScope;
  bucket: number;
  selected: string[];
  split: boolean;
  setSelected: (v: string[]) => void;
  setSplit: (v: boolean) => void;
  catalog: CatalogEntry[] | undefined;
  catalogLoading: boolean;
  catalogError: string | undefined;
  dispatch: Dispatch | undefined;
  options: InstanceOption[] | undefined;
  handoff: MetricsHandoffScope;
}

export function useMetricsScope(service: string): MetricsState {
  const { config, database, conditions, search, refreshNonce, setLoading } = useApm();
  const { views } = useContext(DataViewContext);
  const { timeRange } = search;
  const bucket = Math.max(bucketSeconds(rangeSecondsOf(timeRange), CHART_BUCKETS), EXPORT_INTERVAL_SECONDS);
  const selected = useMemo(() => parseInstances(search.get(APM_URL.instances) ?? search.get(APM_URL.instance)), [search]);
  const split = search.get(APM_URL.split) === SPLIT_VALUE;
  const fits = useMemo(() => metricConditions(conditions), [conditions]);
  const allInstances: MetricsScope = useMemo(
    () => ({ database, service, conditions: fits, instances: [], bucketSeconds: bucket, split: false }),
    [database, service, fits, bucket]
  );

  const catalogRes = useContract(catalogQuery(allInstances), config.datasourceUid, timeRange, refreshNonce);
  const optionsRes = useContract(instancesQuery(allInstances), config.datasourceUid, timeRange, refreshNonce);
  const loading = catalogRes.loading || optionsRes.loading;
  useEffect(() => setLoading(`metrics-${service}`, loading), [loading, service, setLoading]);
  useEffect(() => () => setLoading(`metrics-${service}`, false), [service, setLoading]);

  const scope: MetricsScope = useMemo(
    () => ({ ...allInstances, split, instances: split ? splitInstances(selected, optionsRes.data ?? []) : selected }),
    [allInstances, split, selected, optionsRes.data]
  );
  const written = useRef('');
  useEffect(() => {
    written.current = selected.join(INSTANCE_SEPARATOR);
  }, [selected]);
  const setSelected = useCallback(
    (v: string[]) => {
      const next = v.slice(0, MAX_SELECTED_INSTANCES).join(INSTANCE_SEPARATOR);
      // The select reports one pick twice in a row: the repeat must not push a duplicate history
      // entry (Back would stay on the same URL). `written` follows the URL after every change.
      if (next === written.current) {
        return;
      }
      written.current = next;
      search.setApm({ [APM_URL.instance]: undefined, [APM_URL.instances]: next || undefined });
    },
    [search]
  );
  const setSplit = useCallback((v: boolean) => search.setApm({ [APM_URL.split]: v ? SPLIT_VALUE : undefined }), [search]);
  const handoff: MetricsHandoffScope = useMemo(
    () => ({ views, service, search: search.search, filters: search.filters, timeRange }),
    [views, service, search.search, search.filters, timeRange]
  );
  const dispatched = useMemo(() => (catalogRes.data ? dispatch(catalogRes.data) : undefined), [catalogRes.data]);
  return {
    service,
    scope,
    allInstances,
    bucket,
    selected,
    split,
    setSelected,
    setSplit,
    catalog: catalogRes.data,
    catalogLoading: catalogRes.loading,
    catalogError: catalogRes.error,
    dispatch: dispatched,
    options: optionsRes.data,
    handoff,
  };
}

/** `inst` URL value -> instances (validated: at most 20, each at most 200 characters). */
export function parseInstances(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }
  return raw
    .split(INSTANCE_SEPARATOR)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.length <= MAX_INSTANCE_LENGTH)
    .slice(0, MAX_SELECTED_INSTANCES);
}
