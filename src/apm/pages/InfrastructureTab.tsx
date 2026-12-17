/**
 * Service Infrastructure tab (feature 15; APM-MET-19): containers, hosts and pods the service runs
 * in, built from the resource attributes the SDKs send and the process metrics they emit, then CPU
 * and memory per instance and, when the SDK reports them, system charts.
 */
import React, { useMemo } from 'react';
import { css } from '@emotion/css';
import { dateTime, GrafanaTheme2 } from '@grafana/data';
import { Alert, InteractiveTable, RadioButtonGroup, useStyles2 } from '@grafana/ui';
import { useApm } from '../ApmContext';
import { APM_URL } from '../constants';
import { MetricPanel } from '../components/MetricPanel';
import {
  CPU_METRICS,
  InfraGroup,
  InfraGroupBy,
  infraInstancesQuery,
  MEMORY_LABEL,
  MEMORY_METRICS,
  rollup,
} from '../contracts/infra';
import { useContract } from '../contracts/useContract';
import { formatCell, shortInstance } from '../metrics/format';
import { PanelDef } from '../metrics/panels';
import { ENDED_AFTER_EXPORTS, EXPORT_INTERVAL_SECONDS, useMetricsScope } from '../metrics/useMetricsScope';
import { INSTANCE_EXPR } from '../sql/metrics';
import { NoMetrics } from './MetricsTab';

const SUB_TABS: Array<{ id: InfraGroupBy; label: string }> = [
  { id: 'container', label: 'Containers' },
  { id: 'host', label: 'Hosts' },
  { id: 'pod', label: 'Pods' },
];
const INSTANCE_KEY = `concat(MetricName, ' / ', substring(${INSTANCE_EXPR}, 1, 8))`;

export function InfrastructureTab({ service }: { service: string }) {
  const styles = useStyles2(getStyles);
  const state = useMetricsScope(service);
  const { config, search, refreshNonce } = useApm();
  const res = useContract(infraInstancesQuery(state.allInstances), config.datasourceUid, search.timeRange, refreshNonce);
  const instances = useMemo(() => res.data ?? [], [res.data]);
  const newest = Math.max(0, ...instances.map((i) => i.lastSeen));
  const liveSince = newest - ENDED_AFTER_EXPORTS * EXPORT_INTERVAL_SECONDS * 1000;
  const available = SUB_TABS.filter((t) => rollup(instances, t.id, liveSince).length > 0);
  const wanted = search.get(APM_URL.infraTab);
  const active = available.find((t) => t.id === wanted) ?? available[0];
  const groups = active ? rollup(instances, active.id, liveSince) : [];
  const emitted = state.dispatch?.emitted;

  if (res.error) {
    return (
      <Alert severity="error" title="Infrastructure could not be loaded">
        {res.error}
      </Alert>
    );
  }
  if (!res.data || !emitted) {
    return null;
  }
  if (state.catalog?.length === 0) {
    return <NoMetrics />;
  }
  return (
    <div className={styles.page} data-testid="apm-infrastructure">
      {available.length === 0 || !active ? (
        <CollectorOptions />
      ) : (
        <>
          <RadioButtonGroup
            size="sm"
            value={active.id}
            options={available.map((t) => ({ value: t.id, label: t.label }))}
            onChange={(v) => search.setApm({ [APM_URL.infraTab]: v })}
          />
          {active.id === 'host' && instances.every((i) => !i.host || (i.container !== '' && i.container.startsWith(i.host))) && (
            <Alert severity="info" title="Host names here are container hostnames" data-testid="apm-infra-host-note">
              Add the resourcedetection processor for machine hosts.
            </Alert>
          )}
          <GroupTable groups={groups} by={active.id} />
        </>
      )}
      <div className={styles.grid}>
        {chartPanels(emitted).map((def) => (
          <MetricPanel key={def.id} def={def} scope={state.scope} handoff={state.handoff} />
        ))}
      </div>
    </div>
  );
}

/** I01 / I02 per instance, I03 / I04 system charts, only for the metrics the service emits. */
export function chartPanels(emitted: Set<string>): PanelDef[] {
  const cpu = CPU_METRICS.filter((m) => emitted.has(m));
  const memory = MEMORY_METRICS.filter((m) => emitted.has(m));
  const out: PanelDef[] = [];
  if (cpu.length > 0) {
    out.push({
      id: 'I01',
      title: 'CPU by instance (cores)',
      note: 'Rate of the process CPU time counter of each instance.',
      format: 'number',
      series: [{ kind: 'rate', table: 'sum', metrics: cpu, label: 'cpu', keyExpr: INSTANCE_KEY }],
    });
  }
  if (memory.length > 0) {
    out.push({
      id: 'I02',
      title: 'Memory by instance',
      note: 'The memory the runtime reports; the series name carries the metric (RSS, JVM used, V8 heap are different quantities).',
      format: 'bytes',
      series: [{ kind: 'level', table: 'sum', metrics: memory, label: 'memory', keyExpr: INSTANCE_KEY, within: 'sum', across: 'sum' }],
    });
  }
  if (emitted.has('system.cpu.utilization')) {
    out.push({
      id: 'I03',
      title: 'System CPU busy (host seen by the SDK)',
      note: '1 - idle of system.cpu.utilization, as the process sees its host.',
      format: 'percent',
      series: [{ kind: 'level', table: 'gauge', metrics: ['system.cpu.utilization'], label: 'system CPU busy', where: `Attributes['state'] != 'idle'`, within: 'sum', across: 'avg' }],
    });
  }
  if (emitted.has('system.memory.utilization')) {
    out.push({
      id: 'I04',
      title: 'System memory used (host seen by the SDK)',
      note: 'system.memory.utilization, state used.',
      format: 'percent',
      series: [{ kind: 'level', table: 'gauge', metrics: ['system.memory.utilization'], label: 'system memory used', where: `Attributes['state'] = 'used'` }],
    });
  }
  return out;
}

function GroupTable({ groups, by }: { groups: InfraGroup[]; by: InfraGroupBy }) {
  type Cell = { row: { original: InfraGroup } };
  const label = SUB_TABS.find((t) => t.id === by)!.label.slice(0, -1);
  const columns = [
    {
      id: 'key',
      header: label,
      sortType: 'string' as const,
      cell: ({ row }: Cell) => <span title={row.original.key}>{shortInstance(row.original.key)}</span>,
    },
    { id: 'host', header: 'Host', sortType: 'string' as const, cell: ({ row }: Cell) => row.original.host || '–' },
    {
      id: 'instances',
      header: 'Instances',
      cell: ({ row }: Cell) => `${row.original.instances.length} (${row.original.live} live)`,
    },
    {
      id: 'cpu',
      header: 'CPU (cores)',
      cell: ({ row }: Cell) => formatCell(row.original.cpuCores, 'cores'),
    },
    {
      id: 'memory',
      header: 'Memory',
      cell: ({ row }: Cell) => (
        <span>
          {formatCell(row.original.memoryBytes, 'bytes')}
          {row.original.memorySource && <small> {MEMORY_LABEL[row.original.memorySource] ?? row.original.memorySource}</small>}
        </span>
      ),
    },
    { id: 'os', header: 'OS', cell: ({ row }: Cell) => row.original.os || '–' },
    { id: 'lastSeen', header: 'Last seen', cell: ({ row }: Cell) => dateTime(row.original.lastSeen).format('YYYY-MM-DD HH:mm:ss') },
  ];
  return (
    <div data-testid="apm-infra-table">
      <InteractiveTable columns={columns} data={groups.map((g) => ({ ...g, id: g.key }))} getRowId={(g) => g.key} pageSize={10} />
    </div>
  );
}

function CollectorOptions() {
  const styles = useStyles2(getStyles);
  return (
    <div data-testid="apm-infra-empty">
      <Alert severity="info" title="No infrastructure attributes for this service">
        The service sends no container, host or pod resource attributes. Options:
      </Alert>
      <ul className={styles.options}>
        <li>SDK metrics: enable the SDK&apos;s metric export and runtime instrumentation (CPU and memory columns).</li>
        <li>Host and container metrics from the collector: hostmetrics and docker_stats receivers, plus the resourcedetection processor.</li>
        <li>Kubernetes attributes: the k8sattributes processor on the traces, metrics and logs pipelines (enables Pods).</li>
      </ul>
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  page: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(2)};
  `,
  grid: css`
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(420px, 1fr));
    gap: ${theme.spacing(2)};
  `,
  options: css`
    color: ${theme.colors.text.secondary};
    padding-left: ${theme.spacing(3)};
  `,
});
