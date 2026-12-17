/**
 * Which dashboard and sections a service gets (APM-MET-04, 12, 13): decided from the metric names
 * the service emitted, not from the SDK language label.
 */
import { CatalogEntry } from '../contracts/metrics';
import { SeriesSpec } from '../sql/metrics';
import { PanelDef, Runtime, RUNTIMES } from './panels';

export interface Dispatch {
  /** Runtimes with evidence, the one with most metric names first. */
  runtimes: Array<Exclude<Runtime, 'generic'>>;
  sdkLanguage: string;
  /** `process.runtime.name` when the SDK sets it, else the SDK language. */
  runtimeLabel: string;
  protocols: Protocol[];
  hasDatabase: boolean;
  hasMessaging: boolean;
  hasSdkHealth: boolean;
  /** Names of every emitted metric. */
  emitted: Set<string>;
}

export type ProtocolId = 'http_server' | 'rpc_server' | 'http_client' | 'rpc_client';

export interface ProtocolDef {
  id: ProtocolId;
  label: string;
  /** Preferred name first, then legacy names. */
  metrics: string[];
  /** SQL expression: the operation a request belongs to. */
  operation: string;
  /** SQL expression: the response status as written by the SDK. */
  status: string;
  /** SQL expression: 1 when the request is a failure. */
  error: string;
}

export interface Protocol extends ProtocolDef {
  /** The metric chosen for this service. */
  metric: string;
  /** Multiplier to seconds (legacy duration metrics are in ms). */
  toSeconds: number;
}

const A = (k: string) => `Attributes['${k}']`;
const HTTP_STATUS = `toUInt32OrZero(if(${A('http.response.status_code')} != '', ${A('http.response.status_code')}, ${A('http.status_code')}))`;
const HTTP_OP = `trim(concat(if(${A('http.request.method')} != '', ${A('http.request.method')}, ${A('http.method')}), ' ', if(${A('http.route')} != '', ${A('http.route')}, '')))`;
const RPC_OP = `if(${A('rpc.service')} != '', concat(${A('rpc.service')}, '/', ${A('rpc.method')}), ${A('rpc.method')})`;
const RPC_STATUS = `if(${A('rpc.response.status_code')} != '', ${A('rpc.response.status_code')}, ${A('rpc.grpc.status_code')})`;
/** gRPC codes that are server errors: UNKNOWN, DEADLINE_EXCEEDED, UNIMPLEMENTED, INTERNAL, UNAVAILABLE, DATA_LOSS. */
const RPC_SERVER_ERROR = `(${A('error.type')} != '' OR ${A('rpc.grpc.status_code')} IN ('2', '4', '12', '13', '14', '15') OR ${A('rpc.response.status_code')} IN ('UNKNOWN', 'DEADLINE_EXCEEDED', 'UNIMPLEMENTED', 'INTERNAL', 'UNAVAILABLE', 'DATA_LOSS'))`;
const RPC_CLIENT_ERROR = `(${A('error.type')} != '' OR (${RPC_STATUS} != '' AND ${RPC_STATUS} NOT IN ('0', 'OK')))`;

export const PROTOCOLS: ProtocolDef[] = [
  {
    id: 'http_server',
    label: 'HTTP server',
    metrics: ['http.server.request.duration', 'http.server.duration'],
    operation: HTTP_OP,
    status: HTTP_STATUS,
    error: `(${HTTP_STATUS} >= 500)`,
  },
  {
    id: 'rpc_server',
    label: 'RPC server',
    metrics: ['rpc.server.call.duration', 'rpc.server.duration'],
    operation: RPC_OP,
    status: RPC_STATUS,
    error: RPC_SERVER_ERROR,
  },
  {
    id: 'http_client',
    label: 'HTTP client',
    metrics: ['http.client.request.duration', 'http.client.duration'],
    operation: `if(${A('server.address')} != '', ${A('server.address')}, ${A('http.host')})`,
    status: HTTP_STATUS,
    error: `(${HTTP_STATUS} >= 400 OR ${A('error.type')} != '')`,
  },
  {
    id: 'rpc_client',
    label: 'RPC client',
    metrics: ['rpc.client.call.duration', 'rpc.client.duration'],
    operation: RPC_OP,
    status: RPC_STATUS,
    error: RPC_CLIENT_ERROR,
  },
];

/** Legacy semantic-convention duration metrics are milliseconds. */
const LEGACY_MS = new Set(['http.server.duration', 'http.client.duration', 'rpc.server.duration', 'rpc.client.duration']);

export function dispatch(catalog: CatalogEntry[]): Dispatch {
  const names = catalog.map((c) => c.name);
  const emitted = new Set(names);
  const count = (pred: (n: string) => boolean) => names.filter(pred).length;
  const evidence: Record<Exclude<Runtime, 'generic'>, number> = {
    java: count((n) => n.startsWith('jvm.')),
    dotnet: count((n) => n.startsWith('dotnet.')),
    go: emitted.has('go.goroutine.count') ? count((n) => n.startsWith('go.')) : 0,
    nodejs: count((n) => n.startsWith('v8js.') || n.startsWith('nodejs.')),
    python: count((n) => n.startsWith('cpython.') || n.startsWith('process.runtime.cpython.')),
  };
  const runtimes = RUNTIMES.filter((r) => evidence[r] > 0).sort((a, b) => evidence[b] - evidence[a]);
  return {
    runtimes,
    sdkLanguage: catalog.find((c) => c.sdkLanguage)?.sdkLanguage ?? '',
    runtimeLabel: catalog.find((c) => c.runtimeName)?.runtimeName ?? catalog.find((c) => c.sdkLanguage)?.sdkLanguage ?? '',
    protocols: PROTOCOLS.flatMap((p) => {
      const metric = p.metrics.find((m) => emitted.has(m));
      return metric ? [{ ...p, metric, toSeconds: LEGACY_MS.has(metric) ? 0.001 : 1 }] : [];
    }),
    hasDatabase: names.some((n) => n.startsWith('db.')),
    hasMessaging: names.some((n) => n.startsWith('kafka.') || n.startsWith('messaging.')),
    hasSdkHealth: names.some((n) => n.startsWith('otel.sdk.') || n.startsWith('otelcol_')),
    emitted,
  };
}

/** The dashboard in use: the forced one when valid, else the best-evidenced, else generic. */
export function chosenRuntime(d: Dispatch, forced: string | undefined): Runtime {
  if (forced === 'generic') {
    return 'generic';
  }
  const asked = d.runtimes.find((r) => r === forced);
  return asked ?? d.runtimes[0] ?? 'generic';
}

/** Metric families a dedicated section or dashboard draws; never auto-panelled (APM-MET-12). */
const CLAIMED_PREFIXES = [
  'jvm.', 'dotnet.', 'go.', 'v8js.', 'nodejs.', 'cpython.', 'process.', 'http.server.', 'http.client.', 'rpc.', 'db.', 'kafka.', 'messaging.',
  'otel.sdk.', 'otelcol_', 'kestrel.', 'aspnetcore.', 'system.', 'dns.', 'traces.span.metrics.', 'traces_service_graph_',
];
export const MAX_AUTO_PANELS = 6;

/** Auto panels for metrics no dashboard or section claims, most points first. */
export function autoPanels(catalog: CatalogEntry[], hasRuntimeDashboard: boolean): PanelDef[] {
  const claimed = (n: string) =>
    CLAIMED_PREFIXES.some((p) => n.startsWith(p) && !(p === 'process.' && !hasRuntimeDashboard));
  return catalog
    .filter((c) => !claimed(c.name))
    .slice(0, MAX_AUTO_PANELS)
    .map((c) => autoPanel(c));
}

export function autoPanel(c: CatalogEntry): PanelDef {
  const base = { label: c.name, metrics: [c.name] };
  let series: SeriesSpec;
  if (c.kind === 'counter') {
    series = { ...base, kind: 'rate', table: 'sum' };
  } else if (c.kind === 'histogram') {
    series = { ...base, kind: 'hist', table: 'histogram', stat: 'per_s' };
  } else {
    series = { ...base, kind: 'level', table: c.table };
  }
  return {
    id: `auto:${c.name}`,
    title: c.kind === 'counter' ? `${c.name} / s` : c.kind === 'histogram' ? `${c.name} (count / s)` : c.name,
    note: [c.description, `Kind: ${c.kind}${c.unit ? `, unit ${c.unit}` : ''}.`].filter(Boolean).join(' '),
    format: 'number',
    series: [series],
  };
}
