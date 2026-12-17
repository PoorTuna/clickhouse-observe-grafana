import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { lensFieldOf } from '../../lens/handoff';
import { isLensField } from '../../lens/suggest';
import { css } from '@emotion/css';
import { GrafanaTheme2, TimeRange } from '@grafana/data';
import { Button, Icon, RadioButtonGroup, useStyles2, useTheme2 } from '@grafana/ui';
import { FieldModel, isBreakdownField } from '../../sql/fieldModel';
import { FIELD_TYPE_ICONS } from './fieldIcons';
import { fieldTypeColor } from './fieldTypeColors';
import { buildWhereConditions, SamplePlan, SAMPLE_SLICES } from '../../sql/queryBuilder';
import { buildFieldIndex } from '../../sql/fields';
import {
  buildValuesCacheKey,
  fetchFieldValuesWithTotal,
  fetchNumericStats,
  isValuesCacheEntryFresh,
  NumericStats,
  valuesCache,
} from '../../sql/kql/_values';
import { copyToClipboard, fieldActions, valueActions } from '../../actions/registry';
import { ActionIconButton } from '../../actions/ActionIconButton';
import { FilterPill, LogsQueryState, SourceConfig } from '../../types';
import { errMsg } from '../../errMsg';
import { SourceConfigContext } from '../App/App';
import { useFields } from '../FieldsContext';
import { breakAtDots } from '../../utils/breakAtDots';
import { fetchFieldStatsFullScan, fetchTimeFieldExact, FieldStats, FullScanResult } from '../../sql/fieldStats';
import { HIGH_CARDINALITY_HINT, isHighCardinality, samplePlanSuffix } from '../../sql/samplePlan';
import { scanCaption } from '../../sql/fullScan';

interface TopValue {
  value: string;
  count: number;
  pct: number;
}

/** Same field+filter context used by the KQL autocomplete cache key (kql/_values.ts) — this
 *  popover shares that cache (via valuesCache/buildValuesCacheKey) so the two never disagree on
 *  a field's top values, they just format the request options differently (whole-page filter
 *  state vs. a single arbitrary cacheKey string). */
function toValuesOpts(config: SourceConfig, queryState: LogsQueryState, timeRange: TimeRange, fieldIndex: ReturnType<typeof buildFieldIndex>) {
  return {
    table: config.logsTable,
    conditions: buildWhereConditions(config, queryState, fieldIndex),
    timeRange,
    cacheKey: JSON.stringify([queryState.search, queryState.filters]),
    limit: 10,
    sampleSize: STATS_SAMPLE_SIZE,
    // Sample across the whole time range, not just the newest rows (R12-FSTATS).
    spread: true,
  };
}

/** Rows the popover's statistics are computed from (spec DISC-SIDEBAR-02: 5,000 sample records). */
export const STATS_SAMPLE_SIZE = 5000;

/** "Calculated from N sample records." only when the sample cap was reached; fewer rows means
 *  every matching row was used, so the caption says so ("N records"). A sample drawn across the
 *  range says so: "... across the time range." A sliced plan that returned fewer rows than one
 *  slice's cap truncated no slice, so it used every matching row (the plan is chosen from a
 *  row estimate that can't see filter selectivity) and is captioned exact. Native SAMPLE never is. */
export function sampleCaption(verb: string, n: number, sampleSize: number, plan?: SamplePlan['kind']): string {
  const exact =
    plan === 'native' ? false : plan === 'sliced' ? n < sampleSize / SAMPLE_SLICES : n < sampleSize;
  const spread = !exact && (plan === 'sliced' || plan === 'native');
  const noun = !exact ? 'sample records' : n === 1 ? 'record' : 'records';
  return `${verb} from ${n.toLocaleString()} ${noun}${spread ? samplePlanSuffix(plan) : ''}.`;
}

type StatsView = 'top' | 'distribution';

const formatNum = (n: number) =>
  Number.isInteger(n) ? n.toLocaleString() : n.toLocaleString(undefined, { maximumFractionDigits: 2 });

interface FieldStatsPopoverProps {
  field: FieldModel;
  queryState: LogsQueryState;
  timeRange: TimeRange;
  onAddFilter: (f: FilterPill) => void;
  onAddColumn: () => void;
  isSelected: boolean;
  /** Break the histogram down by this field; omitted -> no breakdown action. */
  onSetBreakdown?: (field: FieldModel) => void;
  /** Open this field on the Visualize page (LENS hand-off); absent = no Visualize button. */
  onVisualize?: (field: FieldModel) => void;
  /** A drilled Map key: back to the key list of `label` (rendered inside the panel). */
  back?: { label: string; onBack: () => void };
  /** Pin to / unpin from "Popular fields"; `locked` = pinned by the admin (shown, not toggleable). */
  pin?: { pinned: boolean; locked: boolean; onToggle: () => void };
}

export function FieldStatsPopover({
  field,
  queryState,
  timeRange,
  onAddFilter,
  onAddColumn,
  isSelected,
  onSetBreakdown,
  onVisualize,
  back,
  pin,
}: FieldStatsPopoverProps) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const config: SourceConfig = useContext(SourceConfigContext);
  // Same discovered-fields index every other WHERE-builder call site threads through (see
  // LogsExplorer's fieldIndex / hydratePage) — without it, a filter on a Map/JSON field falls
  // back to resolveField's unindexed heuristics here while the rest of the page resolves it
  // correctly, so this popover's top-values could silently reflect a different WHERE clause than
  // what's actually applied to the grid.
  const { fields } = useFields();
  const fieldIndex = useMemo(() => buildFieldIndex(fields), [fields]);
  const [values, setValues] = useState<TopValue[]>([]);
  const [total, setTotal] = useState(0);
  const [ndistinct, setNdistinct] = useState(0);
  const [plan, setPlan] = useState<SamplePlan['kind'] | undefined>(undefined);
  // Date fields: count and range over every matching record, no sampling.
  const isTime = field.type === 'time' && field.source !== 'map';
  const [timeExact, setTimeExact] = useState<FieldStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    if (!config.datasourceUid) {
      return;
    }

    const opts = toValuesOpts(config, queryState, timeRange, fieldIndex);
    if (isTime) {
      setLoading(true);
      setError(null);
      setTimeExact(null);
      try {
        const exact = await fetchTimeFieldExact(config, { sqlExpr: field.sqlExpr, numeric: false, time: true }, opts);
        if (!mountedRef.current) {
          return;
        }
        if (exact) {
          setTimeExact(exact);
          setLoading(false);
          return;
        }
      } catch (e) {
        if (mountedRef.current) {
          setError(errMsg(e));
          setLoading(false);
        }
        return;
      }
      // Time limit hit: fall through to the sampled values.
    }
    const key = buildValuesCacheKey(config.datasourceUid, field.sqlExpr, timeRange, opts);
    const cached = valuesCache.get(key);
    if (cached && isValuesCacheEntryFresh(cached)) {
      setValues(cached.values.map((v) => ({ ...v, pct: cached.total > 0 ? (v.count / cached.total) * 100 : 0 })));
      setTotal(cached.total);
      setNdistinct(cached.ndistinct ?? 0);
      setPlan(cached.plan);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      // Not loadFieldValuesWithTotal (which swallows a query failure into an empty result, right
      // for autocomplete) — this popover shows a real error banner on failure, so it needs the
      // throwing fetch and does its own cache write.
      const { values: rawValues, total: sampleTotal, ndistinct: nd, plan: samplePlan } = await fetchFieldValuesWithTotal(config, field.sqlExpr, opts);
      if (!mountedRef.current) {
        return;
      }

      const mapped: TopValue[] = rawValues.map((v) => ({
        ...v,
        pct: sampleTotal > 0 ? (v.count / sampleTotal) * 100 : 0,
      }));

      valuesCache.set(key, { values: rawValues, total: sampleTotal, ndistinct: nd, plan: samplePlan, fetchedAt: Date.now() });
      setValues(mapped);
      setTotal(sampleTotal);
      setNdistinct(nd ?? 0);
      setPlan(samplePlan);
    } catch (e) {
      if (mountedRef.current) {
        setError(errMsg(e));
      }
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [config, field.sqlExpr, queryState, timeRange, fieldIndex, isTime]);

  // load() fetches top values async and mirrors the result into state — an external fetch
  // synced to React, not a render-time update.
  useEffect(() => {
    mountedRef.current = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    return () => {
      mountedRef.current = false;
    };
  }, [load]);

  // Numeric fields: Top values | Distribution (DISC-SIDEBAR-02). Distribution loads on demand.
  const isNumeric = field.type === 'number';
  const [view, setView] = useState<StatsView>('top');
  // Results are stored with the request they answer; anything for an older request renders as
  // "Loading…", so a refetch never shows the previous query's numbers (or error) as current.
  const numericKey = useMemo(
    () =>
      JSON.stringify([field.sqlExpr, config.datasourceUid, config.logsTable, queryState.search, queryState.filters, timeRange.from.valueOf(), timeRange.to.valueOf()]),
    [field.sqlExpr, config.datasourceUid, config.logsTable, queryState.search, queryState.filters, timeRange]
  );
  const [numericResult, setNumericResult] = useState<{ key: string; stats?: NumericStats; error?: string } | null>(null);
  useEffect(() => {
    if (!isNumeric || view !== 'distribution' || !config.datasourceUid) {
      return;
    }
    let cancelled = false;
    const opts = toValuesOpts(config, queryState, timeRange, fieldIndex);
    fetchNumericStats(config, field.sqlExpr, opts).then(
      (stats) => !cancelled && setNumericResult({ key: numericKey, stats }),
      (e) => !cancelled && setNumericResult({ key: numericKey, error: errMsg(e) })
    );
    return () => {
      cancelled = true;
    };
  }, [isNumeric, view, config, field.sqlExpr, queryState, timeRange, fieldIndex, numericKey]);
  const current = numericResult?.key === numericKey ? numericResult : null;

  // "Scan full range" (R5-SAMPLING): the same stats over every matching row of the time range,
  // budgeted; the caption says whether the scan was complete or partial. Tied to the request it
  // answers (numericKey), so a new search / filter / time range falls back to the sample.
  const [scan, setScan] = useState<{ key: string; result?: FullScanResult; error?: string } | null>(null);
  const scanCurrent = scan?.key === numericKey ? scan : null;
  const scanStats = scanCurrent?.result?.stats[0];
  const runScan = () => {
    if (!config.datasourceUid) {
      return;
    }
    const key = numericKey;
    setScan({ key });
    const opts = toValuesOpts(config, queryState, timeRange, fieldIndex);
    fetchFieldStatsFullScan(config, [{ sqlExpr: field.sqlExpr, numeric: isNumeric }], {
      table: opts.table,
      conditions: opts.conditions,
      timeRange,
    }).then(
      (result) => mountedRef.current && setScan((prev) => (prev?.key === key ? { key, result } : prev)),
      (e) => mountedRef.current && setScan((prev) => (prev?.key === key ? { key, error: errMsg(e) } : prev))
    );
  };
  const scanApprox = scanStats?.approximate ? ' Counts are approximate.' : '';
  const scanLine = scanCurrent?.result ? scanCaption(scanCurrent.result.status) + scanApprox : null;
  const shownValues: TopValue[] = scanStats
    ? scanStats.top.map((t) => ({ ...t, pct: scanStats.docs > 0 ? (t.count / scanStats.docs) * 100 : 0 }))
    : values;
  const num = scanStats?.numeric;
  const scanNumeric: NumericStats | null = num
    ? {
        ...num,
        buckets: num.hist
          ? num.hist.bars.map((bar) => ({
              from: Number.isFinite(bar.from) ? bar.from : num.min,
              to: Number.isFinite(bar.to) ? bar.to : num.max,
              count: bar.count,
            }))
          : [{ from: num.min, to: num.max, count: num.count }],
      }
    : null;
  const scanControls = (
    <div className={styles.scanRow}>
      {scanCurrent && !scanCurrent.result && !scanCurrent.error ? (
        <span className={styles.caption}>Scanning the full time range…</span>
      ) : (
        <Button size="sm" variant="secondary" fill="text" icon="search" onClick={runScan}>
          Scan full range
        </Button>
      )}
      {scanCurrent?.error && <div className={styles.errorText}>{scanCurrent.error}</div>}
    </div>
  );

  const headerActions = useMemo(
    () =>
      fieldActions(
        { field: field.sqlExpr },
        {
          copyText: copyToClipboard,
          setBreakdown: onSetBreakdown && isBreakdownField(field) ? () => onSetBreakdown(field) : undefined,
          visualize: onVisualize && isLensField(lensFieldOf(field)) ? () => onVisualize(field) : undefined,
        },
        ['visualize', 'breakdown']
      ),
    [field, onSetBreakdown, onVisualize]
  );

  const typeIcon = FIELD_TYPE_ICONS[field.type] ?? 'question-circle';

  return (
    <div className={styles.panel}>
      {back && (
        <button type="button" className={styles.backBtn} onClick={back.onBack} aria-label={`Back to ${back.label} keys`}>
          <Icon name="angle-left" size="xs" />
          <span className={styles.backLabel}>{back.label}</span>
        </button>
      )}
      {/* Header: type icon + field name (wraps at dots instead of truncating) */}
      <div className={styles.header}>
        <div className={styles.headerLeft}>
          <Icon
            name={typeIcon as any}
            size="sm"
            className={styles.headerIcon}
            style={{ color: fieldTypeColor(theme, field.type) }}
          />
          <span className={styles.fieldName} title={field.displayName}>
            {breakAtDots(field.displayName)}
          </span>
        </div>
        {headerActions.map((a) => (
          <ActionIconButton key={a.id} action={a} />
        ))}
        {pin && (
          <button
            type="button"
            className={`${styles.colBtn} ${pin.pinned ? styles.colBtnActive : ''}`}
            onClick={pin.onToggle}
            disabled={pin.locked}
            aria-pressed={pin.pinned}
            aria-label={
              pin.locked
                ? `${field.displayName} is pinned by admin`
                : pin.pinned
                  ? `Unpin ${field.displayName} from popular fields`
                  : `Pin ${field.displayName} to popular fields`
            }
            title={pin.locked ? 'Pinned by admin' : pin.pinned ? 'Unpin from popular fields' : 'Pin to popular fields'}
          >
            <Icon name={pin.locked ? 'lock' : 'gf-pin'} size="sm" />
          </button>
        )}
        <button
          className={`${styles.colBtn} ${isSelected ? styles.colBtnActive : ''}`}
          onClick={onAddColumn}
          title={isSelected ? 'Remove column' : 'Add as column'}
        >
          <Icon name={isSelected ? 'minus' : 'plus'} size="sm" />
          {isSelected ? ' Remove' : ' Add column'}
        </button>
      </div>

      {/* Field type subheader */}
      <div className={styles.typeLabel}>{field.type}</div>

      {isNumeric ? (
        <RadioButtonGroup<StatsView>
          size="sm"
          fullWidth
          className={styles.viewToggle}
          options={[
            { label: 'Top values', value: 'top' },
            { label: 'Distribution', value: 'distribution' },
          ]}
          value={view}
          onChange={setView}
        />
      ) : (
        <div className={styles.sectionLabel}>Top values</div>
      )}

      {view === 'distribution' && (
        <>
          <NumericDistribution
            stats={scanNumeric ?? current?.stats ?? null}
            error={current?.error ?? null}
            styles={styles}
            caption={scanNumeric && scanLine ? scanLine : undefined}
            plan={plan}
          />
          {scanLine && !scanNumeric && <div className={styles.caption}>{scanLine}</div>}
          {scanControls}
        </>
      )}

      {view === 'top' && timeExact && !loading && !error && (
        <div data-testid="time-field-exact">
          {timeExact.docs > 0 && timeExact.range ? (
            <div className={styles.summary}>
              <span>earliest {timeExact.range.min}</span>
              <span>latest {timeExact.range.max}</span>
            </div>
          ) : (
            <div className={styles.empty}>No field data for the current search</div>
          )}
          <div className={styles.caption}>{sampleCaption('Calculated', timeExact.sampled, Infinity)}</div>
        </div>
      )}
      {view === 'top' && loading && <div className={styles.loading}>Loading…</div>}
      {view === 'top' && error && <div className={styles.errorText}>{error}</div>}
      {view === 'top' && !timeExact && !loading && !error && shownValues.length === 0 && (
        <div className={styles.empty}>No field data for the current search</div>
      )}

      {view === 'top' &&
        !timeExact &&
        !loading &&
        !error &&
        shownValues.map((v) => (
          // Kibana layout: value, percentage and always-visible (+)/(−) filter buttons, with a bar
          // gauge of the share underneath.
          <div key={v.value} className={styles.valueRow} title={`${v.count.toLocaleString()} records`} data-testid="top-value-row">
            <div className={styles.row}>
              <span className={styles.value}>{v.value || '(empty)'}</span>
              <span className={styles.pct}>{v.pct.toFixed(1)}%</span>
              <div className={styles.filterBtns}>
                {valueActions(
                  { field: field.sqlExpr, value: v.value },
                  { addFilter: onAddFilter, copyText: copyToClipboard },
                  ['filterFor', 'filterOut']
                ).map((a) => (
                  <button key={a.id} className={styles.filterBtn} title={a.ariaLabel} aria-label={a.ariaLabel} onClick={a.run}>
                    <Icon name={a.id === 'filterFor' ? 'plus-circle' : 'minus-circle'} size="sm" />
                  </button>
                ))}
              </div>
            </div>
            <div className={styles.gauge} aria-hidden="true">
              <div className={styles.gaugeFill} style={{ width: `${Math.max(1, v.pct)}%` }} />
            </div>
          </div>
        ))}

      {/* "Calculated from N records" caption */}
      {view === 'top' && !timeExact && !loading && !error && !scanLine && total > 0 && isHighCardinality({ distinct: ndistinct, total, topCount: values.reduce((a, v) => a + v.count, 0) }) && (
        <div className={styles.caption} data-testid="high-cardinality-hint">
          {HIGH_CARDINALITY_HINT}
        </div>
      )}
      {view === 'top' && !timeExact && !loading && !error && (scanLine || total > 0) && (
        <div className={styles.caption}>{scanLine ?? sampleCaption('Calculated', total, STATS_SAMPLE_SIZE, plan)}</div>
      )}
      {view === 'top' && !timeExact && !loading && !error && scanControls}
    </div>
  );
}

/** 10-bucket distribution + min / median / max for a numeric field. */
function NumericDistribution({
  stats,
  error,
  styles,
  caption,
  plan,
}: {
  stats: NumericStats | null;
  error: string | null;
  styles: ReturnType<typeof getStyles>;
  /** Replaces the sample caption (full-range scan). */
  caption?: string;
  plan?: SamplePlan['kind'];
}) {
  if (error) {
    return <div className={styles.errorText}>{error}</div>;
  }
  if (!stats) {
    return <div className={styles.loading}>Loading…</div>;
  }
  if (stats.count === 0) {
    return <div className={styles.empty}>No numeric values in the sample</div>;
  }
  const peak = Math.max(...stats.buckets.map((b) => b.count), 1);
  return (
    <div data-testid="numeric-distribution">
      <div className={styles.summary}>
        <span>min {formatNum(stats.min)}</span>
        <span>median {formatNum(stats.median)}</span>
        <span>max {formatNum(stats.max)}</span>
      </div>
      {stats.buckets.map((b, i) => (
        <div
          key={i}
          className={styles.row}
          title={`${formatNum(b.from)} – ${formatNum(b.to)}: ${b.count.toLocaleString()} records`}
          aria-label={`${formatNum(b.from)} to ${formatNum(b.to)}: ${b.count} records`}
        >
          <div className={styles.barBg} style={{ width: `${b.count > 0 ? Math.max(2, (b.count / peak) * 100) : 0}%` }} />
          <span className={styles.value}>{formatNum(b.from)}</span>
          <span className={styles.pct}>{b.count.toLocaleString()}</span>
        </div>
      ))}
      <div className={styles.caption}>{caption ?? sampleCaption('Calculated', stats.count, STATS_SAMPLE_SIZE, plan)}</div>
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  viewToggle: css`
    margin: ${theme.spacing(1, 0, 0.5)};
  `,
  summary: css`
    display: flex;
    justify-content: space-between;
    font-family: ${theme.typography.fontFamilyMonospace};
    font-size: ${theme.typography.bodySmall.fontSize};
    color: ${theme.colors.text.secondary};
    margin: ${theme.spacing(0.5, 0)};
  `,
  panel: css`
    width: 340px;
    padding: ${theme.spacing(1.5)};
    background: ${theme.colors.background.primary};
    border: 1px solid ${theme.colors.border.medium};
    border-radius: ${theme.shape.radius.default};
    box-shadow: ${theme.shadows.z2};
    font-size: ${theme.typography.body.fontSize};
  `,
  header: css`
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: ${theme.spacing(1)};
    margin-bottom: 2px;
  `,
  headerLeft: css`
    display: flex;
    align-items: flex-start;
    gap: ${theme.spacing(0.5)};
    min-width: 0;
    flex: 1;
  `,
  backBtn: css`
    display: flex;
    align-items: center;
    gap: 2px;
    max-width: 100%;
    margin-bottom: ${theme.spacing(0.5)};
    padding: 2px 4px;
    background: transparent;
    border: none;
    border-radius: ${theme.shape.radius.default};
    cursor: pointer;
    color: ${theme.colors.text.secondary};
    font-size: 13px;
    font-family: ${theme.typography.fontFamilyMonospace};
    &:hover {
      color: ${theme.colors.text.primary};
      background: ${theme.colors.action.hover};
    }
  `,
  backLabel: css`
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  `,
  headerIcon: css`
    flex-shrink: 0;
  `,
  fieldName: css`
    font-weight: ${theme.typography.fontWeightMedium};
    color: ${theme.colors.text.primary};
    min-width: 0;
    overflow-wrap: break-word;
    font-family: ${theme.typography.fontFamilyMonospace};
  `,
  colBtn: css`
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px 6px;
    border: 1px solid ${theme.colors.border.medium};
    border-radius: ${theme.shape.radius.default};
    background: transparent;
    color: ${theme.colors.text.secondary};
    cursor: pointer;
    font-size: 13px;
    white-space: nowrap;
    flex-shrink: 0;
    &:hover {
      background: ${theme.colors.action.hover};
      color: ${theme.colors.text.primary};
    }
  `,
  colBtnActive: css`
    border-color: ${theme.colors.primary.border};
    color: ${theme.colors.primary.text};
  `,
  typeLabel: css`
    color: ${theme.colors.text.disabled};
    font-size: 13px;
    margin-bottom: ${theme.spacing(1)};
    text-transform: capitalize;
  `,
  sectionLabel: css`
    font-weight: ${theme.typography.fontWeightMedium};
    color: ${theme.colors.text.secondary};
    font-size: 13px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    margin-bottom: ${theme.spacing(0.5)};
  `,
  loading: css`
    color: ${theme.colors.text.secondary};
    padding: ${theme.spacing(1)} 0;
    text-align: center;
  `,
  errorText: css`
    color: ${theme.colors.error.text};
    padding: ${theme.spacing(0.5)} 0;
  `,
  empty: css`
    color: ${theme.colors.text.secondary};
    padding: ${theme.spacing(0.5)} 0;
  `,
  row: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
    position: relative;
    padding: 3px 0;
    overflow: hidden;
    border-radius: 2px;
  `,
  valueRow: css`
    padding-bottom: ${theme.spacing(0.5)};
  `,
  gauge: css`
    height: 4px;
    border-radius: 2px;
    background: ${theme.colors.background.secondary};
    overflow: hidden;
  `,
  gaugeFill: css`
    height: 100%;
    background: ${theme.colors.primary.main};
  `,
  barBg: css`
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    background: ${theme.colors.primary.transparent};
    border-radius: 2px;
    z-index: 0;
    pointer-events: none;
  `,
  value: css`
    position: relative;
    z-index: 1;
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: ${theme.colors.text.primary};
    font-family: ${theme.typography.fontFamilyMonospace};
    font-size: 13px;
  `,
  pct: css`
    position: relative;
    z-index: 1;
    color: ${theme.colors.text.secondary};
    min-width: 38px;
    text-align: right;
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  `,
  filterBtns: css`
    position: relative;
    z-index: 1;
    display: flex;
    gap: 2px;
    flex-shrink: 0;
  `,
  filterBtn: css`
    background: transparent;
    border: none;
    border-radius: ${theme.shape.radius.default};
    cursor: pointer;
    padding: 2px;
    color: ${theme.colors.text.secondary};
    display: flex;
    align-items: center;
    &:hover,
    &:focus-visible {
      color: ${theme.colors.text.primary};
      background: ${theme.colors.action.hover};
    }
  `,
  scanRow: css`
    margin-top: ${theme.spacing(0.5)};
  `,
  caption: css`
    margin-top: ${theme.spacing(1)};
    color: ${theme.colors.text.disabled};
    font-size: 13px;
    font-style: italic;
  `,
});
