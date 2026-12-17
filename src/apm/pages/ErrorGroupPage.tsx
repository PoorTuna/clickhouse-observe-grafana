/**
 * Error group page /services/:service/errors/:groupId (feature 9; APM-ERRORS-02): the group's
 * occurrences chart and one error sample at a time (pager, `sample` URL key = index, newest
 * first) with its exception message, stack trace and metadata, linked to its trace and transaction.
 */
import React, { useEffect, useMemo } from 'react';
import { css } from '@emotion/css';
import { dateTime, dateTimeFormat, GrafanaTheme2 } from '@grafana/data';
import { Alert, Badge, Button, IconButton, Tab, TabContent, TabsBar, useStyles2, useTheme2 } from '@grafana/ui';
import { locationService } from '@grafana/runtime';
import { Link, useLocation, useParams } from 'react-router-dom';
import { copyToClipboard } from '../../actions/registry';
import { makeFilter } from '../../sql/filters';
import { prefixRoute } from '../../utils/utils.routing';
import { useApm } from '../ApmContext';
import { ApmChart } from '../components/ApmChart';
import { APM_ROUTE, APM_URL } from '../constants';
import {
  clampSample,
  ErrorDetail,
  errorDetailQuery,
  errorDistributionQuery,
  errorSamplesQuery,
  fillBuckets,
  isGroupId,
  selectedSampleIndex,
  shortGroupId,
} from '../contracts/errors';
import { useContract } from '../contracts/useContract';
import { discoverSpansUrl } from '../handoff';
import { bucketSeconds, rangeSecondsOf } from '../sql/buckets';
import { errorScope, getStyles as getTabStyles, traceSearch, withoutErrorsTabKeys } from './ErrorsTab';

const OCCURRENCE_BUCKETS = 30;
const TABS = [
  { id: 'stack', label: 'Exception stack trace' },
  { id: 'metadata', label: 'Metadata' },
] as const;
type TabId = (typeof TABS)[number]['id'];
const DEFAULT_TAB: TabId = 'stack';
const NO_STACK = 'No stack trace was recorded for this error (the SDK did not set exception.stacktrace).';

export function ErrorGroupPage({ service }: { service: string }) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const location = useLocation();
  const rawGroupId = useParams().groupId;
  const groupId = isGroupId(rawGroupId) ? rawGroupId : undefined;
  const { config, view, database, conditions, search, refreshNonce, setLoading } = useApm();
  const { timeRange } = search;
  const base = { database, tracesTable: config.logsTable, service, conditions };
  const chartBucket = bucketSeconds(rangeSecondsOf(timeRange), OCCURRENCE_BUCKETS);

  const distribution = useContract(
    groupId ? errorDistributionQuery({ ...base, groupId, bucketSeconds: chartBucket }) : null,
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  const samples = useContract(
    groupId ? errorSamplesQuery({ ...base, groupId }) : null,
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  const list = samples.data ?? [];
  const index = selectedSampleIndex(list, search.get(APM_URL.errorId), Number(search.get(APM_URL.sampleIndex) ?? 0));
  const sample = list[index];
  const detail = useContract(
    sample ? errorDetailQuery({ ...base, sample }) : null,
    config.datasourceUid,
    timeRange,
    refreshNonce
  );

  const loading = distribution.loading || samples.loading || detail.loading;
  useEffect(() => setLoading('error-group', loading), [loading, setLoading]);
  useEffect(() => () => setLoading('error-group', false), [setLoading]);

  const bars = useMemo(
    () => fillBuckets(distribution.data ?? [], timeRange.from.valueOf(), timeRange.to.valueOf(), chartBucket * 1000),
    [distribution.data, timeRange, chartBucket]
  );
  const total = (distribution.data ?? []).reduce((a, p) => a + p.count, 0);
  const errorsPath = `${APM_ROUTE}/services/${encodeURIComponent(service)}/errors`;
  const scope = errorScope({ view, search: search.search, filters: search.filters, timeRange, service });

  const setIndex = (i: number) => {
    const next = clampSample(i, list.length);
    search.setApm({
      [APM_URL.sampleIndex]: next === 0 ? undefined : String(next),
      [APM_URL.errorId]: list[next]?.errorId,
    });
  };
  const error = distribution.error ?? samples.error ?? detail.error;

  return (
    <div className={styles.page} data-testid="apm-error-group">
      <div className={styles.header}>
        <Link
          className={styles.back}
          to={{ pathname: prefixRoute(errorsPath), search: backSearch(location.search) }}
        >
          Errors
        </Link>
        <h3 className={styles.title}>Error group {groupId ? shortGroupId(groupId) : ''}</h3>
        {total > 0 && <Badge text={`${total.toLocaleString('en-US')} occ`} color="blue" />}
      </div>
      {error && (
        <Alert severity="error" title="The error group could not be loaded">
          {error}
        </Alert>
      )}
      <ApmChart
        partialWarning
        data-testid="apm-chart-group-occurrences"
        title="Error occurrences"
        chartType="bar"
        series={[
          {
            name: 'Occurrences',
            color: theme.visualization.getColorByName('red'),
            points: bars.map((p) => ({ time: p.time, value: p.count })),
          },
        ]}
        format="count"
        timeRange={timeRange}
        bucketMs={chartBucket * 1000}
        onBrush={(from, to) => {
          const f = dateTime(from);
          const t = dateTime(to);
          search.setTimeRange({ from: f, to: t, raw: { from: f, to: t } });
        }}
        loading={distribution.loading}
        actions={
          <IconButton
            name="compass"
            size="sm"
            tooltip="Open failed spans in Discover"
            onClick={() => locationService.push(discoverSpansUrl(scope))}
          />
        }
      />
      <div className={styles.panel} data-testid="apm-error-sample">
        <div className={styles.panelHeader}>
          <h3 className={styles.panelTitle}>Error sample</h3>
          <Pager index={index} total={list.length} onChange={setIndex} />
          {sample && (
            <IconButton
              name="compass"
              size="sm"
              tooltip="Open the error span in Discover"
              onClick={() =>
                locationService.push(
                  discoverSpansUrl({
                    ...scope,
                    search: '',
                    filters: [makeFilter('TraceId', sample.traceId, '='), makeFilter('SpanId', sample.spanId, '=')],
                  })
                )
              }
            />
          )}
        </div>
        {samples.data && list.length === 0 ? (
          <div className={styles.empty}>No error samples found for this group in the time range</div>
        ) : detail.data ? (
          <Sample
            detail={detail.data}
            stale={detail.loading}
            search={location.search}
            service={service}
            tab={tabOf(search.get(APM_URL.detailTab))}
            onTab={(t) => search.setApm({ [APM_URL.detailTab]: t === DEFAULT_TAB ? undefined : t })}
          />
        ) : null}
      </div>
    </div>
  );
}

/** The Errors tab URL again: this page's own sample and tab keys dropped (trace scope, sort and page kept). */
function backSearch(search: string): string {
  const params = new URLSearchParams(search);
  params.delete(APM_URL.sampleIndex);
  params.delete(APM_URL.errorId);
  params.delete(APM_URL.detailTab);
  return params.toString();
}

/** The `dtab` URL value as a tab; anything unknown is the default. */
function tabOf(raw: string | undefined): TabId {
  return TABS.find((t) => t.id === raw)?.id ?? DEFAULT_TAB;
}

function Pager({ index, total, onChange }: { index: number; total: number; onChange: (i: number) => void }) {
  const styles = useStyles2(getStyles);
  return (
    <div className={styles.pager} data-testid="apm-error-pager">
      <IconButton name="angle-double-left" tooltip="First page" disabled={index <= 0} onClick={() => onChange(0)} />
      <IconButton name="angle-left" tooltip="Previous page" disabled={index <= 0} onClick={() => onChange(index - 1)} />
      <span>{total > 0 ? `${index + 1} of ${total.toLocaleString('en-US')}` : '0 of 0'}</span>
      <IconButton
        name="angle-right"
        tooltip="Next page"
        disabled={index >= total - 1}
        onClick={() => onChange(index + 1)}
      />
      <IconButton
        name="angle-double-right"
        tooltip="Last page"
        disabled={index >= total - 1}
        onClick={() => onChange(total - 1)}
      />
    </div>
  );
}

function Sample({
  detail,
  stale,
  search,
  service,
  tab,
  onTab,
}: {
  detail: ErrorDetail;
  stale: boolean;
  search: string;
  service: string;
  tab: TabId;
  onTab: (tab: TabId) => void;
}) {
  const styles = useStyles2(getStyles);
  const traceUrl = {
    pathname: prefixRoute(`${APM_ROUTE}/traces/${detail.traceId}`),
    search: traceSearch(search, detail.spanId),
  };
  const params = withoutErrorsTabKeys(search);
  params.set(APM_URL.transactionName, detail.transactionName);
  const transactionUrl = {
    pathname: prefixRoute(`${APM_ROUTE}/services/${encodeURIComponent(service)}/transactions/view`),
    search: params.toString(),
  };
  const keyValues: Array<[string, string]> = [
    ['Group ID', detail.groupId],
    ['Type', detail.type || '–'],
    ['Span', `${detail.spanName} (${detail.spanKind})`],
    ['Service version', detail.resourceAttributes['service.version'] ?? '–'],
    ['SDK', detail.resourceAttributes['telemetry.sdk.language'] ?? '–'],
  ];
  return (
    <div className={stale ? styles.stale : undefined}>
      <div className={styles.summary} data-testid="apm-error-summary">
        <span title={dateTimeFormat(detail.time)}>{dateTime(detail.time).fromNow()}</span>
        <span>{dateTimeFormat(detail.time)}</span>
        {!detail.handled && <Badge text="Unhandled" color="red" data-testid="apm-error-unhandled" />}
        {detail.transactionName && (
          <Link className={styles.link} to={transactionUrl}>
            {detail.transactionName}
          </Link>
        )}
        <Link className={styles.link} to={traceUrl} data-testid="apm-error-trace-link">
          View trace
        </Link>
      </div>
      <dl className={styles.kv}>
        {keyValues.map(([k, v]) => (
          <React.Fragment key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </React.Fragment>
        ))}
      </dl>
      <CodeBlock title="Exception message" text={detail.message} />
      <TabsBar>
        {TABS.map((t) => (
          <Tab key={t.id} label={t.label} active={tab === t.id} onChangeTab={() => onTab(t.id)} />
        ))}
      </TabsBar>
      <TabContent>
        {tab === 'stack' ? (
          <CodeBlock title="" text={detail.stack || NO_STACK} copy={Boolean(detail.stack)} />
        ) : (
          <Metadata detail={detail} />
        )}
      </TabContent>
    </div>
  );
}

function CodeBlock({ title, text, copy = true }: { title: string; text: string; copy?: boolean }) {
  const styles = useStyles2(getStyles);
  return (
    <div className={styles.code}>
      {title && <div className={styles.codeTitle}>{title}</div>}
      <div className={styles.codeBody}>
        <pre>{text}</pre>
        {copy && (
          <IconButton
            className={styles.copy}
            name="copy"
            tooltip="Copy"
            size="sm"
            onClick={() => copyToClipboard(text)}
          />
        )}
      </div>
    </div>
  );
}

function Metadata({ detail }: { detail: ErrorDetail }) {
  const styles = useStyles2(getStyles);
  const sections: Array<[string, Record<string, string>]> = [
    ['Span attributes', detail.spanAttributes],
    ['Resource attributes', detail.resourceAttributes],
  ];
  return (
    <div data-testid="apm-error-metadata">
      {sections.map(([title, attrs]) => (
        <div key={title}>
          <h4 className={styles.metaTitle}>{title}</h4>
          {Object.keys(attrs).length === 0 ? (
            <div className={styles.empty}>None</div>
          ) : (
            <dl className={styles.kv}>
              {Object.entries(attrs)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([k, v]) => (
                  <React.Fragment key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </React.Fragment>
                ))}
            </dl>
          )}
        </div>
      ))}
      <Button
        variant="secondary"
        size="sm"
        onClick={() =>
          copyToClipboard(JSON.stringify({ span: detail.spanAttributes, resource: detail.resourceAttributes }, null, 2))
        }
      >
        Copy as JSON
      </Button>
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => {
  const shared = getTabStyles(theme);
  return {
    ...shared,
    header: css`
      display: flex;
      align-items: center;
      gap: ${theme.spacing(2)};
    `,
    back: css`
      color: ${theme.colors.text.secondary};
    `,
    title: css`
      margin: 0;
    `,
    pager: css`
      display: flex;
      align-items: center;
      gap: ${theme.spacing(1)};
      margin-left: auto;
      font-variant-numeric: tabular-nums;
    `,
    summary: css`
      display: flex;
      flex-wrap: wrap;
      gap: ${theme.spacing(2)};
      margin-bottom: ${theme.spacing(1)};
      color: ${theme.colors.text.secondary};
    `,
    kv: css`
      display: grid;
      grid-template-columns: max-content minmax(0, 1fr);
      gap: ${theme.spacing(0.5, 2)};
      margin: ${theme.spacing(1, 0)};
      dt {
        color: ${theme.colors.text.secondary};
      }
      dd {
        margin: 0;
        word-break: break-all;
        font-family: ${theme.typography.fontFamilyMonospace};
        font-size: ${theme.typography.bodySmall.fontSize};
      }
    `,
    code: css`
      margin: ${theme.spacing(1, 0)};
    `,
    codeTitle: css`
      color: ${theme.colors.text.secondary};
      margin-bottom: ${theme.spacing(0.5)};
    `,
    codeBody: css`
      position: relative;
      background: ${theme.colors.background.secondary};
      border-radius: ${theme.shape.radius.default};
      padding: ${theme.spacing(1)};
      pre {
        margin: 0;
        max-height: 420px;
        overflow: auto;
        white-space: pre-wrap;
        font-size: ${theme.typography.bodySmall.fontSize};
      }
    `,
    copy: css`
      position: absolute;
      top: ${theme.spacing(0.5)};
      right: ${theme.spacing(0.5)};
    `,
    metaTitle: css`
      margin: ${theme.spacing(1, 0, 0.5)};
    `,
  };
};
