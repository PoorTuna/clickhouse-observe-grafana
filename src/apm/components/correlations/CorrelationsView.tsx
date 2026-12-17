/**
 * Layout shared by the two correlation tabs (APM-LIC-06/07): the distribution card (chart, total,
 * Discover link, Help), the progress line with Refresh, and the results table whose row hover or
 * click overlays that value's latency histogram on the chart; `Filter` / `Exclude` add the value to
 * the shared search.
 */
import React, { useMemo, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { locationService } from '@grafana/runtime';
import { Alert, Badge, Button, Icon, IconButton, InteractiveTable, Switch, Toggletip, Tooltip, useStyles2 } from '@grafana/ui';
import { FieldValue, attributeExpression, pairKey } from '../../contracts/correlations';
import { GroupInput, LatencyDistribution } from '../../contracts/transaction';
import { Impact } from '../../correlations/stats';
import { CorrelationRun } from '../../correlations/useCorrelations';
import { ApmScope, discoverSpansUrl } from '../../handoff';
import { CorrelationChart } from './CorrelationChart';
import { FieldValuesPopover } from './FieldValuesPopover';

export type CorrelationKind = 'latency' | 'failed';

/** One row of either table. */
export interface CorrelationRow extends FieldValue {
  id: string;
  /** Correlation (latency) or normalised score (failed). */
  metric: number;
  impact: Impact | null;
  fallback: boolean;
  pValue?: number;
  failurePercentage?: number;
  successPercentage?: number;
}

interface Props {
  kind: CorrelationKind;
  group: GroupInput;
  scope: ApmScope;
  distribution: LatencyDistribution | undefined;
  distributionLoading: boolean;
  run: CorrelationRun<unknown>;
  rows: CorrelationRow[];
  onRefresh: () => void;
  onFilter: (expression: string, value: string, exclude: boolean) => void;
}

const HELP: Record<CorrelationKind, string[]> = {
  latency: [
    'Correlations help you discover which attributes are contributing to increased transaction response times or latency.',
    'The latency distribution chart visualizes the overall latency of the transactions. When you hover over attributes in the table, their latency distribution is added to the chart.',
    'The table is sorted by correlation coefficients that range from 0 to 1. Attributes with higher correlation values are more likely to contribute to high latency transactions.',
    'This analysis performs statistical searches across a large number of attributes. For large time ranges and services with high transaction throughput, this might take some time. Reduce the time range to improve performance.',
    'You can also add or remove filters to affect the queries in the APM app.',
  ],
  failed: [
    'Failed transaction correlations help you discover which attributes are most influential in distinguishing between transaction failures and successes.',
    'The table is sorted by scores, which are mapped to high, medium, or low impact levels. Attributes with high impact levels are more likely to contribute to failed transactions.',
    'Select a row to add its latency distribution to the chart; use the filter buttons to include or exclude an attribute value in the APM queries.',
  ],
};
const TITLES: Record<CorrelationKind, string> = { latency: 'Latency distribution', failed: 'Failed transactions latency distribution' };
const IMPACT_COLORS: Record<Impact, 'red' | 'orange' | 'darkgrey'> = { High: 'red', Medium: 'orange', Low: 'darkgrey', 'Very low': 'darkgrey' };
const MAX_VALUE_CHARS = 50;
const PAGE_SIZE = 10;

type Cell = { row: { original: CorrelationRow } };

export function CorrelationsView(p: Props) {
  const styles = useStyles2(getStyles);
  const [hovered, setHovered] = useState<string | undefined>();
  const [pinned, setPinned] = useState<string | undefined>();
  const [advanced, setAdvanced] = useState(false);
  const { rows, run, kind } = p;
  const activeId = hovered ?? pinned ?? rows[0]?.id;
  const active = rows.find((r) => r.id === activeId);
  const counts = active ? run.histograms.get(pairKey(active)) : undefined;
  const overlay = active && counts ? { label: `${active.field}:${active.value}`, counts } : undefined;

  const columns = useMemo(
    () => buildColumns(p, advanced, styles, setHovered, setPinned, pinned),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [p.kind, p.group, p.onFilter, advanced, styles, pinned]
  );
  const showEmpty = run.done && rows.length === 0;

  return (
    <div className={styles.wrap} data-testid={`apm-correlations-${kind}`}>
      <div className={styles.panel}>
        <div className={styles.header}>
          <h3 className={styles.title}>{TITLES[kind]}</h3>
          <Tooltip content="Distribution of the transactions of this group by latency. Both axes are logarithmic.">
            <Icon name="info-circle" size="sm" className={styles.muted} />
          </Tooltip>
          {p.distribution && <span className={styles.subtitle}>{p.distribution.total.toLocaleString('en-US')} total transactions</span>}
          <div className={styles.right}>
            <Button size="sm" variant="secondary" icon="compass" onClick={() => locationService.push(discoverSpansUrl(p.scope))}>
              Open in Discover
            </Button>
            <Toggletip title={kind === 'latency' ? 'Latency correlations' : 'Failed transaction correlations'} content={<Help kind={kind} />} closeButton placement="bottom-end">
              <Button size="sm" variant="secondary" icon="question-circle">
                Help
              </Button>
            </Toggletip>
          </div>
        </div>
        <CorrelationChart data={p.distribution} loading={p.distributionLoading} showFailed={kind === 'failed'} overlay={overlay} />
      </div>

      <div className={styles.panel}>
        <div className={styles.header}>
          <h3 className={styles.title}>Correlations</h3>
          <div className={styles.progress} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(run.progress * 100)}>
            <div className={styles.progressBar} style={{ width: `${Math.round(run.progress * 100)}%` }} />
          </div>
          <span className={styles.muted} data-testid="apm-correlations-progress">
            Progress: {Math.round(run.progress * 100)}%
          </span>
          {run.done && (
            <Button size="sm" variant="secondary" icon="sync" onClick={p.onRefresh}>
              Refresh
            </Button>
          )}
          {kind === 'failed' && (
            <label className={styles.advanced}>
              <Switch value={advanced} onChange={(e) => setAdvanced(e.currentTarget.checked)} aria-label="Advanced statistics" />
              Advanced statistics
            </label>
          )}
        </div>
        {run.error && (
          <Alert severity="error" title="The correlations could not be computed">
            {run.error}
          </Alert>
        )}
        {showEmpty ? (
          <div className={styles.empty} data-testid="apm-correlations-empty">
            <strong>No significant correlations</strong>
            <div>Correlations are only identified if they have significant impact.</div>
            <div>Try selecting another time range or removing any added filters.</div>
          </div>
        ) : (
          rows.length > 0 && (
            <div onMouseLeave={() => setHovered(undefined)}>
              <InteractiveTable
                columns={columns}
                data={rows}
                getRowId={(r: CorrelationRow) => r.id}
                pageSize={PAGE_SIZE}
                initialSortBy={[{ id: 'metric', desc: true }]}
              />
            </div>
          )
        )}
      </div>
    </div>
  );
}

function buildColumns(
  p: Props,
  advanced: boolean,
  styles: ReturnType<typeof getStyles>,
  setHovered: (id: string | undefined) => void,
  setPinned: (updater: (id: string | undefined) => string | undefined) => void,
  pinned: string | undefined
) {
  const hover = (r: CorrelationRow, content: React.ReactNode) => (
    <div
      className={r.id === pinned ? styles.pinnedCell : styles.cell}
      onMouseEnter={() => setHovered(r.id)}
      onFocus={() => setHovered(r.id)}
      onClick={() => setPinned((cur) => (cur === r.id ? undefined : r.id))}
    >
      {content}
    </div>
  );
  const sort = (pick: (r: CorrelationRow) => number | string) => (a: { original: CorrelationRow }, b: { original: CorrelationRow }) => {
    const x = pick(a.original);
    const y = pick(b.original);
    return x === y ? 0 : x > y ? 1 : -1;
  };
  const cols = [
    {
      id: 'metric',
      header: p.kind === 'latency' ? 'Correlation' : 'Score',
      sortType: sort((r) => r.metric),
      sortDescFirst: true,
      cell: ({ row }: Cell) => hover(row.original, row.original.metric.toFixed(2)),
    },
    {
      id: 'impact',
      header: 'Impact',
      sortType: sort((r) => r.metric),
      sortDescFirst: true,
      cell: ({ row }: Cell) => hover(row.original, row.original.impact && <Badge text={row.original.impact} color={IMPACT_COLORS[row.original.impact]} />),
    },
    {
      id: 'field',
      header: 'Field name',
      sortType: sort((r) => r.field),
      cell: ({ row }: Cell) =>
        hover(
          row.original,
          <span className={styles.fieldName}>
            <span onClick={(e) => e.stopPropagation()}>
              <FieldValuesPopover group={p.group} field={row.original.field} scope={row.original.scope} />
            </span>
            {row.original.field}
          </span>
        ),
    },
    {
      id: 'value',
      header: 'Field value',
      sortType: sort((r) => r.value),
      cell: ({ row }: Cell) => hover(row.original, truncate(row.original.value)),
    },
    ...(advanced
      ? [
          { id: 'pValue', header: 'p-value', cell: ({ row }: Cell) => hover(row.original, row.original.pValue?.toPrecision(3) ?? '') },
          { id: 'failure', header: 'Failure %', cell: ({ row }: Cell) => hover(row.original, percent(row.original.failurePercentage)) },
          { id: 'success', header: 'Success %', cell: ({ row }: Cell) => hover(row.original, percent(row.original.successPercentage)) },
        ]
      : []),
    {
      id: 'filter',
      header: 'Filter',
      cell: ({ row }: Cell) => <FilterButtons row={row.original} onFilter={p.onFilter} />,
    },
  ];
  return cols;
}

function FilterButtons({ row, onFilter }: { row: CorrelationRow; onFilter: Props['onFilter'] }) {
  const expression = attributeExpression(row);
  return (
    <span>
      <IconButton name="plus-circle" size="md" aria-label="Filter" title={`Filter for ${row.field}: ${row.value}`} onClick={() => onFilter(expression, row.value, false)} />
      <IconButton name="minus-circle" size="md" aria-label="Exclude" title={`Exclude ${row.field}: ${row.value}`} onClick={() => onFilter(expression, row.value, true)} />
    </span>
  );
}

function Help({ kind }: { kind: CorrelationKind }) {
  const styles = useStyles2(getStyles);
  return (
    <div className={styles.help}>
      {HELP[kind].map((t) => (
        <p key={t}>{t}</p>
      ))}
    </div>
  );
}

function truncate(value: string): string {
  return value.length > MAX_VALUE_CHARS ? `${value.slice(0, MAX_VALUE_CHARS)}…` : value;
}

function percent(share: number | undefined): string {
  return share === undefined ? '' : `${(share * 100).toFixed(1)}%`;
}

const getStyles = (theme: GrafanaTheme2) => ({
  wrap: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(2)};
  `,
  panel: css`
    padding: ${theme.spacing(1, 1.5)};
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.background.primary};
    overflow-x: auto;
  `,
  header: css`
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: ${theme.spacing(1)};
    margin-bottom: ${theme.spacing(1)};
  `,
  title: css`
    margin: 0;
    font-size: ${theme.typography.h6.fontSize};
    font-weight: ${theme.typography.fontWeightMedium};
  `,
  subtitle: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  muted: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  right: css`
    display: flex;
    gap: ${theme.spacing(1)};
    margin-left: auto;
  `,
  progress: css`
    width: 160px;
    height: 6px;
    border-radius: 3px;
    background: ${theme.colors.background.secondary};
    overflow: hidden;
  `,
  progressBar: css`
    height: 100%;
    background: ${theme.colors.primary.main};
    transition: width 0.2s;
  `,
  advanced: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
    margin-left: auto;
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  empty: css`
    padding: ${theme.spacing(4)};
    text-align: center;
    color: ${theme.colors.text.secondary};
  `,
  cell: css`
    cursor: pointer;
  `,
  pinnedCell: css`
    cursor: pointer;
    font-weight: ${theme.typography.fontWeightMedium};
  `,
  fieldName: css`
    display: inline-flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
  `,
  help: css`
    max-width: 420px;
    p {
      margin: 0 0 ${theme.spacing(1)};
    }
  `,
});
