# APM-INSTANCES: service instances (feature 14) and deployment markers (feature 18)

SQL impact: read-only queries on `otel_traces`, `otel_metrics_histogram` (spanmetrics), `otel_metrics_gauge`, `otel_metrics_sum`. No new tables, nothing is written.

## CHANGELOG
- APM service overview: "Instances latency distribution" bubble chart and "Top N instances" table (latency, throughput, failed rate, CPU, memory with sparklines, sortable). A row expands to the instance details (service, container, cloud fields); row actions filter the overview by the instance, open the Metrics tab scoped to it (`node` URL key) or open its spans in Discover.
- APM deployment markers: a vertical marker with the version on the Latency, Throughput and Failed transaction rate charts (overview and transaction detail) where `service.version` first appears in the range.

## Decision
- Instance = first non-empty of `service.instance.id`, `host.name`, `container.id`, else `_service_node_name_missing_`. The table also returns which attribute held it, so "filter by instance" builds a pill on the right `ResourceAttributes[...]` key (disabled when none).
- Transactions numbers use the overview's source rules (spanmetrics when filters/bucket/type fit, raw otherwise; DC-OVR-06 says RAW, SM is within ~5% on the lab and cheaper). CPU/memory: runtime metrics only (gauge/sum); `system.cpu.utilization` is `1 - avg(idle)` (per rebase decision); memory = JVM heap used / limit. Services without those metrics show `-`.
- Bubble chart is Grafana's built-in `xychart` through `PanelRenderer` (vanilla first).
- Markers use Visualize's XyChart annotation layer (`layers.events`) through a new optional `annotations` prop on `ApmChart`; no custom drawing. Marker data comes from spanmetrics (`min(TimeUnix)` per `service.version`, no lower bound). Like Kibana: nothing when only one version has data in the range. Kibana draws it on Latency only; here all three charts, as requested.
- Data source per panel: instances main/sparklines sm or raw (as overview); CPU/memory raw metrics tables; details raw; markers sm.

## Measurements (lab, 15 min)
All contract queries 1.1 s total for the 7-statement harness, each well under 300 ms.
Marker SQL verified with a synthetic version change (`mapUpdate(ResourceAttributes, map('service.version','3.3.0'))` over the last 7 minutes in a subquery, never written): returns 3.2.0 (isNew 0) and 3.3.0 (isNew 1, first seen 09:13:00), so one marker.

## TESTING
| Spec | Status |
| --- | --- |
| tests/features/apm-instances.spec.ts | not run (coordinator) |

## Deferred
- Clicking a bubble to filter by instance (the built-in xychart has no click hook); the table action does it.
- Instance metrics page: links to `/metrics?node=<id>`, the Metrics tab is another agent's.
- Kubernetes / cloud fields stay empty (no k8sattributes / resourcedetection in the collector); CPU/memory for non-JVM runtimes need extra metric candidates.
- Stored (manual) annotations: need a new table.

## Browser check
Screenshots in `C:/Users/Ariel/co-wt/apm-instances-shots/` (checkout24h.png: 17 instances, bubble chart, expanded details; ad3.png: CPU/memory columns). Markers could not be seen live (one `service.version` in the lab); the annotation layer is Visualize's own and the SQL was verified with a synthetic version change. Note: a service with spans that are not SERVER/CONSUMER roots (ad, checkout) uses the raw source for the instance numbers, so very long spans (flagd streams) show in latency.
