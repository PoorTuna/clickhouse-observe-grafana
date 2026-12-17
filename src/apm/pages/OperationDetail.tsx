/**
 * One operation of a dependency (feature 11; APM-DEPMAP-05): its charts, the latency distribution
 * with a click-and-drag range, and the trace samples (newest first) with the selected sample's
 * waterfall. State in the URL: `dep`, `op`, `lr` (latency range, ms), `sample` (index), `span`.
 */
import React, { useEffect, useMemo } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Alert, Icon, IconButton, LinkButton, useStyles2 } from '@grafana/ui';
import { locationService } from '@grafana/runtime';
import { Link, useLocation } from 'react-router-dom';
import { prefixRoute } from '../../utils/utils.routing';
import { useApm } from '../ApmContext';
import { ComparisonSelect } from '../components/ComparisonSelect';
import { DependencyCharts } from '../components/DependencyCharts';
import { OperationLatencyDistribution, LatencySelection } from '../components/OperationLatencyDistribution';
import { TraceWaterfall } from '../components/TraceWaterfall';
import { APM_ROUTE, APM_URL } from '../constants';
import {
  latencyDistributionQuery,
  operationSamplesQuery,
  SampleSpan,
  traceRootsQuery,
} from '../contracts/dependencyDetail';
import { useContract } from '../contracts/useContract';
import { dependencyDiscoverUrl } from '../dependencyHandoff';
import { formatDuration } from '../format';
import { ApmScope, discoverSpansUrl } from '../handoff';
import { InvestigateMenu } from '../components/InvestigateMenu';
import { dependencyLink } from './dependencyLinks';
import { getStyles as getDetailStyles } from './DependencyDetail';

export function OperationDetail({ name, spanName }: { name: string; spanName: string }) {
  const styles = useStyles2(getStyles);
  const detail = useStyles2(getDetailStyles);
  const location = useLocation();
  const { config, view, database, conditions, search, refreshNonce, setLoading } = useApm();
  const { timeRange } = search;
  const base = { database, tracesTable: config.logsTable, conditions, name };
  const range = parseRange(search.get(APM_URL.latencyRange));

  const distribution = useContract(latencyDistributionQuery({ ...base, spanName }), config.datasourceUid, timeRange, refreshNonce);
  const samples = useContract(
    operationSamplesQuery({ ...base, spanName, latencyFromMs: range?.fromMs, latencyToMs: range?.toMs }),
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  const list = useMemo(() => samples.data ?? [], [samples.data]);
  const index = Math.min(Math.max(Number(search.get(APM_URL.sampleIndex) ?? 0) || 0, 0), Math.max(list.length - 1, 0));
  const sample: SampleSpan | undefined = list[index];
  const roots = useContract(
    sample ? traceRootsQuery({ database, tracesTable: config.logsTable, traceIds: [sample.traceId] }) : null,
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  const root = sample ? roots.data?.get(sample.traceId) : undefined;
  useEffect(
    () => setLoading('dependency-operation', distribution.loading || samples.loading || roots.loading),
    [distribution.loading, samples.loading, roots.loading, setLoading]
  );
  useEffect(() => () => setLoading('dependency-operation', false), [setLoading]);

  const scope: ApmScope = { view, search: search.search, filters: search.filters, timeRange };
  const select = (selection: LatencySelection | undefined) =>
    search.setApm({
      [APM_URL.latencyRange]: selection ? `${round(selection.fromMs)}-${round(selection.toMs)}` : undefined,
      [APM_URL.sampleIndex]: undefined,
    });
  const go = (i: number) => search.setApm({ [APM_URL.sampleIndex]: i === 0 ? undefined : String(i), [APM_URL.spanId]: undefined });

  const error = distribution.error ?? samples.error;
  return (
    <div className={detail.page} data-testid="apm-operation">
      <div className={detail.header}>
        <Link className={detail.back} to={dependencyLink(location.search, 'operations', name)}>
          <Icon name="arrow-left" /> All operations
        </Link>
        <h2 className={detail.title}>{spanName}</h2>
        <span className={detail.badge}>{name}</span>
        <IconButton
          name="compass"
          tooltip="Open the operation's spans in Discover"
          onClick={() => locationService.push(dependencyDiscoverUrl(scope, name, spanName))}
        />
        <div className={detail.right}>
          <ComparisonSelect />
        </div>
      </div>
      {error && (
        <Alert severity="error" title="The operation could not be loaded">
          {error}
        </Alert>
      )}
      <DependencyCharts name={name} spanName={spanName} loadingKey="dependency-operation-charts" />
      <section className={styles.card}>
        <h3 className={styles.cardTitle}>
          Latency distribution <span className={styles.muted}>{distribution.data ? `${distribution.data.total.toLocaleString('en-US')} total spans` : ''}</span>
        </h3>
        <div className={styles.muted}>Click and drag to select a range</div>
        {distribution.data && distribution.data.total > 0 ? (
          <OperationLatencyDistribution distribution={distribution.data} selection={range} onSelect={select} />
        ) : (
          <div className={styles.muted}>{distribution.loading ? '' : 'No spans in this time range'}</div>
        )}
      </section>
      <section className={styles.card} data-testid="apm-dep-samples">
        <h3 className={styles.cardTitle}>Trace sample</h3>
        {list.length === 0 ? (
          <div className={styles.muted}>{samples.loading ? '' : 'No samples in this time range or latency range.'}</div>
        ) : (
          <>
            <div className={styles.pager}>
              <IconButton name="angle-double-left" tooltip="First sample" disabled={index === 0} onClick={() => go(0)} />
              <IconButton name="angle-left" tooltip="Previous sample" disabled={index === 0} onClick={() => go(index - 1)} />
              <span data-testid="apm-dep-sample-pager">
                {index + 1} of {list.length.toLocaleString('en-US')}
              </span>
              <IconButton name="angle-right" tooltip="Next sample" disabled={index >= list.length - 1} onClick={() => go(index + 1)} />
              <IconButton name="angle-double-right" tooltip="Last sample" disabled={index >= list.length - 1} onClick={() => go(list.length - 1)} />
              {sample && (
                <>
                  <LinkButton
                    size="sm"
                    variant="secondary"
                    href={traceHref(location.search, sample.traceId, sample.spanId)}
                    onClick={(e) => {
                      e.preventDefault();
                      locationService.push(traceHref(location.search, sample.traceId, sample.spanId));
                    }}
                  >
                    View full trace
                  </LinkButton>
                  <LinkButton
                    size="sm"
                    variant="secondary"
                    href={discoverSpansUrl({ ...scope, search: `TraceId:"${sample.traceId}"` })}
                    onClick={(e) => {
                      e.preventDefault();
                      locationService.push(discoverSpansUrl({ ...scope, search: `TraceId:"${sample.traceId}"` }));
                    }}
                  >
                    Open full trace in Discover
                  </LinkButton>
                  <InvestigateMenu
                    traceId={sample.traceId}
                    service={sample.service}
                    start={sample.time}
                    end={sample.time + sample.durationMs}
                  />
                </>
              )}
            </div>
            {sample && (
              <>
                <div className={styles.summary} data-testid="apm-dep-sample-summary">
                  <span>{new Date(sample.time).toLocaleString()}</span>
                  <span>{formatDuration(sample.durationMs)}</span>
                  <span>{sample.service}</span>
                  {sample.failed && <span className={styles.failed}>failed</span>}
                  {root && (
                    <span className={styles.muted}>
                      trace: {root.rootService} {root.rootName}
                    </span>
                  )}
                </div>
                <TraceWaterfall
                  traceId={sample.traceId}
                  timeRange={timeRange}
                  focusSpanId={sample.spanId}
                  selectedSpanId={search.get(APM_URL.spanId)}
                  onSelectSpan={(id) => search.setApm({ [APM_URL.spanId]: id })}
                />
              </>
            )}
          </>
        )}
      </section>
    </div>
  );
}

/** `lr=12.5-340` (ms) to a range; anything else is no range. */
export function parseRange(value: string | undefined): LatencySelection | undefined {
  const m = /^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(value ?? '');
  if (!m) {
    return undefined;
  }
  const [fromMs, toMs] = [Number(m[1]), Number(m[2])];
  return fromMs <= toMs ? { fromMs, toMs } : undefined;
}

function round(ms: number): string {
  return String(Math.round(ms * 1000) / 1000);
}

function traceHref(currentSearch: string, traceId: string, spanId: string): string {
  const params = new URLSearchParams(currentSearch);
  params.set(APM_URL.spanId, spanId);
  return `${prefixRoute(`${APM_ROUTE}/traces/${encodeURIComponent(traceId)}`)}?${params.toString()}`;
}

const getStyles = (theme: GrafanaTheme2) => ({
  card: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(1)};
    padding: ${theme.spacing(1, 1.5)};
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.background.primary};
  `,
  cardTitle: css`
    margin: 0;
    font-size: ${theme.typography.h6.fontSize};
  `,
  muted: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    font-weight: ${theme.typography.fontWeightRegular};
  `,
  pager: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
  `,
  summary: css`
    display: flex;
    flex-wrap: wrap;
    gap: ${theme.spacing(2)};
  `,
  failed: css`
    color: ${theme.colors.error.text};
  `,
});
