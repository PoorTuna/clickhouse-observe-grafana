# Lab dataset: what the user's collector writes (2026-12-16)

Collector: otel/opentelemetry-collector-contrib 0.155.0, config `modified-exporter/friend-export/otel-collector.yaml`
(unchanged). App: OpenTelemetry Demo (59dae12), core + full profile (Kafka, accounting, fraud-detection), load
generator on, flags: paymentFailure 10%, productCatalogFailure on, kafkaQueueProblems 1sec, intlShippingSlowdown 5sec.
ClickHouse 26.7, database `otel`. Query: `docker exec otel-lab-clickhouse clickhouse-client --password clickhouse -q "..."`.
DDL dumps: `findings/ddl_*.sql`.

## Sources

| Id | Source | Table / MetricName | Grain | Notes |
| --- | --- | --- | --- | --- |
| RAW | spans | `otel_traces` | per span | All spans, no sampling. ORDER BY (ServiceName, SpanName, toDateTime(Timestamp)). `otel_traces_trace_id_ts` (+ MV) = TraceId -> min/max ts lookup. Duration UInt64 ns. SpanKind `Server`/`Client`/`Internal`/`Producer`/`Consumer`; StatusCode `Unset`/`Ok`/`Error`. Exceptions = Events.Name 'exception'. |
| SM | spanmetrics connector (defaults) | `otel_metrics_sum` `traces.span.metrics.calls`; `otel_metrics_histogram` `traces.span.metrics.duration` (unit ms) | 60 s flush, per series | Attributes ONLY: `service.name`, `span.name`, `span.kind` (`SPAN_KIND_SERVER`…), `status.code` (`STATUS_CODE_UNSET/OK/ERROR`), `collector.instance.id`. AggregationTemporality 2 = CUMULATIVE. Bounds ms [2,4,6,8,10,50,100,200,400,800,1000,1400,2000,5000,10000,15000] (+Inf). No exemplars. All span kinds, incl. internal/client. **ResourceAttributes = the span's full resource** (verified: host.name, container.id, service.version, service.instance.id, os.*, process.* …), so resource-level filters (environment when set, version, instance, host, container) CAN use SM via `ResourceAttributes[k]`; only span-level attributes (http.*, db.*, transaction type, KQL on span attrs) force RAW. ServiceName column = service.name. |
| SG | service_graph connector | `otel_metrics_sum` `traces_service_graph_request_total`, `traces_service_graph_request_failed_total`(if present); `otel_metrics_histogram` `traces_service_graph_request_client` / `_server` (unit s) | flush per collector, per edge | Attributes: `client`, `server`, `connection_type` (''/`messaging_system`/`database`/`virtual_node`), `failed` (true/false), `virtual_node` (`client`/`server` when one side is uninstrumented), + configured dims `db.system.name`, `messaging.system`, `k8s.namespace.name` when present. Buckets s [0.1,0.25,0.5,1,2.5,5,10]. CUMULATIVE. Edge pairing in memory, store ttl 30 s, 1 replica. Verified: metric names `traces_service_graph_request_total` and `traces_service_graph_request_failed_total` (sum); ServiceName column EMPTY and ResourceAttributes EMPTY (no environment/version on edges); configured dims are prefixed per side, e.g. `client_db.system.name`, `server_messaging.system`. Example virtual-node edge: client accounting -> server astronomy-db (virtual_node=server, connection_type=virtual_node). README: group by `failed` or counts merge. |
| SEM | app SDK semconv metrics | e.g. `http.server.request.duration` (s), `rpc.server.duration` (ms), `rpc.server.call.duration`, `http.client.request.duration`, `db.client.operation.duration` | SDK export interval | Per-language, inconsistent; carry richer attrs (`http.route`, `http.response.status_code`, `rpc.method`…). Temporality per SDK. |
| RT | runtime metrics | jvm.*, dotnet.*, go.*, nodejs.* / v8js.*, cpython.* / process.*, kafka.* | SDK export interval | Metrics tab source. |
| LOGS | — | none | — | Collector has NO logs pipeline: no `otel_logs` table. SDKs' OTLP logs are rejected. |

Retention: exporter TTL 72 h on every table (ttl_only_drop_parts). Ranges > 3 d have no data.

## Resource attributes present in the demo (spans)
service.name (all), telemetry.sdk.language (16/18), service.version (15/18, `3.2.0`), service.namespace, service.criticality,
host.name (12), container.id (10), service.instance.id (8), process.runtime.*, os.*. NOT present: deployment.environment(.name),
k8s.* (no k8sattributes in compose variant; prod k8s variant adds k8s.namespace/pod/deployment/node names).

## Gotchas found
- Enum spelling differs per table: RAW `Server`/`Error`; SM attributes `SPAN_KIND_SERVER`/`STATUS_CODE_ERROR`.
- Unclean ClickHouse shutdown left 127 empty broken parts in otel_traces; table refused to attach (> max_suspicious_broken_parts 100).
- Cumulative counters: rate = per-series delta (series = MetricName + Attributes + StartTimeUnix); a collector restart starts new series (new StartTimeUnix / collector.instance.id).
