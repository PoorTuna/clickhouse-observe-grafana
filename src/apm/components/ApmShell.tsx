/**
 * The chrome every APM page shares (feature 5): Observe's query bar (search, Add filter, query
 * menu, time controls), the filter pills, the APM tabs and the environment select. Pages render
 * inside it and read the compiled search context from ApmContext.
 *
 * APM reads raw spans through the traces data view named in the APM settings, so this shell makes
 * that view the active one: field discovery, autocomplete and KQL compile exactly as in Discover.
 */
import React, { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2, rangeUtil } from '@grafana/data';
import { Alert, Combobox, LoadingPlaceholder, RefreshPicker, Tab, TabsBar, useStyles2 } from '@grafana/ui';
import { useLocation, useNavigate } from 'react-router-dom';
import { DataViewContext, SourceConfigContext } from '../../components/App/App';
import { FieldsContext, useFieldDiscovery } from '../../components/FieldsContext';
import { FilterPills } from '../../components/FilterPills';
import { QueryBar, QueryTimeControls } from '../../components/QueryBar';
import { QueryProgress } from '../../components/QueryProgress/QueryProgress';
import { useAutocompleteSources } from '../../autocomplete/service';
import { buildFieldIndex } from '../../sql/fields';
import { buildFilterConditions, buildSearchClause } from '../../sql/queryBuilder';
import { tableKey } from '../../state/sharedSearch';
import { prefixRoute } from '../../utils/utils.routing';
import { DEFAULT_LOGS_QUERY_STATE } from '../../types';
import { ApmContext, ApmContextValue } from '../ApmContext';
import { AlertsMenu } from '../alerts/AlertsMenu';
import { HeaderMenu } from './HeaderMenu';
import { APM_ROUTE, APM_URL, ENVIRONMENT_ALL } from '../constants';
import { environmentCondition, environmentLabel, environmentsQuery } from '../contracts/environments';
import { useContract } from '../contracts/useContract';
import { ServiceGroupBar } from './ServiceGroupBar';
import { groupById, groupCondition } from '../serviceGroups';
import { resolveApmSettings, useApmSettings } from '../settings';
import { useApmSearch } from '../state/useApmSearch';
import { withVirtualFields } from '../virtualFields';

/** Top-level APM pages, in tab order. */
const SERVICE_GROUPS_TAB = 'service-groups';

export const APM_TABS = [
  { id: 'services', label: 'Services', icon: 'list-ul' },
  { id: 'traces', label: 'Traces', icon: 'gf-traces' },
  { id: 'dependencies', label: 'Dependencies', icon: 'sitemap' },
  { id: 'databases', label: 'Databases', icon: 'database' },
  { id: 'service-map', label: 'Service map', icon: 'share-alt' },
  { id: SERVICE_GROUPS_TAB, label: 'Service groups', icon: 'folder' },
] as const;

export function ApmShell({ children }: { children: React.ReactNode }) {
  const { views, activeView, setActiveViewId } = useContext(DataViewContext);
  const settings = useApmSettings();
  const { tracesView } = useMemo(() => resolveApmSettings(settings, views), [settings, views]);

  // APM reads through the traces view: make it the active one (once; a view picked elsewhere wins later).
  useEffect(() => {
    if (tracesView && activeView?.id !== tracesView.id) {
      setActiveViewId(tracesView.id);
    }
  }, [tracesView, activeView?.id, setActiveViewId]);

  if (!tracesView) {
    return <NoTracesView />;
  }
  if (activeView?.id !== tracesView.id) {
    return <LoadingPlaceholder text="Loading APM…" />;
  }
  return <ApmShellBody>{children}</ApmShellBody>;
}

/** Pages without a service on screen: the services, traces, dependencies and service map lists. */
const GLOBAL_PAGE = /\/apm\/(services|traces|dependencies|service-map)\/?$/;
const SEARCH_PLACEHOLDER = 'Filter spans with KQL  ·  ServiceName:checkout  ·  ResourceAttributes.service.version:3.2.0';
const SERVICE_SEARCH_PLACEHOLDER = 'Filter spans with KQL  ·  SpanName:"GET /api"  ·  ResourceAttributes.service.version:3.2.0';

function ApmShellBody({ children }: { children: React.ReactNode }) {
  const styles = useStyles2(getStyles);
  const config = useContext(SourceConfigContext);
  const { activeView } = useContext(DataViewContext);
  const settings = useApmSettings();
  const search = useApmSearch();
  const { timeRange } = search;
  // The Traces list shows an invalid query as its empty state (Kibana), not as an error bar.
  const { pathname } = useLocation();
  const onTracesList = /\/apm\/traces\/?$/.test(pathname);
  const onGlobalPage = GLOBAL_PAGE.test(pathname);
  // A service page is already scoped to one service: its example filters on other fields.
  const searchPlaceholder = /\/apm\/services\/[^/]+/.test(pathname) ? SERVICE_SEARCH_PLACEHOLDER : SEARCH_PLACEHOLDER;

  const discovery = useFieldDiscovery(config, timeRange, { textIndexes: false });
  const fields = useMemo(() => withVirtualFields(discovery.fields), [discovery.fields]);
  const fieldIndex = useMemo(() => buildFieldIndex(fields), [fields]);
  const fieldsContext = useMemo(() => ({ ...discovery, fields }), [discovery, fields]);
  const { loadValues, loadMapKeys } = useAutocompleteSources({
    config,
    query: { ...DEFAULT_LOGS_QUERY_STATE, search: search.search, filters: search.filters },
    timeRange,
    fieldIndex,
  });

  // Search + pills + environment, compiled once per change. A query that does not parse is shown
  // under the bar and leaves the pages on their last good conditions.
  const [invalidQuery, setInvalidQuery] = useState<string | null>(null);
  const group = groupById(settings.serviceGroups, search.get(APM_URL.serviceGroup));
  const compiled = useMemo(() => {
    try {
      const out = [...buildFilterConditions(search.filters, config, fieldIndex)];
      // The open service group scopes every page (inventory, map...) like one more search term.
      if (group) {
        out.unshift(groupCondition(group, config, fieldIndex));
      }
      if (search.search.trim()) {
        // Parenthesised: a top-level `a or b` compiles to `(a) OR (b)`, which must not bind to the
        // service / time conditions the contracts AND after it.
        out.unshift(`(${buildSearchClause(search.search, config, fieldIndex)})`);
      }
      const env = environmentCondition(search.environment);
      return { conditions: env ? [...out, env] : out, error: null };
    } catch (e) {
      return { conditions: null, error: e instanceof Error ? e.message : String(e) };
    }
  }, [search.search, search.filters, search.environment, group, config, fieldIndex]);
  const [lastGood, setLastGood] = useState<string[]>([]);
  useEffect(() => {
    if (compiled.conditions) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLastGood(compiled.conditions);
    }
  }, [compiled.conditions]);
  const queryError = invalidQuery ?? compiled.error;

  // One progress bar for every query the page runs.
  const [running, setRunning] = useState<Record<string, boolean>>({});
  const setLoading = useCallback((key: string, loading: boolean) => {
    setRunning((prev) => (prev[key] === loading ? prev : { ...prev, [key]: loading }));
  }, []);
  const anyLoading = Object.values(running).some(Boolean);

  const [refreshNonce, setRefreshNonce] = useState(0);
  const [refreshInterval, setRefreshInterval] = useState<string>(RefreshPicker.offOption.value ?? '');
  useEffect(() => {
    if (!refreshInterval || refreshInterval === RefreshPicker.offOption.value) {
      return undefined;
    }
    const t = window.setInterval(() => setRefreshNonce((n) => n + 1), rangeUtil.intervalToMs(refreshInterval));
    return () => window.clearInterval(t);
  }, [refreshInterval]);

  const database = config.database;
  const envs = useContract(environmentsQuery(database), config.datasourceUid, timeRange, refreshNonce);
  const pinTable = tableKey(config.database, config.logsTable);

  const value: ApmContextValue = useMemo(
    () => ({
      view: activeView!,
      config,
      database,
      search,
      fieldIndex,
      conditions: compiled.conditions ?? lastGood,
      queryError,
      refreshNonce,
      setLoading,
    }),
    [activeView, config, database, search, fieldIndex, compiled.conditions, lastGood, queryError, refreshNonce, setLoading]
  );

  return (
    <div className={styles.page} data-testid="apm-page">
      <QueryProgress active={anyLoading} variant="bar" />
      <FieldsContext.Provider value={fieldsContext}>
        <QueryBar
          hideDataViewPicker
          placeholder={searchPlaceholder}
          search={search.search}
          filters={search.filters}
          timeRange={timeRange}
          dataViewId={activeView?.id}
          pinTable={pinTable}
          loadValues={loadValues}
          loadMapKeys={loadMapKeys}
          onSearch={search.setSearch}
          onInvalidQuery={setInvalidQuery}
          onFiltersChange={search.setFilters}
          onAddFilter={(pill) => search.addFilters([pill])}
          onClearAll={() => {
            setInvalidQuery(null);
            search.clearQuery();
          }}
          onLoadQuery={(loaded) => {
            search.setSearch(loaded.query);
            if (loaded.filters) {
              search.setFilters(loaded.filters);
            }
            if (loaded.timeRange) {
              search.setTimeRange(loaded.timeRange);
            }
          }}
          time={
            <QueryTimeControls
              timeRange={timeRange}
              onTimeChange={search.setTimeRange}
              onRefresh={() => setRefreshNonce((n) => n + 1)}
              refreshInterval={refreshInterval}
              onIntervalChanged={setRefreshInterval}
              loading={anyLoading}
            />
          }
          data-testid="apm-query-bar"
        />
      </FieldsContext.Provider>
      <FilterPills filters={search.filters} onChange={search.setFilters} loadValues={loadValues} pinTable={pinTable} />
      {queryError && !onTracesList && (
        <Alert severity="error" title="The query could not be parsed">
          {queryError}
        </Alert>
      )}
      {/* ServiceGroupBar reads useApm(): it needs the provider (rendered bare, it failed the whole plugin load). */}
      <ApmContext.Provider value={value}>
        <ServiceGroupBar />
      </ApmContext.Provider>
      <div className={styles.navRow}>
        <ApmTabs />
        <div className={styles.env}>
          {/* In the flow of the tab row: a slow query's chip never covers the tabs or controls. */}
          <QueryProgress active={anyLoading} variant="inline" />
          <span className={styles.envLabel}>Environment</span>
          <Combobox
            aria-label="Environment"
            width={24}
            value={search.environment}
            loading={envs.loading}
            options={(envs.data ?? [search.environment]).map((e) => ({ value: e, label: environmentLabel(e) }))}
            // With a default environment configured, "All" must be explicit in the URL or the default would win again.
            onChange={(o) =>
              search.setApm({
                [APM_URL.environment]: o.value === ENVIRONMENT_ALL && !settings.defaultEnvironment ? undefined : o.value,
              })
            }
          />
          {/* Header Alerts menu on the global pages (APM-GLOBAL-02); service pages have their own. */}
          {onGlobalPage && (
            <ApmContext.Provider value={value}>
              <AlertsMenu service="" environment={search.environment} transactionType="" />
              <HeaderMenu />
            </ApmContext.Provider>
          )}
        </div>
      </div>
      <ApmContext.Provider value={value}>{children}</ApmContext.Provider>
    </div>
  );
}

/** Tabs for the top-level pages; a tab click keeps the search context (query string). */
/** The tab bar scrolls sideways on narrow screens instead of widening the page. */
const SCROLLING_TABS = css`
  max-width: 100%;
  min-width: 0;
  overflow-x: auto;
`;

function ApmTabs() {
  const location = useLocation();
  const navigate = useNavigate();
  const current = location.pathname.split(`/${APM_ROUTE}/`)[1]?.split('/')[0] ?? 'services';
  return (
    <TabsBar className={SCROLLING_TABS}>
      {APM_TABS.map((t) => (
        <Tab
          key={t.id}
          label={t.label}
          icon={t.icon}
          active={current === t.id}
          onChangeTab={() => navigate({ pathname: prefixRoute(`${APM_ROUTE}/${t.id}`), search: tabSearch(t.id, location.search) })}
        />
      ))}
    </TabsBar>
  );
}

/** A tab click keeps the search context; the groups list drops the open group (Kibana). */
function tabSearch(tab: string, search: string): string {
  if (tab !== SERVICE_GROUPS_TAB) {
    return search;
  }
  const params = new URLSearchParams(search);
  params.delete(APM_URL.serviceGroup);
  return params.toString();
}

function NoTracesView() {
  const styles = useStyles2(getStyles);
  return (
    <div className={styles.page}>
      <Alert severity="info" title="APM needs a data view on the traces table">
        Create a shared data view on the OpenTelemetry exporter&apos;s <code>otel_traces</code> table (the
        &ldquo;Traces (OTel)&rdquo; preset), or pick one under APM on the Configuration page.
      </Alert>
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  page: css`
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    width: 100%;
    gap: ${theme.spacing(1)};
    padding: ${theme.spacing(2)};
  `,
  navRow: css`
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    /* Narrow screens: the environment select wraps above the tabs instead of squeezing them. */
    flex-wrap: wrap-reverse;
    gap: ${theme.spacing(2)};
    border-bottom: 1px solid ${theme.colors.border.weak};
  `,
  env: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
    padding-bottom: ${theme.spacing(0.5)};
  `,
  envLabel: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
});
