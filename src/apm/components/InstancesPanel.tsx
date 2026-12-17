/**
 * Service instances (feature 14, APM-OVR-11): Grafana's XY chart as the latency / throughput bubble
 * chart and a sortable table (latency, throughput, failed rate, CPU, memory with sparklines). A row
 * expands to the instance's details, and its actions filter the overview by the instance, open the
 * metrics page scoped to it, or open its spans in Discover.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { css } from '@emotion/css';
import { FieldMatcherID, FrameMatcherID, FieldType, GrafanaTheme2, LoadingState, createDataFrame } from '@grafana/data';
import { locationService, PanelRenderer } from '@grafana/runtime';
import { Alert, IconButton, InteractiveTable, useStyles2, useTheme2 } from '@grafana/ui';
import { Link, useLocation } from 'react-router-dom';
import { makeFilter } from '../../sql/filters';
import { prefixRoute } from '../../utils/utils.routing';
import { useApm } from '../ApmContext';
import { APM_ROUTE, APM_URL, NODE_MISSING } from '../constants';
import {
  instanceDetailsQuery,
  instanceRuntimeQuery,
  instanceRuntimeSparklinesQuery,
  instancesQuery,
  instanceSparklinesQuery,
  InstanceRow,
} from '../contracts/instances';
import { useContract } from '../contracts/useContract';
import { formatDuration, formatRate, formatThroughput } from '../format';
import { ApmScope, discoverSpansUrl } from '../handoff';
import { bucketSeconds, rangeSecondsOf, SPARKLINE_BUCKETS } from '../sql/buckets';
import { Spark, SPARK_COMPACT_WIDTH } from './Spark';

export type InstanceLatencyAgg = 'avg' | 'p95' | 'p99';

interface Props {
  service: string;
  transactionType: string;
  hasNonSmRoots: boolean;
  latencyAgg: InstanceLatencyAgg;
  latencyLabel: string;
  scope: ApmScope;
  onLoading?: (loading: boolean) => void;
}

const XY_PLUGIN = 'xychart';
const BUBBLE_HEIGHT = 240;
const BUBBLE_SIZE = 14;
const FIELD_TPM = 'Throughput (tpm)';
const FIELD_LATENCY = 'Latency (ms)';
const FIELD_NODE = 'Instance';

export function InstancesPanel({
  service,
  transactionType,
  hasNonSmRoots,
  latencyAgg,
  latencyLabel,
  scope,
  onLoading,
}: Props) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const { config, database, conditions, search, refreshNonce } = useApm();
  const { timeRange } = search;
  const rangeSeconds = rangeSecondsOf(timeRange);
  const base = { database, tracesTable: config.logsTable, service, transactionType, conditions, hasNonSmRoots };
  const sparkBucket = bucketSeconds(rangeSeconds, SPARKLINE_BUCKETS);

  const main = useContract(
    instancesQuery({ ...base, bucketSeconds: sparkBucket, rangeSeconds }),
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  const runtime = useContract(
    instanceRuntimeQuery({ database, service }),
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  const nodes = useMemo(() => (main.data ?? []).map((i) => i.node), [main.data]);
  const spark = useContract(
    nodes.length > 0 ? instanceSparklinesQuery({ ...base, bucketSeconds: sparkBucket, nodes }) : null,
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  const runtimeSpark = useContract(
    nodes.length > 0 ? instanceRuntimeSparklinesQuery({ database, service, bucketSeconds: sparkBucket, nodes }) : null,
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  const loading = main.loading || runtime.loading || spark.loading || runtimeSpark.loading;
  useEffect(() => onLoading?.(loading), [loading, onLoading]);

  const rows: InstanceRow[] = useMemo(
    () =>
      (main.data ?? []).map((i) => ({
        ...i,
        cpu: runtime.data?.get(i.node)?.cpu ?? null,
        memory: runtime.data?.get(i.node)?.memory ?? null,
      })),
    [main.data, runtime.data]
  );
  const latencyOf = (i: InstanceRow) => (latencyAgg === 'p95' ? i.p95Ms : latencyAgg === 'p99' ? i.p99Ms : i.avgMs);

  const columns = useMemo(() => {
    const metric = (text: string, times: number[], values: Array<number | null>, color: string) => (
      <div className={styles.metric}>
        <div className={styles.sparkSlot}>
          <Spark times={times} values={values} color={color} width={SPARK_COMPACT_WIDTH} />
        </div>
        <span className={styles.metricText}>{text}</span>
      </div>
    );
    const txSeries = (
      node: string,
      pick: (p: { avgMs: number | null; tpm: number; failureRate: number | null }) => number | null
    ) => {
      const pts = spark.data?.get(node) ?? [];
      return { times: pts.map((p) => p.time), values: pts.map(pick) };
    };
    const rtSeries = (node: string, pick: (p: { cpu: number | null; memory: number | null }) => number | null) => {
      const pts = runtimeSpark.data?.get(node) ?? [];
      return { times: pts.map((p) => p.time), values: pts.map(pick) };
    };
    const color = (name: string) => theme.visualization.getColorByName(name);
    type Cell = { row: { original: InstanceRow } };
    return [
      {
        id: 'node',
        header: 'Node name',
        sortType: 'string' as const,
        cell: ({ row }: Cell) => (
          <span className={styles.node} title={row.original.node}>
            {row.original.node}
          </span>
        ),
      },
      {
        id: 'latency',
        header: latencyLabel,
        sortType: numberSort(latencyOf),
        sortDescFirst: true,
        cell: ({ row }: Cell) => {
          const s = txSeries(row.original.node, (p) => p.avgMs);
          return metric(formatDuration(latencyOf(row.original)), s.times, s.values, color('blue'));
        },
      },
      {
        id: 'tpm',
        header: 'Throughput',
        sortType: numberSort((i) => i.tpm),
        sortDescFirst: true,
        cell: ({ row }: Cell) => {
          const s = txSeries(row.original.node, (p) => p.tpm);
          return metric(formatThroughput(row.original.tpm), s.times, s.values, color('green'));
        },
      },
      {
        id: 'failureRate',
        header: 'Failed transaction rate',
        sortType: numberSort((i) => i.failureRate),
        sortDescFirst: true,
        cell: ({ row }: Cell) => {
          const s = txSeries(row.original.node, (p) => p.failureRate);
          return metric(formatRate(row.original.failureRate), s.times, s.values, color('red'));
        },
      },
      {
        id: 'cpu',
        header: 'CPU usage (avg.)',
        sortType: numberSort((i) => i.cpu),
        sortDescFirst: true,
        cell: ({ row }: Cell) => {
          const s = rtSeries(row.original.node, (p) => p.cpu);
          return metric(formatRate(row.original.cpu), s.times, s.values, color('purple'));
        },
      },
      {
        id: 'memory',
        header: 'Memory usage (avg.)',
        sortType: numberSort((i) => i.memory),
        sortDescFirst: true,
        cell: ({ row }: Cell) => {
          const s = rtSeries(row.original.node, (p) => p.memory);
          return metric(formatRate(row.original.memory), s.times, s.values, color('orange'));
        },
      },
      {
        id: 'actions',
        header: '',
        cell: ({ row }: Cell) => (
          <InstanceActions
            instance={row.original}
            service={service}
            scope={scope}
            onFilter={(pill) => search.addFilters([pill])}
          />
        ),
      },
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spark.data, runtimeSpark.data, latencyAgg, latencyLabel, scope, service, styles, theme]);

  if (main.error) {
    return (
      <Alert severity="error" title="The instances could not be loaded">
        {main.error}
      </Alert>
    );
  }
  return (
    <div className={styles.wrap} data-testid="apm-instances">
      <div className={styles.panel}>
        <h3 className={styles.title}>Instances latency distribution</h3>
        <InstanceBubbles rows={rows} latencyOf={latencyOf} loading={main.loading} />
      </div>
      <div className={styles.panel} data-testid="apm-instances-table">
        <h3 className={styles.title}>
          Top {rows.length} instance{rows.length === 1 ? '' : 's'}
        </h3>
        <div className={main.loading ? styles.stale : undefined}>
          {main.data && rows.length === 0 ? (
            <div className={styles.empty}>No instances found</div>
          ) : (
            <InteractiveTable
              columns={columns}
              data={rows}
              getRowId={(i: InstanceRow) => i.node}
              pageSize={INSTANCE_PAGE_SIZE}
              initialSortBy={[{ id: 'tpm', desc: true }]}
              renderExpandedRow={({ node }: InstanceRow) => <InstanceDetailsRow service={service} node={node} />}
            />
          )}
        </div>
      </div>
    </div>
  );
}

const INSTANCE_PAGE_SIZE = 10;

/** Grafana's XY chart: one bubble per instance, throughput on X, latency on Y. */
function InstanceBubbles({
  rows,
  latencyOf,
  loading,
}: {
  rows: InstanceRow[];
  latencyOf: (i: InstanceRow) => number | null;
  loading: boolean;
}) {
  const styles = useStyles2(getStyles);
  const { search } = useApm();
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const width = useWidth(el);
  const frame = useMemo(() => {
    const kept = rows.filter((r) => latencyOf(r) !== null);
    return createDataFrame({
      name: 'Instances',
      fields: [
        { name: FIELD_NODE, type: FieldType.string, values: kept.map((r) => r.node) },
        { name: FIELD_TPM, type: FieldType.number, values: kept.map((r) => r.tpm) },
        { name: FIELD_LATENCY, type: FieldType.number, values: kept.map((r) => latencyOf(r)), config: { unit: 'ms' } },
      ],
    });
  }, [rows, latencyOf]);
  const byName = (name: string) => ({ matcher: { id: FieldMatcherID.byName, options: name } });
  return (
    <div ref={setEl} className={loading ? styles.stale : undefined} style={{ height: BUBBLE_HEIGHT }}>
      {frame.length === 0 ? (
        <div className={styles.empty}>{loading ? '' : 'No instances found'}</div>
      ) : (
        width > 0 && (
          <PanelRenderer
            title="Instances latency distribution"
            pluginId={XY_PLUGIN}
            width={width}
            height={BUBBLE_HEIGHT}
            data={{ state: LoadingState.Done, series: [frame], timeRange: search.timeRange }}
            fieldConfig={{ defaults: { custom: { pointSize: { fixed: BUBBLE_SIZE } } }, overrides: [] }}
            options={{
              mapping: 'manual',
              series: [
                {
                  frame: { matcher: { id: FrameMatcherID.byIndex, options: 0 } },
                  x: byName(FIELD_TPM),
                  y: byName(FIELD_LATENCY),
                  name: { fixed: 'Instances' },
                },
              ],
              legend: { showLegend: false },
            }}
          />
        )
      )}
    </div>
  );
}

function InstanceActions({
  instance,
  service,
  scope,
  onFilter,
}: {
  instance: InstanceRow;
  service: string;
  scope: ApmScope;
  onFilter: (pill: ReturnType<typeof makeFilter>) => void;
}) {
  const location = useLocation();
  // An instance with no id attribute cannot be filtered on: there is no field to match.
  const filterable = instance.attribute !== '' && instance.node !== NODE_MISSING;
  const pill = makeFilter(`ResourceAttributes['${instance.attribute}']`, instance.node, '=');
  const metrics = new URLSearchParams(location.search);
  metrics.set(APM_URL.instance, instance.node);
  return (
    <div className={css({ display: 'flex', gap: 4, flexShrink: 0, whiteSpace: 'nowrap' })}>
      <IconButton
        name="filter"
        size="sm"
        tooltip={filterable ? 'Filter overview by instance' : 'This instance has no id attribute to filter on'}
        disabled={!filterable}
        onClick={() => onFilter(pill)}
      />
      <Link
        to={{
          pathname: prefixRoute(`${APM_ROUTE}/services/${encodeURIComponent(service)}/metrics`),
          search: metrics.toString(),
        }}
        aria-label="Instance metrics"
      >
        <IconButton name="graph-bar" size="sm" tooltip="Instance metrics" tabIndex={-1} />
      </Link>
      <IconButton
        name="compass"
        size="sm"
        tooltip="Open the instance's traces in Discover"
        disabled={!filterable}
        onClick={() => locationService.push(discoverSpansUrl({ ...scope, filters: [...scope.filters, pill] }))}
      />
    </div>
  );
}

/** The expanded row: service, container and cloud fields of the instance's latest span. */
function InstanceDetailsRow({ service, node }: { service: string; node: string }) {
  const styles = useStyles2(getStyles);
  const { config, database, search, refreshNonce } = useApm();
  const query = useMemo(
    () => instanceDetailsQuery({ database, tracesTable: config.logsTable, service, node }),
    [database, config.logsTable, service, node]
  );
  const { data, loading } = useContract(query, config.datasourceUid, search.timeRange, refreshNonce);
  if (!data) {
    return (
      <div className={styles.details}>{loading ? 'Loading instance details...' : 'No details in this time range'}</div>
    );
  }
  const groups: Array<[string, Array<[string, string]>]> = [
    [
      'Service',
      [
        ['service.node.name', data.node],
        ['service.version', data.version],
        ['service.runtime.name', data.runtimeName],
        ['service.runtime.version', data.runtimeVersion],
        ['agent', data.agent],
      ],
    ],
    [
      'Container',
      [
        ['container.id', data.containerId],
        ['host.name', data.hostName],
        ['kubernetes.pod.name', data.pod],
        ['kubernetes.namespace', data.namespace],
      ],
    ],
    ['Cloud', [['cloud.provider', data.cloudProvider]]],
  ];
  return (
    <div className={styles.details} data-testid="apm-instance-details">
      {groups.map(([title, fields]) => (
        <dl key={title} className={styles.group}>
          <dt className={styles.groupTitle}>{title}</dt>
          {fields.map(([k, v]) => (
            <div key={k} className={styles.field}>
              <dd className={styles.fieldKey}>{k}</dd>
              <dd className={styles.fieldValue}>{v || '-'}</dd>
            </div>
          ))}
        </dl>
      ))}
    </div>
  );
}

function useWidth(el: HTMLDivElement | null): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!el) {
      return undefined;
    }
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return width;
}

/** Sort nulls last whatever the direction (react-table flips the result for descending). */
function numberSort(pick: (i: InstanceRow) => number | null) {
  return (a: { original: InstanceRow }, b: { original: InstanceRow }) => {
    const x = pick(a.original) ?? -Infinity;
    const y = pick(b.original) ?? -Infinity;
    return x === y ? 0 : x > y ? 1 : -1;
  };
}

const getStyles = (theme: GrafanaTheme2) => ({
  wrap: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(2)};
  `,
  panel: css`
    padding: ${theme.spacing(2)};
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.background.primary};
    overflow-x: auto;
  `,
  title: css`
    margin: 0 0 ${theme.spacing(1)};
    font-size: ${theme.typography.h6.fontSize};
    font-weight: ${theme.typography.fontWeightMedium};
  `,
  node: css`
    display: block;
    max-width: 110px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: ${theme.typography.fontFamilyMonospace};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  metric: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
  `,
  sparkSlot: css`
    width: 72px;
    flex-shrink: 0;
  `,
  metricText: css`
    white-space: nowrap;
    min-width: 56px;
    text-align: right;
    font-variant-numeric: tabular-nums;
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
  details: css`
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
    gap: ${theme.spacing(2)};
    padding: ${theme.spacing(1)};
  `,
  group: css`
    margin: 0;
  `,
  groupTitle: css`
    font-weight: ${theme.typography.fontWeightMedium};
    margin-bottom: ${theme.spacing(0.5)};
  `,
  field: css`
    display: flex;
    gap: ${theme.spacing(1)};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  fieldKey: css`
    margin: 0;
    min-width: 140px;
    color: ${theme.colors.text.secondary};
  `,
  fieldValue: css`
    margin: 0;
    word-break: break-all;
  `,
});
