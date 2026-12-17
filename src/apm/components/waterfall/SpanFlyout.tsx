/**
 * Span / transaction flyout (APM-WATERFALL-04): right overlay with a header (name, service, kind,
 * status, duration and its share of the trace, start offset), and tabs: Overview (Database / HTTP /
 * RPC / Messaging blocks, exceptions), Attributes (search + copy), Events & links and, when a logs
 * view is set, Logs.
 */
import React, { useEffect, useMemo } from 'react';
import { css } from '@emotion/css';
import { dateTime, GrafanaTheme2, TimeRange } from '@grafana/data';
import { Alert, Badge, Drawer, LinkButton, Tab, TabsBar, useStyles2 } from '@grafana/ui';
import { Link, useLocation } from 'react-router-dom';
import { prefixRoute } from '../../../utils/utils.routing';
import { useApm } from '../../ApmContext';
import { APM_ROUTE, APM_URL } from '../../constants';
import { spanDetailQuery, TraceError } from '../../contracts/trace';
import { useContract } from '../../contracts/useContract';
import { formatDuration } from '../../format';
import { traceDiscoverUrl } from '../../handoff';
import { useLogsScope } from '../../state/useLogsScope';
import { InvestigateMenu } from '../InvestigateMenu';
import { TraceLogs } from '../TraceLogs';
import { withParam } from './links';
import { SpanAttributes } from './SpanAttributes';
import { SpanEvents } from './SpanEvents';
import { SpanOverview } from './SpanOverview';
import { formatShare, showStatusMessage, spanFacts, statusSeverity } from './spanInfo';
import { WaterfallRow } from './tree';

export const FLYOUT_TABS = ['overview', 'attributes', 'events', 'logs'] as const;
type FlyoutTab = (typeof FLYOUT_TABS)[number];

/** Logs are searched this long around the span (the exporter's clocks and batching differ by seconds). */
const LOG_PADDING_MS = 60_000;
const LOGS_HEIGHT = 360;
const PERCENT = 100;

interface Props {
  traceId: string;
  row: WaterfallRow;
  /** The transaction the span belongs to (itself for a transaction). */
  transaction: WaterfallRow | undefined;
  traceDurationUs: number;
  errors: TraceError[];
  /** Range the span detail is looked up in (the waterfall's, stable across unrelated URL changes). */
  timeRange?: TimeRange;
  /** Logs of this span (waterfall's log counts); undefined while unknown. */
  logCount?: number;
  onClose: () => void;
}

export function SpanFlyout({
  traceId,
  row,
  transaction,
  traceDurationUs,
  errors,
  timeRange,
  logCount,
  onClose,
}: Props) {
  const styles = useStyles2(getStyles);
  const { config, database, search, view } = useApm();
  const location = useLocation();
  const logsView = useLogsScope().view;
  const tab = currentTab(search.get(APM_URL.flyoutTab), Boolean(logsView));
  const detail = useContract(
    spanDetailQuery({ database, tracesTable: config.logsTable, traceId, spanId: row.id }),
    config.datasourceUid,
    timeRange ?? search.timeRange
  );
  const facts = useMemo(() => spanFacts(detail.data?.spanAttributes ?? [], row.kind), [detail.data, row.kind]);
  const resource = useMemo(
    () => Object.fromEntries((detail.data?.resourceAttributes ?? []).map((a) => [a.key, a.value])),
    [detail.data]
  );
  const spanErrors = errors.filter((e) => e.spanId === row.id);
  const startMs = row.timestampUs / 1000;
  const traceRange = useMemo(() => rangeAround(startMs, row.durationUs / 1000), [startMs, row.durationUs]);
  const tracePct = traceDurationUs > 0 ? Math.min(PERCENT, (row.durationUs / traceDurationUs) * PERCENT) : 0;
  const txnPct =
    transaction && transaction.durationUs > 0 ? (row.durationUs / transaction.durationUs) * PERCENT : undefined;
  const eventCount = detail.data?.events.length;
  useCloseOnEscape(onClose);
  const setTab = (t: FlyoutTab) => search.setApm({ [APM_URL.flyoutTab]: t === 'overview' ? undefined : t });

  return (
    <Drawer title={row.isTransaction ? 'Transaction details' : 'Span details'} onClose={onClose} size="lg">
      <div data-testid="apm-span-flyout" className={styles.body}>
        <header className={styles.header}>
          <h3 className={styles.name} title={row.name}>
            {row.name}
          </h3>
          <div className={styles.badges}>
            <Link
              className={styles.service}
              to={{
                pathname: prefixRoute(`${APM_ROUTE}/services/${encodeURIComponent(row.service)}/overview`),
                search: location.search,
              }}
            >
              {row.service}
            </Link>
            <Badge color="blue" text={row.kind || 'Unspecified'} data-testid="apm-span-kind" />
            {row.httpStatus > 0 && <Badge color={severityColor(row.httpStatus)} text={String(row.httpStatus)} />}
            {row.outcome === 'failure' ? (
              <Badge color="red" icon="exclamation-triangle" text="Failure" />
            ) : (
              <Badge color="green" icon="check" text="Success" />
            )}
            {row.spanSubtype && <Badge color="purple" text={row.spanSubtype} />}
          </div>
        </header>
        <div className={styles.tiles}>
          <div className={styles.tile}>
            <div className={styles.tileLabel}>Duration</div>
            <div className={styles.tileValue}>{formatDuration(row.durationUs / 1000)}</div>
            <div className={styles.meter} aria-hidden>
              <div className={styles.meterFill} style={{ width: `${Math.max(1, tracePct)}%` }} />
            </div>
            <div className={styles.tileHint}>
              {formatShare(tracePct)}% of trace
              {txnPct !== undefined && !row.isTransaction && `, ${formatShare(txnPct)}% of transaction`}
            </div>
          </div>
          <div className={styles.tile}>
            <div className={styles.tileLabel}>Start offset</div>
            <div className={styles.tileValue}>+{formatDuration(Math.max(0, row.offset) / 1000)}</div>
            <div className={styles.tileHint}>from the trace start</div>
          </div>
          <div className={styles.tile}>
            <div className={styles.tileLabel}>Started</div>
            <div className={styles.tileValueSmall}>{dateTime(startMs).format('YYYY-MM-DD HH:mm:ss.SSS')}</div>
          </div>
        </div>
        <div className={styles.actions}>
          <LinkButton
            size="sm"
            variant="secondary"
            icon="compass"
            href={traceDiscoverUrl(view, traceRange, traceId, row.id)}
          >
            Open in Discover
          </LinkButton>
          <InvestigateMenu
            traceId={traceId}
            resource={resource}
            service={row.service}
            start={startMs}
            end={startMs + row.durationUs / 1000}
            spanId={row.id}
          />
          {facts.dependency && (
            <LinkButton
              size="sm"
              variant="secondary"
              icon="sitemap"
              href={`${prefixRoute(`${APM_ROUTE}/dependencies`)}?${withParam(location.search, APM_URL.dependency, facts.dependency)}`}
            >
              Dependency: {facts.dependency}
            </LinkButton>
          )}
          {transaction && !row.isTransaction && (
            <LinkButton
              size="sm"
              variant="secondary"
              icon="exchange-alt"
              href={`${prefixRoute(`${APM_ROUTE}/services/${encodeURIComponent(transaction.service)}/transactions/view`)}?${withParam(
                location.search,
                APM_URL.transactionName,
                transaction.name
              )}`}
            >
              Transaction: {transaction.name}
            </LinkButton>
          )}
        </div>
        {facts.httpLine && <code className={styles.code}>{facts.httpLine}</code>}
        {detail.data?.statusMessage && showStatusMessage(detail.data.statusMessage, spanErrors) && (
          <Alert severity="warning" title={detail.data.statusMessage} />
        )}
        <TabsBar>
          <Tab label="Overview" active={tab === 'overview'} onChangeTab={() => setTab('overview')} />
          <Tab label="Attributes" active={tab === 'attributes'} onChangeTab={() => setTab('attributes')} />
          <Tab
            label="Events & links"
            counter={eventCount === undefined ? undefined : eventCount + row.outgoingLinks}
            active={tab === 'events'}
            onChangeTab={() => setTab('events')}
          />
          {logsView && (
            <Tab label="Logs" counter={logCount} active={tab === 'logs'} onChangeTab={() => setTab('logs')} />
          )}
        </TabsBar>
        {tab !== 'logs' && !detail.data && <Pending loading={detail.loading} error={detail.error} />}
        {tab === 'overview' && detail.data && (
          <SpanOverview
            detail={detail.data}
            errors={spanErrors}
            service={row.service}
            traceId={traceId}
            spanId={row.id}
          />
        )}
        {tab === 'attributes' && detail.data && <SpanAttributes detail={detail.data} />}
        {tab === 'events' && detail.data && <SpanEvents detail={detail.data} spanStartUs={row.timestampUs} />}
        {tab === 'logs' && logsView && (
          <TraceLogs
            traceId={traceId}
            start={startMs}
            end={startMs + row.durationUs / 1000}
            spanId={row.id}
            height={LOGS_HEIGHT}
          />
        )}
      </div>
    </Drawer>
  );
}

/**
 * Escape closes the flyout. The Drawer only hears it while focus is inside, and a flyout opened by a
 * deep link or after a reload has no focus in it, so listen on the document (not when a widget
 * inside already handled the key).
 */
function useCloseOnEscape(onClose: () => void): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
}

function Pending({ loading, error }: { loading: boolean; error: string | undefined }) {
  const styles = useStyles2(getStyles);
  if (error) {
    return (
      <Alert severity="error" title="Span details could not be loaded">
        {error}
      </Alert>
    );
  }
  return <div className={styles.muted}>{loading ? 'Loading...' : 'No details found for this span.'}</div>;
}

function currentTab(value: string | null | undefined, hasLogs: boolean): FlyoutTab {
  const tab = FLYOUT_TABS.find((t) => t === value) ?? 'overview';
  return tab === 'logs' && !hasLogs ? 'overview' : tab;
}

function severityColor(status: number) {
  const s = statusSeverity(status);
  return s === 'error' ? 'red' : s === 'warning' ? 'orange' : s === 'success' ? 'green' : 'blue';
}

/** A range around the span for Discover: the trace's spans all fall within a minute either side. */
function rangeAround(startMs: number, durationMs: number): TimeRange {
  const from = dateTime(startMs - LOG_PADDING_MS);
  const to = dateTime(startMs + durationMs + LOG_PADDING_MS);
  return { from, to, raw: { from, to } };
}

function getStyles(theme: GrafanaTheme2) {
  return {
    body: css({ display: 'flex', flexDirection: 'column', gap: theme.spacing(2) }),
    header: css({ display: 'flex', flexDirection: 'column', gap: theme.spacing(1) }),
    name: css({ margin: 0, wordBreak: 'break-word' }),
    badges: css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: theme.spacing(1) }),
    service: css({ fontWeight: theme.typography.fontWeightMedium }),
    tiles: css({ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: theme.spacing(1.5) }),
    tile: css({
      border: `1px solid ${theme.colors.border.weak}`,
      borderRadius: theme.shape.radius.default,
      padding: theme.spacing(1, 1.5),
      background: theme.colors.background.secondary,
    }),
    tileLabel: css({ color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }),
    tileValue: css({ fontSize: theme.typography.h3.fontSize, fontWeight: theme.typography.fontWeightMedium }),
    tileValueSmall: css({ fontWeight: theme.typography.fontWeightMedium, paddingTop: theme.spacing(0.5) }),
    tileHint: css({ color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }),
    meter: css({ height: 4, borderRadius: 2, background: theme.colors.border.weak, margin: theme.spacing(0.5, 0) }),
    meterFill: css({ height: '100%', borderRadius: 2, background: theme.colors.primary.main }),
    actions: css({ display: 'flex', flexWrap: 'wrap', gap: theme.spacing(1) }),
    code: css({
      display: 'block',
      padding: theme.spacing(0.5, 1),
      background: theme.colors.background.secondary,
      fontFamily: theme.typography.fontFamilyMonospace,
    }),
    muted: css({ color: theme.colors.text.secondary, padding: theme.spacing(1, 0) }),
  };
}
