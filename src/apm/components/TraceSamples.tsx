/**
 * Trace sample card (APM-TXN-08..10, APM-WATERFALL-01): pager over the group's samples (0-based
 * `sample` URL key), the sample's summary line, links to the full trace and Discover, and the
 * Timeline (TraceWaterfall) / Metadata / Logs tabs. The waterfall is not requested until a sample
 * exists.
 */
import React, { useState } from 'react';
import { css } from '@emotion/css';
import { dateTimeFormatTimeAgo, GrafanaTheme2 } from '@grafana/data';
import { locationService } from '@grafana/runtime';
import { Badge, Button, Drawer, IconButton, Tab, TabsBar, useStyles2 } from '@grafana/ui';
import { Link } from 'react-router-dom';
import { prefixRoute } from '../../utils/utils.routing';
import { makeFilter } from '../../sql/filters';
import { useApm } from '../ApmContext';
import { APM_ROUTE, APM_URL } from '../constants';
import { groupMetadata, SampleDetail, sampleDetailQuery, SAMPLE_LIMIT, TraceSample } from '../contracts/transaction';
import { useContract } from '../contracts/useContract';
import { formatDuration, NOT_AVAILABLE } from '../format';
import { ApmScope, discoverSpansUrl } from '../handoff';
import { useLogsScope } from '../state/useLogsScope';
import { useTraceLogCounts } from '../state/useTraceLogCounts';
import { InvestigateMenu } from './InvestigateMenu';
import { TraceLogs } from './TraceLogs';
import { TraceWaterfall } from './TraceWaterfall';
import { pluralize } from './waterfall/spanInfo';

export const SAMPLE_TABS = [
  { id: 'timeline', label: 'Timeline' },
  { id: 'metadata', label: 'Metadata' },
  { id: 'logs', label: 'Logs' },
] as const;

const HTTP_STATUS_KEYS = ['http.response.status_code', 'http.status_code'];
const HTTP_METHOD_KEYS = ['http.request.method', 'http.method'];
const HTTP_URL_KEYS = ['url.full', 'http.url', 'url.path', 'http.target'];
const USER_AGENT_KEY = 'user_agent.original';

interface Props {
  samples: TraceSample[] | undefined;
  loading: boolean;
  /** 0-based index into `samples`. */
  index: number;
  scope: ApmScope;
  /** True when the range selection left no sample. */
  filtered: boolean;
}

export function TraceSamples({ samples, loading, index, scope, filtered }: Props) {
  const styles = useStyles2(getStyles);
  const { config, database, search, refreshNonce } = useApm();
  const total = samples?.length ?? 0;
  const at = Math.min(Math.max(0, index), Math.max(0, total - 1));
  const sample = samples?.[at];

  const detail = useContract(
    sample ? sampleDetailQuery({ database, tracesTable: config.logsTable, traceId: sample.traceId, spanId: sample.spanId, timestamp: sample.timestamp }) : null,
    config.datasourceUid,
    search.timeRange,
    refreshNonce
  );
  const logsView = useLogsScope().view;
  const logWindow = sampleWindow(sample, detail.data ?? undefined);
  const logCounts = useTraceLogCounts(sample?.traceId, logWindow.start, logWindow.end).data;
  const tabs = SAMPLE_TABS.filter((t) => t.id !== 'logs' || logsView);
  const tab = (tabs.find((t) => t.id === search.get(APM_URL.sampleTab)) ?? tabs[0]).id;
  const go = (i: number) => search.setApm({ [APM_URL.sampleIndex]: i === 0 ? undefined : String(i), [APM_URL.spanId]: undefined });
  const info = detail.data ?? undefined;
  const [fullTrace, setFullTrace] = useState(false);
  const [fullSpanId, setFullSpanId] = useState<string | undefined>(undefined);

  if (samples && total === 0) {
    return (
      <div className={styles.panel} data-testid="apm-trace-sample">
        <h3 className={styles.title}>Trace sample</h3>
        <div className={styles.empty}>{filtered ? 'No trace samples in the selected latency range' : 'No trace samples in this time range'}</div>
      </div>
    );
  }

  return (
    <div className={styles.panel} data-testid="apm-trace-sample">
      <div className={styles.header}>
        <h3 className={styles.title}>Trace sample</h3>
        <div className={styles.pager}>
          <IconButton name="angle-double-left" tooltip="First page" disabled={at === 0} onClick={() => go(0)} />
          <IconButton name="angle-left" tooltip="Previous page" disabled={at === 0} onClick={() => go(at - 1)} />
          <span className={styles.counter} data-testid="apm-sample-counter">
            {total === 0 ? NOT_AVAILABLE : `${at + 1} of ${total}`}
            {total >= SAMPLE_LIMIT ? '+' : ''}
          </span>
          <IconButton name="angle-right" tooltip="Next page" disabled={at >= total - 1} onClick={() => go(at + 1)} />
          <IconButton name="angle-double-right" tooltip="Last page" disabled={at >= total - 1} onClick={() => go(total - 1)} />
        </div>
        <div className={styles.actions}>
          {sample ? (
            <>
              <Button size="sm" variant="secondary" icon="sitemap" onClick={() => setFullTrace(true)} data-testid="apm-view-full-trace">
                View full trace
              </Button>
              <Button
                size="sm"
                variant="secondary"
                icon="compass"
                onClick={() => locationService.push(discoverSpansUrl(traceScope(scope, sample.traceId)))}
              >
                Open full trace in Discover
              </Button>
              <InvestigateMenu
                traceId={sample.traceId}
                resource={info?.resource}
                service={scope.service}
                start={logWindow.start}
                end={logWindow.end}
              />
            </>
          ) : (
            <Button size="sm" variant="secondary" icon="sitemap" disabled>
              View full trace
            </Button>
          )}
        </div>
      </div>
      {sample && fullTrace && (
        <Drawer title="Full trace" size="md" onClose={() => setFullTrace(false)}>
          <div className={styles.fullTrace} data-testid="apm-full-trace-flyout">
            <div className={styles.fullTraceActions}>
              <Button size="sm" variant="secondary" icon="compass" onClick={() => locationService.push(discoverSpansUrl(traceScope(scope, sample.traceId)))}>
                Open in Discover
              </Button>
              <Link className={styles.link} to={{ pathname: prefixRoute(`${APM_ROUTE}/traces/${sample.traceId}`), search: traceSearch(search.params, sample) }}>
                <Button size="sm" variant="secondary" icon="apps">
                  Open in APM
                </Button>
              </Link>
            </div>
            <TraceWaterfall
              traceId={sample.traceId}
              timeRange={search.timeRange}
              focusSpanId={sample.spanId}
              scrollToFocus
              selectedSpanId={fullSpanId}
              onSelectSpan={setFullSpanId}
            />
          </div>
        </Drawer>
      )}
      {sample && <SummaryLine sample={sample} detail={info} />}
      <TabsBar>
        {tabs.map((t) => (
          <Tab key={t.id} label={t.id === 'logs' && logCounts ? `${t.label} (${logCounts.total})` : t.label} active={tab === t.id} onChangeTab={() => search.setApm({ [APM_URL.sampleTab]: t.id === 'timeline' ? undefined : t.id })} />
        ))}
      </TabsBar>
      <div className={loading ? styles.stale : undefined}>
        {sample && tab === 'timeline' && (
          <TraceWaterfall
            traceId={sample.traceId}
            timeRange={search.timeRange}
            focusSpanId={sample.spanId}
            selectedSpanId={search.get(APM_URL.spanId)}
            onSelectSpan={(id) => search.setApm({ [APM_URL.spanId]: id })}
          />
        )}
        {sample && tab === 'metadata' && <Metadata detail={info} loading={detail.loading} error={detail.error} />}
        {sample && tab === 'logs' && <TraceLogs traceId={sample.traceId} start={logWindow.start} end={logWindow.end} />}
      </div>
    </div>
  );
}

function SummaryLine({ sample, detail }: { sample: TraceSample; detail: SampleDetail | undefined }) {
  const styles = useStyles2(getStyles);
  const attrs = detail?.attributes ?? {};
  const status = firstOf(attrs, HTTP_STATUS_KEYS);
  const method = firstOf(attrs, HTTP_METHOD_KEYS);
  const url = firstOf(attrs, HTTP_URL_KEYS);
  const agent = attrs[USER_AGENT_KEY];
  // The badge describes the transaction itself (StatusCode, as everywhere in APM: a 4xx on a server span is not a failure);
  // errors of other spans of the trace get their own cue, the same count as the waterfall header.
  const traceErrors = detail?.traceErrors ?? 0;
  const share = detail && detail.traceDurationMs > 0 ? (100 * sample.durationMs) / detail.traceDurationMs : undefined;
  return (
    <div className={styles.summary} data-testid="apm-sample-summary">
      <span>{dateTimeFormatTimeAgo(sample.timestamp)}</span>
      <span className={styles.sep}>|</span>
      <span>
        {formatDuration(sample.durationMs)}
        {share !== undefined ? ` (${share < 1 ? '< 1' : Math.round(share)}% of trace)` : ''}
      </span>
      {(method || url) && (
        <>
          <span className={styles.sep}>|</span>
          <Badge color="darkgrey" text={[method, url].filter(Boolean).join(' ')} />
        </>
      )}
      {status ? <Badge color={statusColor(status)} text={status} /> : <Badge color={sample.failed ? 'red' : 'green'} text={sample.failed ? 'Failure' : 'Success'} />}
      {sample.failed && status && <Badge color="red" text="Failure" />}
      {traceErrors > 0 && <Badge color="red" icon="exclamation-triangle" text={`${pluralize(traceErrors, 'error')} in trace`} data-testid="apm-sample-trace-errors" />}
      {agent && (
        <>
          <span className={styles.sep}>|</span>
          <span className={styles.agent}>{agent}</span>
        </>
      )}
    </div>
  );
}

function Metadata({ detail, loading, error }: { detail: SampleDetail | undefined; loading: boolean; error: string | undefined }) {
  const styles = useStyles2(getStyles);
  if (error) {
    return <div className={styles.empty}>{error}</div>;
  }
  if (!detail) {
    return <div className={styles.empty}>{loading ? 'Loading...' : 'The sample is outside the loaded time window'}</div>;
  }
  const entries: Array<[string, string]> = [
    ['span.name', detail.name],
    ['span.duration_ms', String(detail.durationMs)],
    ['span.parent_id', detail.parentSpanId],
    ['span.status_message', detail.statusMessage],
    ...Object.entries(detail.attributes).map(([k, v]): [string, string] => [k, v]),
    ...Object.entries(detail.resource).map(([k, v]): [string, string] => [`resource.${k}`, v]),
  ].filter(([, v]) => v !== '') as Array<[string, string]>;
  return (
    <div className={styles.metadata} data-testid="apm-sample-metadata">
      {groupMetadata(entries).map((g) => (
        <section key={g.section}>
          <h4 className={styles.section}>{g.section}</h4>
          <dl className={styles.kv}>
            {g.rows.map(([k, v]) => (
              <React.Fragment key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </React.Fragment>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}

/** The sample's trace window: its transaction start to the end of the trace (or transaction). */
function sampleWindow(sample: TraceSample | undefined, detail: SampleDetail | undefined): { start: number; end: number } {
  const start = sample?.timestamp ?? 0;
  return { start, end: start + Math.max(sample?.durationMs ?? 0, detail?.traceDurationMs ?? 0) };
}

/** Keeps the page's search context; the span is the sample's transaction. */
function traceSearch(params: URLSearchParams, sample: TraceSample): string {
  const next = new URLSearchParams(params);
  [APM_URL.sampleIndex, APM_URL.sampleRangeFrom, APM_URL.sampleRangeTo, APM_URL.sampleTab, APM_URL.transactionName].forEach((k) => next.delete(k));
  next.set(APM_URL.spanId, sample.spanId);
  return next.toString();
}

/** The whole trace as a Discover hand-off: the trace id pill, no service or kind scoping. */
function traceScope(scope: ApmScope, traceId: string): ApmScope {
  return {
    ...scope,
    filters: [...scope.filters, makeFilter('TraceId', traceId, '=')],
    service: undefined,
    transactionName: undefined,
    transactionsOnly: false,
  };
}

function firstOf(attrs: Record<string, string>, keys: string[]): string | undefined {
  return keys.map((k) => attrs[k]).find((v) => v);
}

function statusColor(status: string): 'green' | 'orange' | 'red' | 'darkgrey' {
  const code = Number(status);
  if (code >= 500) {
    return 'red';
  }
  if (code >= 400) {
    return 'orange';
  }
  return code >= 200 ? 'green' : 'darkgrey';
}

const getStyles = (theme: GrafanaTheme2) => ({
  panel: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(1)};
    padding: ${theme.spacing(2)};
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.background.primary};
  `,
  header: css`
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: ${theme.spacing(1.5)};
  `,
  title: css`
    margin: 0;
    font-size: ${theme.typography.h6.fontSize};
    font-weight: ${theme.typography.fontWeightMedium};
  `,
  pager: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
  `,
  counter: css`
    min-width: 72px;
    text-align: center;
    font-variant-numeric: tabular-nums;
  `,
  actions: css`
    margin-left: auto;
    display: flex;
    gap: ${theme.spacing(1)};
  `,
  link: css`
    text-decoration: none;
  `,
  fullTrace: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(1.5)};
  `,
  fullTraceActions: css`
    display: flex;
    gap: ${theme.spacing(1)};
  `,
  summary: css`
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: ${theme.spacing(1)};
    color: ${theme.colors.text.secondary};
  `,
  sep: css`
    color: ${theme.colors.border.medium};
  `,
  agent: css`
    max-width: 320px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  `,
  metadata: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(1.5)};
  `,
  section: css`
    margin: 0 0 ${theme.spacing(0.5)};
    font-size: ${theme.typography.bodySmall.fontSize};
    text-transform: uppercase;
    color: ${theme.colors.text.secondary};
  `,
  kv: css`
    display: grid;
    grid-template-columns: minmax(180px, 280px) minmax(0, 1fr);
    gap: ${theme.spacing(0.25, 2)};
    margin: 0;
    dt {
      color: ${theme.colors.text.secondary};
      word-break: break-all;
    }
    dd {
      margin: 0;
      word-break: break-all;
      font-family: ${theme.typography.fontFamilyMonospace};
    }
  `,
  logCount: css`
    margin-bottom: ${theme.spacing(0.5)};
    color: ${theme.colors.text.secondary};
  `,
  stale: css`
    opacity: 0.6;
    transition: opacity 0.2s;
  `,
  empty: css`
    padding: ${theme.spacing(3)};
    text-align: center;
    color: ${theme.colors.text.secondary};
  `,
});
