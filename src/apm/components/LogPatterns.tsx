/**
 * Log patterns table and its details flyout (APM-LOGS-04): pattern, events, change type / change at,
 * timeline, and per-row actions (filter for / filter out the pattern, details). The flyout lists
 * the pattern's own events with exactly the table's scope, so its count matches the row.
 */
import React, { useMemo } from 'react';
import { css } from '@emotion/css';
import { dateTime, GrafanaTheme2 } from '@grafana/data';
import { Badge, Drawer, IconButton, InteractiveTable, Stack, useStyles2, useTheme2 } from '@grafana/ui';
import { useApm } from '../ApmContext';
import { logEventsQuery, LogPattern, LogsScope, PatternChange, patternCondition } from '../contracts/logs';
import { useContract } from '../contracts/useContract';
import { LogsPanel } from './LogsPanel';
import { Spark } from './Spark';

const PATTERNS_PAGE_SIZE = 25;
const DETAILS_HEIGHT = 480;
const CHANGE_LABEL: Record<PatternChange, string> = { spike: 'Spike', step: 'Step change', none: 'No change' };
const TIME_FORMAT = 'YYYY-MM-DD HH:mm:ss';
export const SAMPLE_LABEL = 'Based on a 30% sample of the logs in this range.';

interface TableProps {
  patterns?: LogPattern[];
  loading: boolean;
  sampled: boolean;
  onFilter: (pattern: string, exclude: boolean) => void;
  onDetails: (pattern: LogPattern) => void;
}

export function PatternsTable({ patterns, loading, sampled, onFilter, onDetails }: TableProps) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const columns = useMemo(
    () => [
      {
        id: 'pattern',
        header: 'Pattern',
        cell: ({ row }: { row: { original: LogPattern } }) => <code className={styles.pattern}>{row.original.pattern || '(empty body)'}</code>,
      },
      { id: 'count', header: 'Events', sortType: 'number' as const, sortDescFirst: true },
      {
        id: 'change',
        header: 'Change type',
        cell: ({ row }: { row: { original: LogPattern } }) => CHANGE_LABEL[row.original.change],
      },
      {
        id: 'changeAt',
        header: 'Change at',
        cell: ({ row }: { row: { original: LogPattern } }) =>
          row.original.changeAt === undefined ? '-' : dateTime(row.original.changeAt).format(TIME_FORMAT),
      },
      {
        id: 'timeline',
        header: 'Timeline',
        cell: ({ row }: { row: { original: LogPattern } }) => (
          <Spark
            times={row.original.timeline.map((_, i) => i)}
            values={row.original.timeline}
            color={theme.visualization.getColorByName(row.original.change === 'none' ? 'blue' : 'red')}
          />
        ),
      },
      {
        id: 'actions',
        header: '',
        cell: ({ row }: { row: { original: LogPattern } }) => (
          <Stack gap={0.5} wrap="nowrap">
            <IconButton name="search-plus" tooltip="Filter for pattern" onClick={() => onFilter(row.original.pattern, false)} />
            <IconButton name="search-minus" tooltip="Filter out pattern" onClick={() => onFilter(row.original.pattern, true)} />
            <IconButton name="info-circle" tooltip="Pattern details" onClick={() => onDetails(row.original)} />
          </Stack>
        ),
      },
    ],
    [styles, theme, onFilter, onDetails]
  );
  if (patterns && patterns.length === 0) {
    return <div className={styles.empty}>No log patterns in this time range.</div>;
  }
  return (
    <div className={loading ? styles.stale : undefined} data-testid="apm-logs-patterns">
      {sampled && (
        <div className={styles.note} data-testid="apm-logs-sample-note">
          {SAMPLE_LABEL}
        </div>
      )}
      <InteractiveTable
        columns={columns}
        data={patterns ?? []}
        getRowId={(p: LogPattern) => p.pattern}
        pageSize={PATTERNS_PAGE_SIZE}
        initialSortBy={[{ id: 'count', desc: true }]}
      />
    </div>
  );
}

interface FlyoutProps {
  pattern: LogPattern;
  scope: LogsScope;
  onClose: () => void;
  /** Hands the pattern's scope to Discover. */
  onDiscover: (pattern: LogPattern) => void;
}

export function PatternFlyout({ pattern, scope, onClose, onDiscover }: FlyoutProps) {
  const styles = useStyles2(getStyles);
  const { search, refreshNonce } = useApm();
  const scoped: LogsScope = { ...scope, conditions: [...scope.conditions, patternCondition(scope.view, pattern.pattern)] };
  const events = useContract(logEventsQuery(scoped), scope.view.datasourceUid, search.timeRange, refreshNonce);
  return (
    <Drawer title="Pattern details" subtitle={pattern.pattern || '(empty body)'} onClose={onClose} size="lg">
      <div className={styles.flyout} data-testid="apm-logs-pattern-flyout">
        <Stack gap={1} alignItems="center">
          <Badge color={pattern.change === 'none' ? 'blue' : 'red'} text={`${pattern.count} events`} />
          <Badge color="purple" text={CHANGE_LABEL[pattern.change]} />
          {pattern.changeAt !== undefined && <span className={styles.note}>{`Change at ${dateTime(pattern.changeAt).format(TIME_FORMAT)}`}</span>}
          <IconButton name="compass" tooltip="Open in Discover" onClick={() => onDiscover(pattern)} />
        </Stack>
        {events.error ? (
          <div className={styles.empty}>{events.error}</div>
        ) : (
          <LogsPanel events={events.data ?? []} timeRange={search.timeRange} order="desc" height={DETAILS_HEIGHT} />
        )}
      </div>
    </Drawer>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  pattern: css`
    white-space: pre-wrap;
    word-break: break-word;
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
  flyout: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(1.5)};
  `,
});
