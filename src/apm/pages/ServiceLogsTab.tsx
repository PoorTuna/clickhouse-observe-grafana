/**
 * Service Logs tab (feature 20; docs/spec/apm/logs.md APM-LOGS-02..04, 08): the service's logs in
 * the APM time range and search, as a volume histogram by normalised level plus either the log
 * events (Grafana's Logs panel) or log patterns. "Open in Discover" carries the same scope to the
 * logs data view for everything else (columns, field stats, saved searches).
 */
import React, { useEffect, useMemo, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { locationService } from '@grafana/runtime';
import { Alert, Badge, Button, Combobox, Tooltip, useStyles2 } from '@grafana/ui';
import { makeFilter } from '../../sql/filters';
import { buildAppPageUrl } from '../../state/sharedSearch';
import { DataView } from '../../types';
import { useApm } from '../ApmContext';
import { LogVolumeChart } from '../components/LogVolumeChart';
import { LogsPanel } from '../components/LogsPanel';
import { PatternFlyout, PatternsTable } from '../components/LogPatterns';
import { APM_URL } from '../constants';
import {
  LOG_EVENTS_LIMIT,
  LogPattern,
  logEventsQuery,
  logPatternsQuery,
  LogsScope,
  logVolumeQuery,
  patternCondition,
  patternLiteral,
  PATTERN_SAMPLE_ROWS,
  sharedWithLogs,
} from '../contracts/logs';
import { useContract } from '../contracts/useContract';
import { bucketSeconds, CHART_BUCKETS, rangeSecondsOf } from '../sql/buckets';
import { useLogsScope } from '../state/useLogsScope';
import { parsePatternFilters, PatternFilter, serializePatternFilters, withoutPatternFilter, withPatternFilter } from '../logPatternFilters';
import { srOnly } from '../../components/a11y/dialog';

type LogsMode = 'events' | 'patterns';

const MODE_SELECT_ID = 'apm-logs-mode';
const MODES: Array<{ value: LogsMode; label: string }> = [
  { value: 'events', label: 'Log events' },
  { value: 'patterns', label: 'Log patterns' },
];
const EVENTS_HEIGHT = 560;
export function ServiceLogsTab({ service }: { service: string }) {
  const styles = useStyles2(getStyles);
  const { config, search, refreshNonce, setLoading } = useApm();
  const logs = useLogsScope();
  const mode: LogsMode = search.get(APM_URL.logMode) === 'patterns' ? 'patterns' : 'events';
  const { timeRange } = search;
  const bucket = bucketSeconds(rangeSecondsOf(timeRange), CHART_BUCKETS);
  // Pattern filters (row actions) narrow volume, events and patterns alike; they are kept in the URL.
  const patternFilters = useMemo(() => parsePatternFilters(search.get(APM_URL.logPatterns)), [search]);
  const setPatternFilters = (next: PatternFilter[]) => search.setApm({ [APM_URL.logPatterns]: serializePatternFilters(next) });
  const [detail, setDetail] = useState<LogPattern | undefined>();
  const onFilter = (pattern: string, exclude: boolean) =>
    setPatternFilters(withPatternFilter(patternFilters, { pattern, exclude }));
  const view = logs.view;
  const conditions = view
    ? [...logs.conditions, ...patternFilters.map((f) => patternCondition(view, f.pattern, f.exclude))]
    : logs.conditions;
  const scope: LogsScope | null = view ? { view, conditions, service, roles: logs.roles } : null;
  const uid = logs.view?.datasourceUid ?? config.datasourceUid;

  const volume = useContract(scope ? logVolumeQuery(scope, bucket) : null, uid, timeRange, refreshNonce);
  const events = useContract(scope && mode === 'events' ? logEventsQuery(scope) : null, uid, timeRange, refreshNonce);
  const range = { from: timeRange.from.valueOf(), to: timeRange.to.valueOf() };
  // A big range is sampled (30%); the volume counts say how big it is, so patterns wait for them.
  const sampled = (volume.data ?? []).reduce((n, p) => n + p.count, 0) > PATTERN_SAMPLE_ROWS;
  const patterns = useContract(
    scope && mode === 'patterns' && volume.data ? logPatternsQuery(scope, range, sampled) : null,
    uid,
    timeRange,
    refreshNonce
  );

  const loading = volume.loading || events.loading || patterns.loading;
  useEffect(() => setLoading('logs', loading), [loading, setLoading]);
  useEffect(() => () => setLoading('logs', false), [setLoading]);

  if (!view) {
    return (
      <Alert severity="info" title="No logs data view">
        APM shows logs from a data view on the collector&apos;s logs table. Pick one under Configuration &gt; APM, or
        add a logs pipeline to the collector.
      </Alert>
    );
  }
  const error = volume.error ?? events.error ?? patterns.error;
  const onDiscover = () => locationService.push(discoverLogsUrl(view, service, search));
  return (
    <div className={styles.page} data-testid="apm-service-logs">
      <div className={styles.toolbar}>
        {/* Combobox takes no aria-label (dropped silently): a hidden label names it. */}
        <label htmlFor={MODE_SELECT_ID} className={srOnly}>
          Logs mode
        </label>
        <Combobox
          id={MODE_SELECT_ID}
          width={20}
          value={mode}
          options={MODES}
          onChange={(o) => search.setApm({ [APM_URL.logMode]: o.value === 'events' ? undefined : o.value })}
        />
        <Button size="sm" variant="secondary" icon="compass" onClick={onDiscover}>
          Open in Discover
        </Button>
        {patternFilters.map((f) => (
          <Badge
            key={f.pattern}
            color={f.exclude ? 'orange' : 'blue'}
            text={`${f.exclude ? 'NOT pattern' : 'Pattern'}: ${f.pattern.slice(0, 40)}`}
            icon="times"
            onClick={() => setPatternFilters(withoutPatternFilter(patternFilters, f.pattern))}
          />
        ))}
        <ScopeNotes searchError={logs.searchError} droppedPills={logs.droppedPills} />
      </div>
      {error && (
        <Alert severity="error" title="Logs could not be loaded">
          {error}
        </Alert>
      )}
      <LogVolumeChart points={volume.data} loading={volume.loading} bucketSeconds={bucket} />
      {mode === 'events' ? (
        <EventsView events={events.data} loading={events.loading} service={service} />
      ) : (
        <PatternsTable
          patterns={patterns.data}
          loading={patterns.loading || volume.loading}
          sampled={sampled}
          onFilter={onFilter}
          onDetails={setDetail}
        />
      )}
      {detail && scope && (
        <PatternFlyout
          pattern={detail}
          scope={scope}
          onClose={() => setDetail(undefined)}
          onDiscover={(p) => locationService.push(discoverLogsUrl(view, service, search, patternLiteral(p.pattern)))}
        />
      )}
    </div>
  );
}

function EventsView({
  events,
  loading,
  service,
}: {
  events?: Parameters<typeof LogsPanel>[0]['events'];
  loading: boolean;
  service: string;
}) {
  const styles = useStyles2(getStyles);
  const { search } = useApm();
  if (events && events.length === 0) {
    return <div className={styles.empty}>{`No logs for ${service} match this search and time range.`}</div>;
  }
  return (
    <div className={loading ? styles.stale : undefined}>
      {events && events.length === LOG_EVENTS_LIMIT && (
        <div className={styles.note}>{`Newest ${LOG_EVENTS_LIMIT} log events. Open in Discover for all of them.`}</div>
      )}
      <LogsPanel events={events ?? []} timeRange={search.timeRange} order="desc" height={EVENTS_HEIGHT} />
    </div>
  );
}

function ScopeNotes({ searchError, droppedPills }: { searchError: string | null; droppedPills: number }) {
  const styles = useStyles2(getStyles);
  const notes = [
    searchError ? 'The search uses fields the logs table does not have, so it is not applied to logs.' : '',
    droppedPills > 0 ? `${droppedPills} filter${droppedPills > 1 ? 's' : ''} on span fields not applied to logs.` : '',
  ].filter(Boolean);
  if (notes.length === 0) {
    return null;
  }
  return (
    <Tooltip content={notes.join(' ')}>
      <span className={styles.warn}>{notes.length === 1 ? notes[0] : `${notes.length} search notes`}</span>
    </Tooltip>
  );
}

/** Discover on the logs view with the service pill plus the search and the pills that fit logs. */
export function discoverLogsUrl(
  view: DataView,
  service: string,
  search: ReturnType<typeof useApm>['search'],
  bodyContains?: string
): string {
  const filters = [
    ...search.filters.filter((f) => sharedWithLogs(f.field, view)),
    makeFilter(view.columns.serviceName, service, '='),
    ...(bodyContains ? [makeFilter(view.columns.body, bodyContains, 'contains')] : []),
  ];
  return buildAppPageUrl('logs', {
    search: search.search,
    filters,
    timeRange: search.timeRange,
    viewId: view.id,
    columns: [],
  });
}

const getStyles = (theme: GrafanaTheme2) => ({
  page: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(2)};
  `,
  toolbar: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
  `,
  warn: css`
    color: ${theme.colors.warning.text};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  note: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    margin-bottom: ${theme.spacing(0.5)};
  `,
  stale: css`
    opacity: 0.6;
    transition: opacity 0.2s;
  `,
  empty: css`
    padding: ${theme.spacing(4)};
    text-align: center;
    color: ${theme.colors.text.secondary};
  `,
});
