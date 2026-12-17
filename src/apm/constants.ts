/**
 * Names the APM pages read from the OpenTelemetry Collector's ClickHouse exporter, its spanmetrics
 * connector and its service graph connector (docs/spec/apm/lab/SCHEMA.md). Measured on the lab
 * dataset (docs/spec/apm/rebase/*.md); one place to change when a collector version renames them.
 */

/** Route segment under the app root: `/a/<plugin-id>/apm/...`. */
export const APM_ROUTE = 'apm';

/** Spanmetrics connector output (defaults): calls counter and duration histogram, unit ms. */
export const SM_CALLS_METRIC = 'traces.span.metrics.calls';
export const SM_DURATION_METRIC = 'traces.span.metrics.duration';

/** Service graph connector output: request counters and client/server latency histograms, unit s. */
export const SG_REQUEST_TOTAL_METRIC = 'traces_service_graph_request_total';
export const SG_REQUEST_CLIENT_METRIC = 'traces_service_graph_request_client';
export const SG_REQUEST_SERVER_METRIC = 'traces_service_graph_request_server';

/** Exporter table names (database comes from the traces data view). */
export const METRICS_SUM_TABLE = 'otel_metrics_sum';
export const METRICS_HISTOGRAM_TABLE = 'otel_metrics_histogram';
export const METRICS_GAUGE_TABLE = 'otel_metrics_gauge';
export const TRACES_TABLE = 'otel_traces';
export const LOGS_TABLE = 'otel_logs';

/**
 * Enum spellings differ per table: raw spans store the short form, spanmetrics attributes the
 * protobuf form (lab finding, SCHEMA.md "Gotchas").
 */
export const RAW_KIND = {
  server: 'Server',
  client: 'Client',
  internal: 'Internal',
  producer: 'Producer',
  consumer: 'Consumer',
} as const;
export const RAW_STATUS_ERROR = 'Error';
export const SM_KIND = {
  server: 'SPAN_KIND_SERVER',
  client: 'SPAN_KIND_CLIENT',
  internal: 'SPAN_KIND_INTERNAL',
  producer: 'SPAN_KIND_PRODUCER',
  consumer: 'SPAN_KIND_CONSUMER',
} as const;
export const SM_STATUS_ERROR = 'STATUS_CODE_ERROR';

/** Spanmetrics attribute keys. */
export const SM_ATTR = {
  spanName: 'span.name',
  spanKind: 'span.kind',
  statusCode: 'status.code',
} as const;

/** Resource attributes the APM pages read (OTel semantic conventions, old name second). */
export const RES_ATTR = {
  environment: ['deployment.environment.name', 'deployment.environment'],
  version: ['service.version'],
  instance: ['service.instance.id', 'host.name', 'container.id'],
  language: ['telemetry.sdk.language'],
  /** Fallback for the runtime icon when the SDK sets no language. */
  runtime: ['process.runtime.name'],
} as const;

/** Spanmetrics flush interval (connector default); a flush at T covers (T - 60 s, T]. */
export const SM_FLUSH_SECONDS = 60;
/** How far before the range to read cumulative points so the first in-range point has a baseline. */
export const SM_LOOKBACK_SECONDS = 2 * SM_FLUSH_SECONDS;

/** Kibana's "Environment not defined" bucket: spans with no environment attribute. */
export const ENVIRONMENT_NOT_DEFINED = 'ENVIRONMENT_NOT_DEFINED';
export const ENVIRONMENT_ALL = 'ENVIRONMENT_ALL';

/** APM-only URL keys, beside the shared q / filters / from / to / ds (decision D7). */
export const APM_URL = {
  /** Service group scoping the inventory and the map (id of a saved group; absent = all services). */
  serviceGroup: 'sgroup',
  environment: 'env',
  transactionType: 'type',
  transactionName: 'txn',
  comparison: 'cmp',
  /** Latency chart / table aggregation: avg (default, absent), p95, p99. */
  latencyAgg: 'lat',
  traceId: 'trace',
  spanId: 'span',
  /** Transaction detail: 0-based index into the trace sample list (APM-WATERFALL-01). */
  sampleIndex: 'sample',
  /** Error group page: the stable id of the shown occurrence (wins over the `sample` index). */
  errorId: 'errorId',
  /** Waterfall flyout tab: metadata (default) | logs. */
  flyoutTab: 'ftab',
  /** Waterfall critical path switch: '1' = on. */
  criticalPath: 'cp',
  /** Transaction detail lower tab: samples (default) | latency | failed (correlations, later phase). */
  detailTab: 'dtab',
  /** Transaction detail sample card tab: timeline (default) | metadata | logs. */
  sampleTab: 'stab',
  /** Latency distribution drag selection, microseconds (Kibana's sampleRangeFrom / sampleRangeTo). */
  sampleRangeFrom: 'sfrom',
  sampleRangeTo: 'sto',
  /** Dependencies: the selected dependency (destination) name. */
  dependency: 'dep',
  /** Dependencies: the operation (span name) on the operation page. */
  spanName: 'op',
  /** Dependencies: latency range (ms, `from-to`) selected on the operation's latency distribution. */
  latencyRange: 'lr',
  /** Databases query detail: the normalised statement hash and the database system (span flyout link contract). */
  dbQuery: 'dbq',
  dbSystem: 'dbsys',
  /** Databases list: namespace filter and sort (time = total time, default | calls). */
  dbNamespace: 'dbns',
  dbSort: 'dbsort',
  /** Service map: the service the map is focused on (absent = whole map). */
  mapFocus: 'focus',
  /** Service map: how many hops around the focused service to draw. */
  mapHops: 'hops',
  /** Service map: layout direction, 'vertical' (absent = horizontal). */
  mapLayout: 'layout',
  /** Service map: share of the traces counted, in percent (absent = 10). */
  mapSample: 'msample',
  /** Service map: 'true' = only services with firing alerts (absent = all). */
  mapAlertsOnly: 'malerts',
  /** Service map filters: kinds shown (service,database,messaging,external), health shown (healthy,warning,critical), selected services (comma list), name text. Absent = no restriction. */
  mapKinds: 'mkinds',
  mapHealth: 'mhealth',
  mapServices: 'msvc',
  mapText: 'mtext',
  /** Service map: most nodes drawn (absent = 50, `all` = no cap). */
  mapMaxVisible: 'mmax',
  /** Service map: ids of the nodes the user hid (comma list, each id URI-encoded); absent = none. */
  mapHidden: 'mhide',
  /** Logs tab: events (default, absent) | patterns (APM-LOGS-02). */
  logMode: 'mode',
  /** Logs tab: pattern filters as JSON [[pattern, exclude]] (APM-LOGS-04). */
  logPatterns: 'lpat',
  /** Traces list: sort column (Kibana's sortField) and direction (asc | desc); absent = impact desc. */
  sortField: 'sortField',
  sortDirection: 'sortDirection',
  /** Traces list: 0-based page (absent = first) and rows per page (absent = 25). */
  page: 'page',
  pageSize: 'pageSize',
  /** Service Alerts tab: status filter active (default, absent) | all | recovered. */
  alertStatus: 'astatus',
  /** Metrics tab (APM-MET-02): selected instances, comma separated (at most 20). */
  instances: 'inst',
  /** Metrics tab: split = one series per instance instead of the aggregate. */
  split: 'split',
  /** Metrics tab Requests section: http_server | rpc_server | http_client | rpc_client. */
  protocol: 'proto',
  /** Metrics tab: forced runtime dashboard (java | dotnet | go | nodejs | python | generic). */
  dashboard: 'dash',
  /** Metrics tab: catalog search text. */
  catalogQuery: 'cq',
  /** Services inventory: the name search text. */
  serviceQuery: 'sq',
  /** Errors tab: the groups table search text (also set by a click on a Type). */
  errorQuery: 'eq',
  /** Infrastructure tab sub-tab (containers | hosts | pods). */
  infraTab: 'itab',
  /** Metrics tab: one instance (service.instance.id), linked from the Instances tab; seeds the instance filter. */
  instance: 'node',
} as const;

/** Service graph connector attribute keys (edge series; docs/spec/apm/lab/SCHEMA.md). */
export const SG_ATTR = {
  client: 'client',
  server: 'server',
  connectionType: 'connection_type',
  failed: 'failed',
  virtualNode: 'virtual_node',
  clientDb: 'client_db.system.name',
  clientMessaging: 'client_messaging.system',
} as const;
/** `virtual_node` attribute: which side of the edge no instrumented service answered for. */
export const SG_VIRTUAL = { client: 'client', server: 'server' } as const;
/** Service graph `client` of a request nobody called from an instrumented service. */
export const SG_USER_CLIENT = 'user';

/** The instance (node) key of spans / metrics that carry no instance id, host name or container id. */
export const NODE_MISSING = '_service_node_name_missing_';

/** CPU utilisation metrics, first one a service reports wins (rebase/service-overview.md DC-OVR-06). */
export const CPU_METRICS = {
  system: 'system.cpu.utilization',
  jvmSystem: 'process.runtime.jvm.system.cpu.utilization',
  jvmProcess: 'process.runtime.jvm.cpu.utilization',
  jvmRecent: 'jvm.cpu.recent_utilization',
  process: 'process.cpu.utilization',
} as const;
/** Heap used / limit (UpDownCounters, otel_metrics_sum): memory usage = used / limit. */
export const MEMORY_METRICS = { used: 'jvm.memory.used', limit: 'jvm.memory.limit' } as const;
