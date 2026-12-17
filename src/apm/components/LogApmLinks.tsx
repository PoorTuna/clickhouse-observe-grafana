/**
 * Discover log flyout, APM section (APM-LOGS-06/09): "Open in APM" links for a row that has a
 * TraceId / ServiceName, and a one-query summary of its trace. Renders nothing unless APM is
 * configured (a traces data view on the row's data source) and the row has ids to link.
 */
import React, { useContext, useMemo, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2, dateTime, toUtc } from '@grafana/data';
import { Icon, LinkButton, useStyles2 } from '@grafana/ui';
import { DataViewContext } from '../../components/App/App';
import { CORE_ALIAS } from '../../sql/queryBuilder';
import { LogRow, SourceConfig } from '../../types';
import { APM_LINK_PAD_MS, apmLinksForRow } from '../discoverLinks';
import { traceSummaryQuery } from '../contracts/traceSummary';
import { useContract } from '../contracts/useContract';
import { formatDuration } from '../format';
import { resolveApmSettings, useApmSettings } from '../settings';
import { spanIdColumn } from '../../data/inboundIds';

export interface LogApmLinksProps {
  row: LogRow;
  config: SourceConfig & { id?: string };
}

export function LogApmLinks({ row, config }: LogApmLinksProps) {
  const styles = useStyles2(getStyles);
  const settings = useApmSettings();
  const { views } = useContext(DataViewContext);
  const tracesView = useMemo(() => resolveApmSettings(settings, views).tracesView, [settings, views]);
  const ids = useMemo(() => rowIds(row, config, settings), [row, config, settings]);
  const links = apmLinksForRow(ids);
  const sameSource = tracesView?.datasourceUid === config.datasourceUid;
  const query = useMemo(
    () =>
      tracesView && sameSource && ids.traceId
        ? traceSummaryQuery({ database: tracesView.database, tracesTable: tracesView.logsTable, traceId: ids.traceId })
        : null,
    [tracesView, sameSource, ids.traceId]
  );
  const [mountedAt] = useState(() => Date.now());
  const range = useMemo(() => {
    const t = ids.timestampMs ?? mountedAt;
    const from = dateTime(t - APM_LINK_PAD_MS);
    const to = dateTime(t + APM_LINK_PAD_MS);
    return { from, to, raw: { from, to } };
  }, [ids.timestampMs, mountedAt]);
  const summary = useContract(query, tracesView?.datasourceUid ?? '', range);

  if (!tracesView || !sameSource || (!links.trace && !links.service)) {
    return null;
  }
  const s = summary.data;
  return (
    <div className={styles.wrap} data-testid="log-apm-links">
      <div className={styles.links}>
        {links.trace && (
          <LinkButton
            size="sm"
            variant="secondary"
            icon="gf-traces"
            href={links.trace}
            data-testid="log-open-trace-apm"
          >
            Open trace in APM
          </LinkButton>
        )}
        {links.service && (
          <LinkButton size="sm" variant="secondary" icon="apps" href={links.service} data-testid="log-open-service-apm">
            Service in APM
          </LinkButton>
        )}
      </div>
      {s && (
        <div className={styles.summary} data-testid="log-trace-summary">
          <Icon name="gf-traces" size="sm" />
          <span>
            {s.rootService} {s.rootName}
          </span>
          <span>{formatDuration(s.durationMs)}</span>
          <span>{s.spans} spans</span>
          <span className={s.errors > 0 ? styles.errors : undefined}>{s.errors} errors</span>
        </div>
      )}
    </div>
  );
}

function rowIds(row: LogRow, config: SourceConfig & { id?: string }, settings: ReturnType<typeof useApmSettings>) {
  const c = config.columns;
  const spanColumn = spanIdColumn(config, settings);
  return {
    traceId: text(row[CORE_ALIAS.traceId] ?? (c.traceId ? row[c.traceId] : undefined)),
    spanId: spanColumn ? text(row[spanColumn]) : undefined,
    service: text(row[CORE_ALIAS.serviceName] ?? (c.serviceName ? row[c.serviceName] : undefined)),
    timestampMs: toMillis(row[CORE_ALIAS.timestamp] ?? (c.timestamp ? row[c.timestamp] : undefined)),
  };
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function toMillis(ts: unknown): number | undefined {
  if (ts === null || ts === undefined) {
    return undefined;
  }
  const ms =
    typeof ts === 'number'
      ? ts
      : typeof ts === 'object'
        ? Number((ts as { valueOf(): unknown }).valueOf())
        : toUtc(String(ts)).valueOf();
  return Number.isFinite(ms) ? ms : undefined;
}

const getStyles = (theme: GrafanaTheme2) => ({
  wrap: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(0.5)};
    padding: ${theme.spacing(0.5, 1)};
  `,
  links: css`
    display: flex;
    gap: ${theme.spacing(1)};
    flex-wrap: wrap;
  `,
  summary: css`
    display: flex;
    gap: ${theme.spacing(1.5)};
    align-items: center;
    flex-wrap: wrap;
    font-size: ${theme.typography.bodySmall.fontSize};
    color: ${theme.colors.text.secondary};
  `,
  errors: css`
    color: ${theme.colors.error.text};
  `,
});
