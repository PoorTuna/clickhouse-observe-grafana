## Data contracts — Signals & Alerts (Metrics, Infrastructure, Logs, Alerts tabs + APM rule executors)

Kibana 9.6.0. Sources read: `raw/svc-{metrics-java,metrics-go,metrics-nodejs,infrastructure,logs,alerts}.json`, apm server code
(`@kbn/apm-plugin/server/routes/{metrics,infrastructure,alerts}`), the bundled browser chunks (Lens dashboard JSON for runtime metrics,
Logs/Infra tab components), and `gen.py` (what the fixture really emitted). Spec ids: `probe/signals-alerts/SPEC.md` (APM-SIG-01..10).
Shared rules (bucket size, environment filter, kuery, transaction/outcome expressions) are written elsewhere: referenced as DC-SHARED (Global & inventory contracts).

Conventions used below:
- `{svc}` service name, `{env_filter}` = DC-SHARED environment filter (ALL = none; NOT_DEFINED = env attr empty; else equality on
  `ResourceAttributes['deployment.environment.name']`, fallback `['deployment.environment']`), `{kql}` = DC-SHARED kuery translation.
- Metric tables: `otel_metrics_gauge | _sum | _histogram` all have `MetricName, Value (histogram: Sum/Count/BucketCounts/ExplicitBounds),
  Attributes Map, ResourceAttributes Map, ServiceName, TimeUnix`. Below `m` stands for `otel_metrics_gauge` (what gen.py emits for everything
  except `jvm.gc.duration`, which is `otel_metrics_sum`). A real OTel agent may put the same name in `_sum` (UpDownCounter: `jvm.thread.count`,
  `jvm.class.count`, `jvm.memory.used`) or `_histogram` (`jvm.gc.duration`): query through a UNION view `otel_metrics_any` (Unverified: view not defined elsewhere).
- Instance name (`service.node.name` / `service.instance.id`) = `ResourceAttributes['service.instance.id']`; host = `ResourceAttributes['host.name']`.
- Percent values are ratios 0..1 and are formatted as % by the UI.

---

### DC-MET-01 Metrics tab: which dashboard is rendered (dispatch)
- **Feeds:** APM-SIG-04, APM-SIG-07. **Endpoint:** none for the dispatch itself (browser logic) + `GET /internal/apm/services/{svc}/agent?start&end&environment` (already captured: returns `agentName`, `runtimeName`, `telemetry.sdk.name/language`).
- **Source:** the page does NOT draw server-computed charts for OTel services. It builds an embedded Lens dashboard from a JSON template shipped in the bundle and runs ES|QL / Lens queries directly against `metrics-*.otel-*` (OTel-native) or `metrics-apm*` (classic). Index = `apmIndices.metric` filtered by `.otel-` (native) / not `.otel-` (classic).
- **Computation (dispatch key):**
  ```
  ingestion = (telemetry.sdk.name OR telemetry.sdk.language exists on the service docs) ? 'otel_native' : 'classic_apm'
  [sdk, lang] = agentName 'opentelemetry/<lang>' | 'otlp/<lang>'  -> sdk='otel_other', lang   ('.../elastic' last segment -> sdk='edot')
                 classic agent names (java, nodejs, go, python, dotnet, php, ruby, rum-js ...) -> sdk='apm'
  key = `${ingestion}-${sdk}-${lang}`   (lang lower-cased, '/' -> '_')
  ```
  Dashboards that exist (key -> template): `otel_native-otel_other-{java,nodejs,python,go,php}`, `classic_apm-otel_other-{java,nodejs,dotnet,go}`, `classic_apm-apm-{java,nodejs}`, `*-edot-*` variants, `classic_apm-edot-dotnet(-lte-v8)`.
  **There is no `otel_native-otel_other-dotnet` (nor cpp/ruby/rust/webjs):** those services show "Runtime metrics are not available for this Agent / SDK type." (callout `apmMetricsNoDashboardFound`).
  Order of checks in the component: serverless (aws.lambda/azure.functions) -> serverless metrics page; agent status SUCCESS and no agentName -> "No metrics data found for the selected time range"; no dashboard and agent is not a classic agent name -> "not available" callout; dashboard found -> Lens dashboard; jruby -> JVM table via `metrics/nodes`; else legacy chart grid from `metrics/charts` (classic agents only, DC-MET-08).
- **Filters applied to every panel** (Lens filters + query bar + time range): `service.name = {svc}`; environment: ALL -> none, NOT_DEFINED -> NOT exists(`service.environment`) AND NOT exists(`resource.attributes.deployment.environment.name`), value -> `service.environment = v OR resource.attributes.deployment.environment.name = v`; query bar = KQL `{kql}`; time range = picker (`?_tstart/?_tend` in ES|QL); plus the pinned `Node name` control (DC-MET-09).
- **ClickHouse:** the dispatch is client code, keep it (`key` from `ResourceAttributes['telemetry.sdk.language']`, `telemetry.sdk.name`). In ClickHouse every OTel service has telemetry.sdk.* so ingestion is always `otel_native`, agent name = `'opentelemetry/'||telemetry.sdk.language` (SPAN_SOURCE) so sdk is always `otel_other`: only the 5 `otel_native-otel_other-*` templates matter (DC-MET-03/05/06/07). Classic/apm/edot templates can be dropped.
- **Edge cases:** language values outside {java,nodejs,python,go,php} (incl. dotnet) -> callout; empty range -> "No metrics data found" and `Node name` control disappears; the 15-minute-with-no-data case shows the same.

### DC-MET-02 `GET /internal/apm/services/{svc}/metrics/mixed_ingestion`
- **Feeds:** APM-SIG-04/07 callout "contains data from multiple instrumentation types". **Params:** `start, end, environment, kuery`.
- **Source:** raw events across `logs-apm*, apm-*, logs-*.otel-*, traces-apm*, traces-*.otel-*, metrics-apm*, metrics-*.otel-*`, `processor.event in (error, transaction, metric)`.
- **Computation:** filter `service.name={svc}` + range (+ env, kuery). One `filters` agg:
  `otel_native = exists(telemetry.sdk.name) OR exists(telemetry.sdk.language)`; `classic_apm = NOT (both exist)`; each with `min(@timestamp)`, `max(@timestamp)`.
  `hasMultipleAgentTypes = both buckets non-empty`; `ingestionTimeRanges = {classicApm:{from,to}, otelNative:{from,to}}` (min/max). Overlap if `classic.from < native.to && native.from < classic.to` -> "overlapping" warning else "sequential" info callout; current = the type with the later `max`.
- **Response shape:** `{ hasMultipleAgentTypes: boolean; ingestionTimeRanges?: { classicApm: {from:number,to:number}; otelNative: {from:number,to:number} } }` (observed: `{hasMultipleAgentTypes:false}` for all three services; the fixture has no telemetry.sdk.* in ES at all).
- **ClickHouse:** every row is otel-native, so this endpoint can be stubbed `{hasMultipleAgentTypes:false}`. Unverified whether to keep it for a future classic-APM ingestion path.
  ```sql
  SELECT countIf(1) FROM otel_traces WHERE ServiceName={svc} AND Timestamp BETWEEN {start} AND {end}  -- not needed
  ```
- **Edge cases:** only one type present -> `false` and no `ingestionTimeRanges` used by the UI.

### DC-MET-03 Java runtime dashboard, OTel-native (`otel_native-otel_other-java`, title "JVM-Dashboard - otel-native")
- **Feeds:** APM-SIG-05 (JVM). **Endpoint:** none (Lens ES|QL). All panels: `FROM metrics-*.otel-*`, bucket `BUCKET(@timestamp, 100, ?_tstart, ?_tend)` unless noted (target 100 buckets; ES|QL picks the largest "nice" span giving <=100 buckets: 24 h -> 30 min, 1 h -> 1 min; Unverified for other ranges).
- **Metric fields read** (OTel semconv, stable JVM): `jvm.cpu.recent_utilization` (1, ratio), `jvm.memory.used` / `jvm.memory.committed` / `jvm.memory.limit` / `jvm.memory.used_after_last_gc` (By; attrs `jvm.memory.type` = heap|non_heap, `jvm.memory.pool.name`), `jvm.thread.count` (attrs `jvm.thread.state`, `jvm.thread.daemon`), `jvm.class.count`, resource attrs `service.instance.id`, `host.name`.

| Panel (type, grid w x h) | Series (label -> expression) | x / split | y unit, axis |
|---|---|---|---|
| JVM overview (table 48x13) | `JVM instance`=service.instance.id, `Host name`, `CPU avg`=avg(cpu), `Heap Usage Avg`=avg(heap_used/heap_limit), `Heap avg`, `Non-heap avg`, `Thread count max`, `Last Seen` | rows per instance+host, sort last_seen desc, LIMIT 100 | cpu %, heap % , bytes, int |
| CPU Usage (line) | `Process avg`=avg over instances of avg(cpu), `Process max`=avg over instances of max(cpu) | @timestamp | 0..1 axis, % |
| Absolute Memory Usage (area_stacked) | `Heap`=avg(heap_used), `Non Heap`=avg(off_heap_used) | @timestamp, split `jvm.memory.pool.name` | bytes |
| Relative Memory Usage (line) | `Heap`=avg(heap_used/heap_limit), `Non Heap`=avg(off_heap_used/off_heap_limit) | @timestamp, split pool | 0..1 axis |
| Thread Count (area_stacked) | `Thread Count`=avg over instances of sum(avg(jvm.thread.count)) | @timestamp, split `jvm.thread.state` | count, title "Number of Threads" |
| Heap Memory Region Statistics (table 24x12) | per `jvm.memory.pool.name` (type=heap): `Limit`=avg(limit), `Used avg`, `Used avg [%]`=max(used_avg/limit_avg), `Max used after GC`=max(used_after_last_gc), `Max used after GC [%]`, `Committed avg`, `Committed max` | rows per pool; inner 1-minute bucket per instance+pool | bytes, % |
| Non-Heap Memory Region Statistics (table) | same with `Used max`, `Used max [%]` instead of after-GC | rows per pool | bytes, % |
| Loaded Classes (line 48x12) | `Loaded Classes`=avg over instances of avg(jvm.class.count) | @timestamp | count |

- **Computation (JVM overview, exact ES|QL pipeline):**
  ```
  WHERE cpu IS NOT NULL OR jvm.memory.used IS NOT NULL OR jvm.memory.limit IS NOT NULL OR jvm.thread.count IS NOT NULL
  1) BY instance, host, pool, jvm.thread.daemon, jvm.thread.state, 1-minute bucket:
       cpu=avg(jvm.cpu.recent_utilization); heap_used=avg(used where type=heap); off_heap_used=avg(used where type=non_heap);
       heap_limit=avg(limit where type=heap); max_threads=max(jvm.thread.count)
  2) BY instance, host, pool, bucket: avg(cpu), avg(heap_used), avg(off_heap_used), avg(heap_limit), SUM(max_threads)
  3) BY instance, host, bucket: avg(cpu), SUM(heap_used), SUM(off_heap_used), SUM(heap_limit), MAX(max_threads)
  4) heap_usage_perc = heap_used/heap_limit;  BY instance, host: avg(cpu), avg(heap_usage_perc), avg(heap_used), avg(off_heap_used), max(max_threads), max(bucket)=last_seen
  SORT last_seen DESC LIMIT 100
  ```
  ES|QL aggregates ignore NULL; `jvm.memory.used::long`.
- **Comparison:** none (Metrics tab has no comparison).
- **Response shape:** panels are rendered by the Lens embeddable from ES|QL columns; a backend needs to return rows of the shapes below:
  `type TableRow = {instance:string; host:string; cpu:number|null; heap_usage_perc:number|null; heap_used:number|null; off_heap_used:number|null; max_threads:number|null; last_seen:string}`
  `type Series = {t:string; [seriesLabel:string]: number|null; split?:string}[]`
- **ClickHouse** (JVM overview; others are the same pattern):
  ```sql
  WITH s1 AS (
    SELECT ResourceAttributes['service.instance.id'] inst, ResourceAttributes['host.name'] host,
           Attributes['jvm.memory.pool.name'] pool, Attributes['jvm.thread.daemon'] daemon, Attributes['jvm.thread.state'] st,
           toStartOfMinute(TimeUnix) b,
           avgIf(Value, MetricName='jvm.cpu.recent_utilization') cpu,
           avgIf(Value, MetricName='jvm.memory.used'  AND Attributes['jvm.memory.type']='heap')     heap_used,
           avgIf(Value, MetricName='jvm.memory.used'  AND Attributes['jvm.memory.type']='non_heap') off_used,
           avgIf(Value, MetricName='jvm.memory.limit' AND Attributes['jvm.memory.type']='heap')     heap_limit,
           maxIf(Value, MetricName='jvm.thread.count') thr
    FROM otel_metrics_any
    WHERE ServiceName={svc} AND TimeUnix BETWEEN {start} AND {end} AND {env_filter} AND {kql}
      AND MetricName IN ('jvm.cpu.recent_utilization','jvm.memory.used','jvm.memory.limit','jvm.thread.count')
    GROUP BY inst, host, pool, daemon, st, b),
  s2 AS (SELECT inst, host, pool, b, avg(cpu) cpu, avg(heap_used) hu, avg(off_used) ou, avg(heap_limit) hl, sum(thr) thr FROM s1 GROUP BY inst, host, pool, b),
  s3 AS (SELECT inst, host, b, avg(cpu) cpu, sum(hu) hu, sum(ou) ou, sum(hl) hl, max(thr) thr FROM s2 GROUP BY inst, host, b)
  SELECT inst, host, avg(cpu) cpu, avg(hu/hl) heap_usage_perc, avg(hu) heap_used, avg(ou) off_heap_used, max(thr) max_threads, max(b) last_seen
  FROM s3 GROUP BY inst, host ORDER BY last_seen DESC LIMIT 100
  ```
  NaN from empty `avgIf` must become NULL (`nullIf(isNaN(x),1)`). Time-series panels: bucket = DC-SHARED bucket rule with target 100 buckets (spans 1s,5s,10s,30s,1m,5m,10m,30m,1h,3h,12h,1d; first with <=100 buckets). Use the 1m rollup table `otel_metrics_gauge_1m` (avg/max/count states) for ranges > 6 h (Unverified: rollup not defined elsewhere).
- **Edge cases:** missing `jvm.memory.limit` (e.g. non-heap) -> `Relative` series NULL, `Used [%]` empty; `jvm.thread.count` of multiple states is summed per instance before averaging; fixture (gen.py) emits heap pool `G1 Old Gen` (limit+committed+used) and non_heap `Metaspace` (used only, no limit/committed), `jvm.class.loaded` (NOT `jvm.class.count`, so Loaded Classes is empty) and no `jvm.memory.used_after_last_gc` (after-GC columns empty), `jvm.thread.count` only with `jvm.thread.daemon=true` and no `jvm.thread.state` (one unnamed split).

### DC-MET-04 Java runtime dashboard, APM-OTel variant (`classic_apm-otel_other-java`; what the ES probe actually rendered)
- **Feeds:** APM-SIG-05 as observed (JVM (Top 10), CPU usage, Heap/Non-heap memory usage, Heap memory pools, Thread count, Heap memory usage by pool). Needed only if ClickHouse ingestion mimics apm-server flattening. Differences from DC-MET-03: field names are the same metric names but attributes are flattened to `labels.jvm_memory_type`, `labels.jvm_memory_pool_name`; node = `service.node.name` (= service.instance.id); system CPU uses `jvm.system.cpu.utilization` (missing in gen.py: red error badge "Field jvm.system.cpu.utilization was not found"); Lens formBased + ES|QL with fixed `BUCKET(@timestamp, 1000, ?_tstart, ?_tend)`.
- **Computation:**
  | Panel | Aggregation |
  |---|---|
  | JVM (Top 10) table | terms(`service.node.name`, size 10, order by Heap avg desc, otherBucket) x columns: `Host name`=terms(host.name,size1), `CPU avg`=avg(jvm.cpu.recent_utilization), `Heap usage avg [%]`=avg(jvm.memory.used)/avg(jvm.memory.limit) filtered `labels.jvm_memory_type:"heap"`, `Heap memory avg`=avg(jvm.memory.used)[heap], `Non-heap memory avg`=avg(jvm.memory.used)[non_heap], `Thread count max`=max(jvm.thread.count) |
  | CPU usage (line) | avg/max of `jvm.system.cpu.utilization` (`System average/max`) and `jvm.cpu.recent_utilization` (`Process average/max`), y `Utilization [%]`, 2 decimals |
  | Heap / Non-heap memory usage | `WHERE jvm.memory.committed IS NOT NULL AND labels.jvm_memory_type=="heap"|"non_heap"` -> per `@timestamp`: used=SUM(jvm.memory.used), committed=SUM, limit=SUM; then `Limit=AVG(limit), Commited=AVG(committed), Used=AVG(used)` per 1000-bucket; y `Usage [bytes]` |
  | Heap memory pools (table) | terms(`labels.jvm_memory_pool_name`, size 5): `Committed [bytes]`,`Limit [bytes]`,`Used [bytes]` avg; `Used [%]`=avg(used where used exists)/avg(limit where limit exists) |
  | Thread count (line) | `Max`=max(jvm.thread.count), `Average`=avg(...) |
  | Heap memory usage by pool (line) | avg(used)/avg(limit), split terms(labels.jvm_memory_pool_name, top 3), y `Usage [%]` |
- **ClickHouse:** same as DC-MET-03 with `Attributes['jvm.memory.type']`, `Attributes['jvm.memory.pool.name']`. Edge: non-heap panel is EMPTY with gen.py data because the filter requires `jvm.memory.committed` and gen.py emits committed only for heap (APM-SIG-05 "No results found"); `Used [%]` for `G1 Old Gen` shows `-` for non-heap pool; system CPU series NULL.

### DC-MET-05 Go runtime dashboard (`otel_native-otel_other-go` and `classic_apm-otel_other-go`, same template, title "Go Runtime Metrics")
- **Feeds:** APM-SIG-06 (Go). **Endpoint:** none (Lens formBased). 4 line panels (24x15 each), x = `@timestamp` (interval auto, includeEmptyRows), no split, panel titles are empty ("Empty XY chart"):
  | Panel | Series (all `percentile 95` of field) | y axis title |
  |---|---|---|
  | Memory | `go.memory.used`, `go.memory.allocated`, `go.memory.allocations` | `Memory` |
  | Processors | `go.processor.limit` | - |
  | Goroutines | `go.goroutine.count` | - |
  | GC goal | `go.memory.gc.goal` | - |
- **Computation:** per time bucket `percentile(field, 95)` (Lens `percentile` = ES TDigest percentile) over all instances of the service (no per-instance split).
- **ClickHouse:**
  ```sql
  SELECT {bucket}(TimeUnix) t, quantileTDigestIf(0.95)(Value, MetricName='go.memory.used') used,
         quantileTDigestIf(0.95)(Value, MetricName='go.memory.allocated') alloc, quantileTDigestIf(0.95)(Value, MetricName='go.memory.allocations') allocs
  FROM otel_metrics_any WHERE ServiceName={svc} AND TimeUnix BETWEEN {start} AND {end} AND {env_filter} AND {kql}
    AND MetricName IN ('go.memory.used','go.memory.allocated','go.memory.allocations') GROUP BY t ORDER BY t
  ```
  (`go.goroutine.count`, `go.processor.limit`, `go.memory.gc.goal` the same way.) Bucket: Lens `auto` (target ~50 bars; 24 h -> 30 min).
- **Edge cases:** gen.py emits only `go.goroutine.count` and `go.memory.used`; the other three fields are missing -> series label "95th percentile of Missing field" with red error badge (APM-SIG-06). `go.memory.used` is a UpDownCounter in real OTel Go runtime instrumentation (`_sum` table, attribute `go.memory.type` = stack|other): the p95 then mixes types (Unverified) .

### DC-MET-06 Node.js runtime dashboards (`otel_native-otel_other-nodejs`, `classic_apm-otel_other-nodejs`)
- **Feeds:** APM-SIG-06 (Node). **Endpoint:** none. Series split by `terms(service.node.name, top 5)`, line charts, x `@timestamp` auto, metric = **last_value** per bucket per instance.
  | Dashboard | Panel | Field (filter `"<field>": *`) | y |
  |---|---|---|---|
  | classic_apm-otel_other-nodejs (observed) | Process Memory Usage | `process.memory.usage` (`Usage[bytes]`, bytes 2 dec) | bytes |
  | | Process CPU Utilization | `process.cpu.utilization` (percent 2 dec) | `Utilization[%]` |
  | | Event Loop Utilization | `nodejs.eventloop.utilization` (percent 2 dec) | `Utilization[%]` |
  | | Event Loop Delay | `nodejs.eventloop.delay.p90` (`p90`), `nodejs.eventloop.delay.p50` (`p50`) | `Delay [sec]` |
  | otel_native-otel_other-nodejs | Event Loop Utilization, Event Loop Delay only (same fields) | | |
- **ClickHouse:**
  ```sql
  SELECT {bucket}(TimeUnix) t, ResourceAttributes['service.instance.id'] inst,
         argMaxIf(Value, TimeUnix, MetricName='nodejs.eventloop.delay.p90') p90, argMaxIf(Value, TimeUnix, MetricName='nodejs.eventloop.delay.p50') p50
  FROM otel_metrics_any WHERE ServiceName={svc} AND ... AND MetricName IN ('nodejs.eventloop.delay.p90','nodejs.eventloop.delay.p50')
  GROUP BY t, inst   -- keep top-5 instances: instances ranked by terms agg default (doc_count desc)
  ```
  Series label = `<instance> - p90` / `- p50` (SPEC). Top-5 selection = by number of docs (Lens terms default, `orderBy: column` of the metric for p90 panel). Unverified exact order key.
- **Edge cases:** gen.py emits only `nodejs.eventloop.delay.p99` (not p90/p50) and NO `nodejs.eventloop.utilization`; it emits `process.cpu.utilization` and `process.memory.usage` for every service. So for the native template the fixture would give empty panels; the classic template shows memory/CPU lines per instance (`frontend-6c8d9-abcde`, `frontend-6c8d9-fghij`) and the event-loop panels with missing-field badge. Real OTel `@opentelemetry/instrumentation-runtime-node` emits `nodejs.eventloop.delay.{min,max,mean,stddev,p50,p90,p99}` and `nodejs.eventloop.utilization` (histogram -> `_histogram`) Unverified.

### DC-MET-07 Python / PHP / .NET runtime dashboards (OTel-native / APM-OTel)
- **Feeds:** none in SPEC (python in the fixture got "not available" because gen.py's agent is `opentelemetry/python` but the ES docs have no `telemetry.sdk.*` -> key `classic_apm-otel_other-python`, which does not exist). In ClickHouse, python (`otel_native-otel_other-python`), php exist; dotnet native does not.
- **python (title "Python metrics upstream otel"):** panel `Memory usage` = `avg(metrics.process.runtime.cpython.memory)` filtered `attributes.type:"rss"` (bytes 0 dec) -> CH: `MetricName='process.runtime.cpython.memory' AND Attributes['type']='rss'`; panel `GC stats` = three lines `max(cpython.gc.collected_objects)`, `max(cpython.gc.collections)`, `max(cpython.gc.uncollectable_objects)` split by `filters` (per generation, Unverified: the filters definition not printed).
- **php (ES|QL, `TS` and `FROM`, 1-minute buckets):** `CPU Time` rate of `process.cpu.time` by `cpu.mode` (user/system) `SUM(RATE())` s/s; `CPU Context Switches` rate of `process.context_switches` by `process.context_switch.type`; `Memory Usage` avg `php.memory.usage` by `memory.type` (emalloc|overhead), `php.memory.peak_usage`; `Memory Limit vs Usage` `php.memory.limit`; OPcache panels (`php.opcache.{memory_used,memory_free,memory_wasted,interned_strings.*,hit_rate,hits,misses,cached_scripts}`), GC (`php.gc.{roots,threshold,runs,collected,collector_time,destructor_time,free_time}`), SDK queues (`otel.sdk.processor.{span,log}.queue.{size,capacity}`, utilisation % = size/capacity*100), `SDK Overview` table per `service.name`. Rates of counters: `rate = (max(v)-min(v))/(span seconds)` per series, summed over series (`SUM(RATE())`, counter-reset handling in TS mode).
- **dotnet (classic_apm-otel_other-dotnet; not available native):** table (terms host.name, size 25): `process.memory.usage`, `process.runtime.dotnet.gc.collections.count` (labels.generation gen0/1/2), `process.runtime.dotnet.thread_pool.threads.count` as last_value; `Allocated physical memory` avg/max of `process.memory.usage`; `Average GC heap size by generation` avg of `process.runtime.dotnet.gc.heap.size` filtered by `labels.generation` gen0/gen1/gen2/loh/poh.
- **ClickHouse:** pattern `avgIf/maxIf/argMax` as DC-MET-03; counters via `max(Value)-min(Value)` per bucket (monotonic `_sum`, cumulative) or `deltaSumTimestamp`. Edge: gen.py emits for python/dotnet only the 4 common metrics (`system.*`, `process.*`).

### DC-MET-08 `GET /internal/apm/services/{svc}/metrics/charts` (legacy chart list; classic agents only)
- **Feeds:** none for OTel agents in 9.6 (page fetches it but renders the Lens dashboard; the call was captured in all three runtime raw files; for `opentelemetry/*` agents it is Unverified whether the response is used at all). Listed because it is the only server-side contract the tab exposes and defines the "classic" chart set.
- **Params:** `agentName, environment, kuery, serviceNodeName?, start, end`. **Source:** `processor.event=metric` in `metrics-apm*,apm-*,metrics-*.otel-*`, raw docs only. Filters: `service.name`, (`service.node.name`), range, env, kuery, per-chart extras. `hasOTelMetrics` = any doc with one of `process.runtime.jvm.cpu.utilization | process.runtime.jvm.memory.usage | process.runtime.jvm.threads.count | system.cpu.utilization | system.memory.utilization` in range (size 1).
- **Computation:** per chart `date_histogram(@timestamp, fixed_interval = max(bucketSize, metricsInterval) s [DC-SHARED bucket size; 1800 s for 24 h], min_doc_count 0, extended_bounds [start,end])`, series = sub-agg; `overallValue` = same agg over whole range; if `hits.total==0` then `series=[]`. Value null/NaN -> `y:null`. Chart list:
  | Agent | key / title / yUnit | Series key = agg(field) (OTel fields; classic in parentheses) |
  |---|---|---|
  | all | `cpu_usage_chart` "CPU usage" percent | `systemCPUAverage`/`systemCPUMax` = avg/max(`system.cpu.utilization` [classic `system.cpu.total.norm.pct`]); `processCPUAverage`/`processCPUMax` = avg/max(`system.process.cpu.total.norm.pct`) (for java OTel: `jvm.system.cpu.utilization` / `jvm.cpu.recent_utilization` as legacy `process.runtime.jvm.system.cpu.utilization` / `process.runtime.jvm.cpu.utilization`) |
  | all | `memory_usage_chart` "System memory usage" percent | OTel: `memoryUsedAvg`/`memoryUsedMax` = avg/max(`system.memory.utilization`) filter exists; classic: cgroup `usage/limit` script else `1 - system.memory.free/system.memory.total` |
  | java | `heap_memory_area_chart` "Heap Memory" bytes (area) | `heapMemoryUsed`/`Committed`/`Max` = avg(`process.runtime.jvm.memory.usage|committed|limit`) filter `labels.type=heap` and `agent.name in [java, opentelemetry/java, otlp/java]` (classic `jvm.memory.heap.used|committed|max`) |
  | java | `non_heap_memory_area_chart` "Non-Heap Memory" bytes | same with `labels.type=non_heap` (classic `jvm.memory.non_heap.*`) |
  | java | `thread_count_line_chart` "Thread Count" number | `threadCount` avg, `threadCountMax` max of `process.runtime.jvm.threads.count` (classic `jvm.thread.count`) |
  | java | `gc_rate_line_chart` "Garbage collection per minute" integer | per `terms(labels.gc)`: `value_count(process.runtime.jvm.gc.duration)` -> `derivative` -> `max(0,d)` -> `round(d * 60/bucketSizeSeconds, 1)` (classic `jvm.gc.count` max) |
  | java | `gc_time_line_chart` "Garbage collection time spent per minute" time(ms) | same with `sum(process.runtime.jvm.gc.duration)` x1000 ms (classic `jvm.gc.time`) |
  Non-java agents get only the first two charts.
- **Response shape:** `{charts: {title:string; key:string; yUnit:'percent'|'bytes'|'number'|'integer'|'time'; description?:string; series:{title:string; key:string; type:'linemark'|'area'; overallValue:number|null; data:{x:number;y:number|null}[]}[]}[]}`.
- **ClickHouse:** not needed if Lens-style dashboards (DC-MET-03..07) are reimplemented; if kept, `avg/max(Value)` per `{bucket}` on the gauge table, GC rate = `greatest(0, lagInFrame diff of sum/count) * 60/bucketSec`. NOTE legacy field names (`process.runtime.jvm.*`) differ from what gen.py emits (`jvm.*`), which is why the captured java result has null CPU series and an empty heap chart.
- **Edge cases:** nulls kept in series; gc counter reset -> 0; `series=[]` for charts without data (heap chart in capture: `series: []`).

### DC-MET-09 `Node name` control (pinned options list) + `GET /internal/apm/services/{svc}/metrics/nodes`
- **Feeds:** APM-SIG-04 `Node name` list ("Exists", instances with doc counts, "Appears in N documents"). Client-only control on the Lens data view: field `service.node.name`, no ES|QL; its selection filters the dashboard (not in URL; not applied to its own options).
- **Computation:** options = `terms(service.node.name, size 10?)` with doc counts over the dashboard's time range + service filter + env filter (Unverified size/sort default: options-list sorts by doc_count desc). Selected value adds `service.node.name: <v>` as a filter to every panel.
- **ClickHouse:**
  ```sql
  SELECT ResourceAttributes['service.instance.id'] AS value, count() AS doc_count
  FROM otel_metrics_any WHERE ServiceName={svc} AND TimeUnix BETWEEN {start} AND {end} AND {env_filter}
  GROUP BY value ORDER BY doc_count DESC LIMIT 50   -- 'Exists' item = count of rows where value != ''
  ```
  Panel filter: `ResourceAttributes['service.instance.id'] IN ({selected})`.
- **`metrics/nodes`** (`{serviceNodes:{name,hostName,cpu,heapMemory,nonHeapMemory,threadCount}[]}`) is only used by the jruby JVM-table fallback; not needed for OTel. Unverified columns (not read).
- **Edge cases:** no data -> control hidden. The fixture shows `checkout-7d9f4-q8r1s 7,332`, `k2m4p 7,185`, `x5v7w 7,177` (doc counts of metrics docs, not time-series points).

### DC-MET-10 Metric name map: Elastic/legacy field -> OTel metric name in `otel_metrics_*`, and what gen.py emits
| Concept (Kibana field / legacy) | OTel semconv metric name (CH `MetricName`) | Table, attrs | gen.py emits? (gauge unless noted) |
|---|---|---|---|
| `system.cpu.utilization` (legacy classic `system.cpu.total.norm.pct`) | `system.cpu.utilization` | gauge, ratio 0..1 (attr `system.cpu.state`) | yes (`system.cpu.utilization`, no state attr) |
| `system.memory.utilization` (classic `1 - free/total`) | `system.memory.utilization` | gauge (`system.memory.state=used`) | yes, `system.memory.state=used` |
| `system.process.cpu.total.norm.pct`, `process.cpu.utilization` | `process.cpu.utilization` | gauge | yes |
| `process.memory.usage` | `process.memory.usage` | gauge/sum By | yes |
| `jvm.memory.heap.used|committed|max` / `process.runtime.jvm.memory.usage|committed|limit` | `jvm.memory.used`, `jvm.memory.committed`, `jvm.memory.limit` (`jvm.memory.type`, `jvm.memory.pool.name`) | sum(non-monotonic) in real SDKs | yes: heap `G1 Old Gen` used/committed/limit; non_heap `Metaspace` used only |
| `jvm.memory.used_after_last_gc` | same name | sum | no |
| `jvm.thread.count` / `process.runtime.jvm.threads.count` | `jvm.thread.count` (`jvm.thread.state`, `jvm.thread.daemon`) | sum | yes, only `jvm.thread.daemon=true` |
| `jvm.cpu.recent_utilization` / `process.runtime.jvm.cpu.utilization` | `jvm.cpu.recent_utilization` | gauge | yes |
| `jvm.system.cpu.utilization` / `process.runtime.jvm.system.cpu.utilization` | `jvm.system.cpu.utilization` (experimental) | gauge | no |
| class count | `jvm.class.count` (also `jvm.class.loaded` counter) | sum | emits `jvm.class.loaded` only |
| `jvm.gc.time|count` / `process.runtime.jvm.gc.duration` | `jvm.gc.duration` (`jvm.gc.name`, `jvm.gc.action`) histogram in real SDKs | histogram | emitted as cumulative monotonic `sum` (s) |
| `go.goroutine.count`, `go.memory.used|allocated|allocations|gc.goal`, `go.processor.limit` | same names | gauge/sum | `go.goroutine.count`, `go.memory.used` only |
| `process.runtime.go.*` (legacy Go runtime instrumentation) | not read by 9.6 dashboards | - | no |
| `nodejs.eventloop.delay.p50|p90|p99`, `nodejs.eventloop.utilization` | same names (seconds / ratio) | gauge/histogram | `nodejs.eventloop.delay.p99` only |
| python `process.runtime.cpython.memory` (`type=rss`), `cpython.gc.*` | same | gauge/sum | no |
| .NET `process.runtime.dotnet.gc.*` | same (legacy) | | no |
`gen.py` per resource: `service.name, service.version, service.instance.id (= pod), deployment.environment(.name), telemetry.sdk.{language,name=opentelemetry,version}, host.name, k8s.pod.name, k8s.namespace.name, k8s.node.name, container.id (hex of pod x4, 64 chars), cloud.provider=aws, cloud.region, process.runtime.name`. Cadence: every 60 s live, every 300 s backfill. apm-server stores metric names as top-level fields and attributes as `labels.<a_b>` (dots -> `_`); ClickHouse keeps `Attributes['jvm.memory.type']` etc.

---

### DC-INFRA-01 `GET /internal/apm/services/{svc}/infrastructure_attributes`
- **Feeds:** APM-SIG-08 (Infrastructure tab), and the Logs tab (APM-SIG-01, container ids). **Params:** `environment (ENVIRONMENT_ALL), kuery, start, end, agentName?` (Infrastructure tab sends `agentName`; Logs tab does not).
- **Source:** raw metric docs (`processor.event=metric`, `metrics-apm*,apm-*,metrics-*.otel-*`); no rollup.
- **Computation:** filter `service.name={svc}` + range + env + kuery; three terms aggs size 500: `containerIds=terms(container.id)`, `hostNames=terms(host.name)`, `podNames=terms(k8s.pod.name if agent is opentelemetry/* else kubernetes.pod.name)`.
  If OTel and `podNames` non-empty: second query (no processor.event filter, no service filter, range + kuery, `k8s.pod.name in podNames`) -> `containerIds=terms(container.id, 500)` (replaces the first list).
  If `containerIds` non-empty: `hostNames` is **replaced** by `terms(host.name,500)` from the infra metrics client: index `metrics-*,metricbeat-*`-like infra indices, filter `container.id in containerIds` + range; else keep service hostNames.
- **Response shape:** `{containerIds:string[]; hostNames:string[]; podNames:string[]}` (observed checkout-service: 5 container ids (hex of pod name x4), hostNames `node-a, node-c, node-eu-1, ...` (incl. `node-stg` when ENV all), `podNames: []` because the ES docs carry `kubernetes.pod.name`, while the request used `k8s.pod.name`).
- **ClickHouse:**
  ```sql
  SELECT groupUniqArray(500)(ResourceAttributes['container.id']) containerIds,
         groupUniqArray(500)(ResourceAttributes['host.name'])    hostNames,
         groupUniqArray(500)(ResourceAttributes['k8s.pod.name']) podNames
  FROM otel_metrics_any WHERE ServiceName={svc} AND TimeUnix BETWEEN {start} AND {end} AND {env_filter} AND {kql}
  ```
  (drop empty strings). Host names via containers: `SELECT groupUniqArray(500)(ResourceAttributes['host.name']) FROM otel_metrics_any WHERE ResourceAttributes['container.id'] IN {containerIds} AND TimeUnix BETWEEN ...` (any service). In CH there is no separate classic/OTel field naming: always the `k8s.pod.name` path.
- **Edge cases:** all three empty -> prompt "There is no data to display"; request failure -> "Unable to load your infrastructure data". Kibana `terms` returns buckets by doc_count desc; order matters little.

### DC-INFRA-02 Infrastructure tab tables (Containers / Pods / Hosts)
- **Feeds:** APM-SIG-08. **Endpoint:** rendered by `metricsDataAccess` tables (`HostMetricsTable`, `ContainerMetricsTable`, `PodMetricsTable`) with a KQL built from DC-INFRA-01: containers `container.id: ("a" OR "b" ...)`, pods `k8s.pod.name | kubernetes.pod.name: (...)` (OTel agent -> `k8s.pod.name`), hosts `host.name: (...)`. Tabs: `containers` hidden if no containerIds, `pods` hidden if no podNames, `hosts` always. Default tab = first visible. Time range = picker.
- **Hosts request (replayed):** `POST /api/metrics/infra/host` body `{query:{bool:{...kql}}, from, to, metrics:[cpuV2, diskSpaceUsage, memory, memoryFree, normalizedLoad1m, rxV2, txV2], limit, schema:'ecs'|'semconv'}` (semconv drops rx/tx). `entityType` accepted: `host|pod` only (container table uses a different internal route; Unverified).
  ES for `schema=ecs`: (1) names: `terms(host.name, size=limit, order _key asc)` on `metrics-*,metricbeat-*`, filter `event.module=system OR metricset.module=system`; (2) all-hosts metrics for those names: `cpuV2=avg(system.cpu.total.norm.pct)`, `memory=avg(system.memory.actual.used.pct)`, plus latest `host.os.name`, `cloud.provider`, `host.ip` (top_metrics sort @timestamp desc). For `schema=semconv`: filter `data_stream.dataset = hostmetricsreceiver.otel` (OTel Collector `hostmetrics` receiver); metric field names Unverified.
  Response row: `{name, metadata:[{name:'host.os.name'|'cloud.provider'|'host.ip', value}], metrics:[{name, value}], hasSystemMetrics:boolean}`; observed rows exist for node-a/b/c/eu-1/stg with all metric values `null`, `hasSystemMetrics:false`.
- **Why the tab is empty for this fixture (SPEC):** table queries require infra metrics from system/hostmetrics modules (`event.module=system` or dataset `hostmetricsreceiver.otel`); gen.py's app-emitted `system.cpu.utilization` is not that. Only the app signals exist.
- **ClickHouse:** hosts table:
  ```sql
  SELECT ResourceAttributes['host.name'] host,
         avgIf(Value, MetricName='system.cpu.utilization')  cpu,            -- semconv hostmetrics: or 1 - idle share of system.cpu.time
         avgIf(Value, MetricName='system.memory.utilization' AND Attributes['system.memory.state']='used') mem,
         anyLast(ResourceAttributes['cloud.provider']), anyLast(ResourceAttributes['host.ip'])
  FROM otel_metrics_any WHERE ResourceAttributes['host.name'] IN {hostNames} AND TimeUnix BETWEEN {start} AND {end}
  GROUP BY host ORDER BY host LIMIT {limit}
  ```
  Whether to require a hostmetrics marker (e.g. ScopeName like `%hostmetricsreceiver%`) so app-emitted `system.*` do not populate the tab is a product decision; mark `hasSystemMetrics = count(MetricName like 'system.%' from hostmetrics scope) > 0`. Unverified: semconv column formulas (`diskSpaceUsage`, `memoryFree`, `normalizedLoad1m`, rx/tx).
- **Edge cases:** `limit` default Unverified (UI value); empty lists produce a table with no rows.

---

### DC-LOGS-01 Logs tab (embedded log stream / Discover grid)
- **Feeds:** APM-SIG-01, APM-SIG-02, APM-SIG-03 (Open in Discover). **Endpoint:** `GET /internal/apm/services/{svc}/infrastructure_attributes` (params `environment, kuery, start, end` — only `containerIds` is used) then a direct ES `_search` from the browser (Discover data grid) against the logs source `logs-*` (APM logs live in `logs-apm.app.<service>-default`; Discover data view `logs*,-logstash*,filebeat-*`).
- **Computation (filters built in the browser, component `ServiceLogs`):**
  ```
  documentFilters = kuery ? [ toElasticsearchQuery(fromKueryExpression(kuery)) ] : []         // invalid KQL is swallowed -> [] (no error shown, SPEC)
  nonHighlightingFilter = bool{ should: [
      A: service filter:   env=ALL          -> term service.name={svc}
                           env=NOT_DEFINED  -> bool{ filter:[term service.name], must_not:[exists service.environment] }
                           env=value        -> bool{ filter:[term service.name, term service.environment=value] }
      B: (containerIds.length>0) bool{ filter:[ terms container.id: containerIds ], must_not:[ term service.name:"*" ] }
  ], minimum_should_match: 1 }
  query = bool.filter[ range @timestamp (picker), nonHighlightingFilter, ...documentFilters ]
  sort  = @timestamp desc ; columns @timestamp + "Summary" (resource chips: service.name, host.name, k8s namespace, service.instance.id/pod; then message)
  ```
  Note: `must_not term service.name: "*"` is a literal-term match (not a wildcard), so branch B matches ANY log with one of the service's container ids, including logs that carry another service.name (Unverified effect, intent is "logs without service.name"). Page-level count = hit count ("1,577 documents" for checkout-service/24 h; grid pages by scroll, 500 first page).
  "Open logs in Discover" link: locator `DISCOVER_APP_LOCATOR` with absolute time range, data view above, `query:{kuery}` and the custom filter pill "Contextual log entries" = the same `nonHighlightingFilter`.
  "Log Patterns" (ML categorization): needs Platinum/trial; ClickHouse can implement patterns later (out of scope).
- **Comparison:** none.
- **Response shape (per row, Discover hit):** `{ '@timestamp':string; message:string; 'service.name':string; 'service.environment'?:string; 'host.name'?:string; 'container.id'?:string; 'k8s.namespace.name'?:string; 'service.instance.id'?:string; 'trace.id'?:string; 'span.id'?:string; 'log.level'?:string (severity_text) }`. ES doc seen: `message, log.level (INFO), labels.logger_name, trace.id, span.id, event.severity, service.name/environment/node.name, kubernetes.*, container.id, host.name, cloud.*`.
- **ClickHouse:**
  ```sql
  SELECT Timestamp, ServiceName, SeverityText, SeverityNumber, Body, TraceId, SpanId,
         ResourceAttributes['host.name'] host, ResourceAttributes['k8s.namespace.name'] ns,
         ResourceAttributes['service.instance.id'] inst, LogAttributes
  FROM otel_logs
  WHERE Timestamp BETWEEN {start} AND {end}
    AND ( (ServiceName = {svc} AND {env_filter})
          OR (ResourceAttributes['container.id'] IN {containerIds} AND ServiceName = '') )   -- intended semantics; see note above
    AND {kql}
  ORDER BY Timestamp DESC LIMIT 500            -- count query: SELECT count() ...
  ```
  `containerIds` from DC-INFRA-01 (cache per request). Search box KQL -> `{kql}` over `Body`, `SeverityText`, `LogAttributes[k]`, `ResourceAttributes[k]`; free text applies to `Body` (Unverified: Kibana runs it against all text fields). With ClickHouse the container branch is only needed when logs lack a `service.name`; OTel logs always carry resource `service.name`, so branch A usually suffices.
- **Edge cases:** invalid KQL -> no results, no error; KQL `log.level: error` finds 0 on the fixture (gen writes `severity_text`/`log.level`? ES doc shows `log.level: INFO`, so `log.level:error` is case-sensitive: INFO/WARN/ERROR upper-case); empty window -> "No results found"; env NOT_DEFINED branch; no containerIds -> only branch A.

### DC-LOGS-02 Trace logs (transaction detail "Logs" tab; action menu "Trace logs")
- **Feeds:** APM-SIG-03 (`5 documents` in trace sample card). **Endpoint:** Discover grid / link, no APM route.
- **Computation:** filter `trace.id = "<traceId>"` over the logs source (`logs-*`), time range = trace sample time range padded (Unverified), sort `@timestamp desc`, same columns as DC-LOGS-01 across all services of the trace. Row detail flyout shows `Trace ID`, `span.id`; no span-level filter in this build.
- **ClickHouse:** `SELECT ... FROM otel_logs WHERE TraceId = {traceId} AND Timestamp BETWEEN {traceStart} - {pad} AND {traceEnd} + {pad} ORDER BY Timestamp DESC`; consider a `bloom_filter` skip index on `TraceId`.
- **Edge cases:** trace without logs -> empty grid; logs lacking TraceId are not matched.

---

### DC-ALERT-01 `GET /internal/apm/services/{svc}/alerts_count`
- **Feeds:** service header "Alerts" badge, APM-SIG-10 (count). **Params:** `start, end, environment` (kuery intentionally ignored).
- **Source:** alerts-as-data index `.alerts-observability.apm.alerts-default` (ES) — in ClickHouse: the alerts table of the new alerting engine (DC-ALERT-08).
- **Computation:** `badgesEnd = end >= now ? end : now` (a past picker end is extended to now: only *currently active* alerts count). Filter: `kibana.alert.status = active`; `kibana.alert.time_range` overlaps [start, badgesEnd] (alert lifetime, not `@timestamp`); `service.name = {svc}`; environment: ALL none; else `environmentQuery(env) OR (rule_type_id = slo.rules.burnRate AND (service.environment = '*' OR service.environment missing))`. Agg `terms(service.name)` -> `cardinality(kibana.alert.uuid)`.
  `alertsCount = servicesAlerts[0]?.alertsCount ?? 0`.
- **Response shape:** `{serviceName:string; alertsCount:number}` (observed `{checkout-service, 0}`; ES request not logged by `_inspect`).
- **ClickHouse:**
  ```sql
  SELECT uniqExact(alert_uuid) FROM apm_alerts
  WHERE status='active' AND service_name={svc} AND {env_filter_alert}
    AND time_range_start <= greatest({end}, now()) AND (time_range_end IS NULL OR time_range_end >= {start})
  ```
- **Edge cases:** no alerts -> `{serviceName, alertsCount: 0}`; the inventory list uses the same code with `terms(service.name, size=maxNumServices)`.

### DC-ALERT-02 Alerts tab list (`/services/{svc}/alerts`)
- **Feeds:** APM-SIG-10. **Endpoint:** no APM route: the tab embeds the shared Observability alerts table/search bar (ES query on `.alerts-observability.apm.alerts-*` via the alerting `_find`/search API, `POST /internal/rac/alerts/find`). Not observed with data (0 alert docs); everything below except the filter is Unverified standard Kibana behaviour.
- **Computation:** rule types = `apm.error_rate, apm.transaction_error_rate, apm.transaction_duration, apm.anomaly` (+ SLO burn rate for the service); base filter `service.name = {svc}` + environment (same as DC-ALERT-01); time range on `@timestamp` of the alert doc (Unverified: range field); KQL search bar (`Search alerts (e.g. kibana.alert.evaluation.threshold > 75)`) over alert fields; controls `Status` (default `active`), `Rule`, `Group`, `Tags` = options-lists with counts over the filtered result; invalid KQL = empty table, no error.
  Default columns: Status, Last status update (`@timestamp`), Duration (`kibana.alert.duration.us`), Rule name (`kibana.alert.rule.name`), Group (`kibana.alert.grouping`), Reason (`kibana.alert.reason`). Evaluation value rendered by rule type: `apm.transaction_duration` -> duration (µs -> formatted), `apm.transaction_error_rate` -> percent, `apm.error_rate` -> "N errors".
- **Response shape (row):** `{ 'kibana.alert.uuid':string; 'kibana.alert.status':'active'|'recovered'|'untracked'; '@timestamp':string; 'kibana.alert.start':string; 'kibana.alert.end'?:string; 'kibana.alert.duration.us':number; 'kibana.alert.rule.name':string; 'kibana.alert.rule.rule_type_id':string; 'kibana.alert.reason':string; 'kibana.alert.evaluation.value':number; 'kibana.alert.evaluation.threshold':number; 'kibana.alert.grouping': {service:{name,environment}, transaction:{type,name}}; 'service.name'; 'service.environment'; 'transaction.type'?; 'transaction.name'?; 'kibana.alert.workflow_status'; 'kibana.alert.flapping':boolean }`.
- **ClickHouse:** table `apm_alerts` (one row per alert instance, ReplacingMergeTree by `alert_uuid, updated_at`): `alert_uuid, rule_id, rule_name, rule_type_id, status, start, end, last_updated, duration_us, reason, evaluation_value, evaluation_threshold, service_name, service_environment, transaction_type, transaction_name, grouping Map(String,String), tags Array(String), flapping, workflow_status`. Query = `SELECT ... FROM apm_alerts FINAL WHERE service_name={svc} AND {env_filter_alert} AND {kql} AND last_updated BETWEEN {start} AND {end} AND status IN {status_filter} ORDER BY last_updated DESC LIMIT 100`; option lists = `GROUP BY` counts.
- **Edge cases:** empty -> "No results match your search criteria"; Status default `active`.

### DC-ALERT-03 Rule type `apm.transaction_duration` (Latency threshold) — executor
- **Feeds:** APM-SIG-09 (rule definition), APM-SIG-10 (resulting alerts). **Schedule:** `schedule.interval` default `1m`; `alert_delay.active=1`; flapping defaults (4 changes / 20 runs); window evaluated at run time, **no upper time bound**: `@timestamp >= now - windowSize windowUnit`.
- **Params:** `{serviceName?, transactionType?, transactionName?, environment, aggregationType:'avg'|'95th'|'99th', threshold (ms), windowSize, windowUnit:'s'|'m'|'h'|'d', groupBy?: string[], searchConfiguration?: {query:{query: KQL}}}`. Defaults from the flyout: avg, 1500 ms, 5 m; predefined group fields always `[service.name, service.environment, transaction.type]` UNION `groupBy` (default groupBy `[service.name, service.environment, transaction.type, transaction.name]`).
- **Source:** raw `transaction` docs when `searchAggregatedTransactions == never`, else the 1m transaction metric rollup (`metrics-apm.transaction.1m`, filter `exists transaction.duration.histogram`, exclude 10m/60m and `service_transaction` docs). Field = `transaction.duration.us` (raw) or `transaction.duration.histogram`.
- **Computation:**
  ```
  filter: range @timestamp >= now-window
          AND term service.name / transaction.type / transaction.name (only when the param is set; empty string ignored)
          AND environment filter (DC-SHARED)
          AND (KQL filter from searchConfiguration  — when present the term filters above are NOT applied)
  agg:    multi_terms(fields = allGroupByFields; service.environment missing -> 'ENVIRONMENT_NOT_DEFINED'; size 1000;
                      order by avgLatency desc | pctLatency.<95|99> desc)
            avg(transaction.duration) | percentiles(95|99)  + top_hits(1, _source = [agent.name, service.name, service.environment, service.language.name, labels*])
  fire:   value != null AND value > threshold * 1000      (µs compare; STRICT '>')
  alertId = group key values joined with '_'
  ```
- **Alert payload / context (what the UI and actions see):**
  - `reason` = `"{Avg.|95th|99th} latency is {asDuration(value)} in the last {interval} for {group}. Alert when > {asDuration(threshold)}."` where `Avg.` for avg, `{interval}`=`formatDurationFromTimeUnitChar(size, unit)` (e.g. "5 mins"), `{group}` = `service: checkout-service, env: production, type: request, name: POST /checkout` (labels: service, env (`Not defined` for missing), type, name; other fields keep full name).
  - alert doc: `kibana.alert.evaluation.value` (µs), `kibana.alert.evaluation.threshold` (threshold*1000 µs), `kibana.alert.grouping` (unflattened group fields), `kibana.alert.reason`, `kibana.alert.index_pattern`, `processor.event=transaction`, `transaction.name`=param, plus group fields and source fields from top_hits (flattened; `labels.*` kept as-is).
  - action context: `{alertDetailsUrl, interval, reason, transactionName (param), threshold (ms), triggerValue (formatted duration), viewInAppUrl (service transactions page for service/env/type), grouping, serviceName, environment, transactionType, transactionName (from group)}`. Recovered alerts reuse stored reason/value.
- **Response shape (rule definition for the UI):** `{id, name, rule_type_id:'apm.transaction_duration', consumer:'apm', params, schedule:{interval:string}, tags:string[] (default ['apm','service.name:<svc>']), actions:[], alert_delay:{active:number}, enabled:boolean}`.
- **ClickHouse:**
  ```sql
  SELECT ServiceName, {env_expr} AS env /* '' -> 'ENVIRONMENT_NOT_DEFINED' */, {txn_type} AS ttype,
         SpanName AS tname,                                        -- only when in groupBy
         avg(Duration)/1000 AS v_avg_us,                           -- or quantile(0.95)(Duration)/1000 / quantile(0.99)(Duration)/1000
         argMax(ResourceAttributes, Timestamp) AS src
  FROM otel_traces
  WHERE {is_txn} AND Timestamp >= now() - INTERVAL {windowSize} {unit}
    AND (ServiceName={svc}) AND ({txn_type}={type}) AND (SpanName={name}) AND {env_filter}   -- each only if param set
  GROUP BY ServiceName, env, ttype, tname
  HAVING v_avg_us > {threshold_ms} * 1000
  ORDER BY v_avg_us DESC LIMIT 1000
  ```
  `{is_txn}`, `{txn_type}` per SPAN_SOURCE / DC-SHARED. Use raw spans for windows <= 1 h; a 1m rollup (`quantile`/`avg` states) is optional. Extra groupBy fields -> `SpanAttributes[k]`/`ResourceAttributes[k]` per SPAN_SOURCE.
- **Edge cases:** no spans -> no alerts, previous alerts recover; null aggregate skipped; very long windows ignore alert delay; evaluates only the *latest* window (a rule created after the data period does not fire on history, SPEC).

### DC-ALERT-04 Rule type `apm.transaction_error_rate` (Failed transaction rate) — executor
- **Params:** same as DC-ALERT-03 minus `aggregationType`; `threshold` in percent (default 30), window 5 m, interval 1 m, groupBy default `[service.name, service.environment, transaction.type, transaction.name]` over predefined `[service.name, service.environment, transaction.type]`.
- **Source:** raw transactions or the 1m transaction rollup (`_doc_count`-weighted), same selection as DC-ALERT-03.
- **Computation:**
  ```
  filter: range @timestamp >= now-window; event.outcome in (failure, success)  [unknown excluded]; term filters / KQL as DC-ALERT-03
  agg:    multi_terms(allGroupByFields, size 1000, order _count desc) -> terms(event.outcome) {doc_count} + top_hits source fields (from failure bucket)
  rate  = failed / (failed + successful) * 100       // NaN when both 0 cannot occur (bucket exists)
  fire  = rate >= threshold                          // '>=' (differs from latency '>')
  ```
- **Context:** `reason = "Failed transactions is {asPercent(rate,100)} in the last {interval} for {group}. Alert when > {asPercent(threshold,100)}."`; `kibana.alert.evaluation.value = rate` (0-100), `threshold`; context `{reason, threshold, triggerValue: asDecimalOrInteger(rate), transactionName, interval, grouping, viewInAppUrl, serviceName, environment, transactionType, transactionName}`. Source fields come from the failure bucket (`getApmAlertSourceFields(failedOutcomeBucket)`).
- **ClickHouse:**
  ```sql
  SELECT ServiceName, env, ttype, tname,
         countIf({outcome}='failure') f, countIf({outcome}='success') s, f/(f+s)*100 AS rate
  FROM otel_traces WHERE {is_txn} AND Timestamp >= now()-INTERVAL {w} {u} AND {outcome} IN ('failure','success') AND {filters}
  GROUP BY ServiceName, env, ttype, tname HAVING rate >= {threshold} ORDER BY (f+s) DESC LIMIT 1000
  ```
  `{outcome}` = SPAN_SOURCE event.outcome expression (StatusCode/http rule). `unknown` outcome (none in SPAN_SOURCE) is excluded by construction.
- **Edge cases:** groups with no failures have rate 0 -> never fire for threshold > 0; a group with `failed=0, success=0` cannot exist.

### DC-ALERT-05 Rule type `apm.error_rate` (Error count threshold) — executor
- **Params:** `{serviceName?, environment, errorGroupingKey?, threshold (count, default 25), windowSize, windowUnit, groupBy?, searchConfiguration?}`; group fields `[service.name, service.environment]` UNION groupBy (default `[service.name, service.environment, transaction.name]`; flyout lists error key as option).
- **Source:** raw `error` documents (`indices.error` = `logs-apm.error-*`); never rollups.
- **Computation:**
  ```
  filter: range @timestamp >= now-window; processor.event=error; term service.name / error.grouping_key (if set); env; KQL
  agg:    multi_terms(allGroupByFields, size 1000, order _count desc) + top_hits(1) source fields
  count = bucket.doc_count ; fire = count >= threshold      // '>=' (reason text says '>')
  ```
- **Context:** `reason = "Error count is {count} in the last {interval} for {group}. Alert when > {threshold}."` (group labels include `error key`/`error name` for `error.grouping_key`/`error.grouping_name`); alert doc `kibana.alert.evaluation.value = count`, `threshold`, `error.grouping_key = param`; context `{reason, threshold, triggerValue: count, errorGroupingKey (param), interval, viewInAppUrl (service errors page), grouping, serviceName, environment, transactionName?, errorGroupingKey/Name from group}`.
- **ClickHouse:** errors are exceptions (SPAN_SOURCE): count of exception events
  ```sql
  SELECT ServiceName, env, tname /*parent txn name if in groupBy: join via TraceId/SpanId (Unverified)*/, count() AS cnt
  FROM otel_traces ARRAY JOIN Events AS ev
  WHERE ev.Name='exception' AND Timestamp >= now()-INTERVAL {w} {u} AND {filters} [AND error_grouping_key = {key}]
  GROUP BY ServiceName, env, tname HAVING cnt >= {threshold} ORDER BY cnt DESC LIMIT 1000
  ```
  `error.grouping_key` = materialised column per SPAN_SOURCE. Note: `transaction.name` of an error requires the owning transaction; Kibana has it on the error doc (denormalised). Plan a materialised `TransactionName` on exception rows.
- **Edge cases:** no errors -> no buckets; `errorGroupingKey` filter has no env partition; counts include spans' exception events only, not log-based errors (OTel logs excluded, Unverified vs `logs-apm.error`).

### DC-ALERT-06 Rule type `apm.anomaly` (note only)
- Needs ML (Platinum/trial). Params `{serviceName?, transactionType?, environment, windowSize (default 30), windowUnit, anomalySeverityType:'critical'|'major'|'minor'|'warning', anomalyDetectorTypes: ['txLatency','txThroughput','txFailureRate']}`. Executor queries ML anomaly results (`.ml-anomalies-*`, per service/environment/transaction-type jobs `apm-*-high_mean_response_time` etc.) for records with `record_score >= severity threshold` (warning 0, minor 25, major 50, critical 75) in the last window, groups by service/env/type/detector; reason `"{severity} {detectorLabel} anomaly with a score of {score}, was detected in the last {interval} for {serviceName}."`. Observed: rule created via API errors with "Platinum, Enterprise or trial license needed"; not in the Alerts menu. Not implementable in ClickHouse v1: skip, keep the rule-type slot and hide the menu entry. (Executor source not read; severity thresholds Unverified.)

### DC-ALERT-07 Rule store, scheduling and alert lifecycle (shared by DC-ALERT-03..05)
- **Feeds:** APM-SIG-09, APM-SIG-10. **Rule create:** `POST /api/alerting/rule` body `{name, rule_type_id, consumer:'apm', tags:['apm','service.name:{svc}'], schedule:{interval:'1m'}, params, actions:[], alert_delay:{active:1}}`; menu entries `Create threshold rule > Latency | Failed transaction rate`, `Create error count rule`, `Manage rules` -> `/app/observability/alerting/rules/classic`. Default rule names `Latency threshold | {svc}`, `Failed transaction rate threshold | {svc}`, `Error count threshold | {svc}`.
- **Chart preview (flyout):** `GET /internal/apm/rule_types/{transaction_duration|transaction_error_rate|error_count}/chart_preview` (params = rule params + `start,end,interval`), returns `{latencyChartPreview | errorRateChartPreview | errorCountChartPreview: {series:[{name:string, data:{x,y}[]}], totalGroups:number}}` — same filter/aggregation as the executor but `date_histogram` over the preview range per group (top groups, Unverified limits).
- **Lifecycle (alerting framework semantics to replicate):** each run -> set of fired group keys; new key -> alert `active` (start=now); still fired -> stays active, `@timestamp` updated; not fired -> `recovered` (end=now, context `recovered` reuses stored reason/value); `alert_delay.active=N` requires N consecutive runs; flapping: a state change counter over the last 20 runs with threshold 4 marks `flapping=true` and delays recovery notifications; `kibana.alert.duration.us = (end or now) - start`.
- **Action variables available** (all three): `alertDetailsUrl, interval, reason, serviceName, environment, transactionType, transactionName, threshold, triggerValue, viewInAppUrl, grouping` (+ `errorGroupingKey` for error count).
- **ClickHouse:** table `apm_rules(rule_id, name, rule_type_id, params JSON, schedule_interval, alert_delay, tags, enabled, consumer, created_at, updated_at, last_run_at, last_run_status, last_duration_ms)`; scheduler (cron per rule) executes DC-ALERT-03..05 SQL and upserts `apm_alerts` (DC-ALERT-02). `Manage rules` listing columns (Name, Last run, Notify, Interval, Duration, P50, Success ratio, Last response, State) come from rule-run metrics: store `apm_rule_runs(rule_id, ts, status, duration_ms)`.
- **Edge cases:** execution errors (anomaly without ML) -> `last_run_status=error`; no alerts fire for historical windows (only `now - window`).

---

### Shared helpers used (for the merged shared section)
1. Time bucket: DC-SHARED bucket-size rule (`calculateAuto.near(50, range)` for legacy fixed_interval charts, min `metricsInterval`; Lens `auto` ~50 bars; ES|QL `BUCKET(.., 100, start, end)` nice spans) — two different targets (50 vs 100), please unify or keep both.
2. Environment filter (ALL / NOT_DEFINED / value; both `service.environment` and `deployment.environment.name`).
3. KQL (`kuery`) translation to metric/log/trace attribute maps; invalid KQL swallowed in Logs, error in other places.
4. Transaction predicates from SPAN_SOURCE: `is_txn`, `transaction.type`, `event.outcome`, `transaction.duration.us` (Duration/1000), `error.grouping_key`.
5. Alert env label `getEnvironmentLabel` ("Not defined") and `ENVIRONMENT_NOT_DEFINED` sentinel in groupBy terms.
6. Metrics `otel_metrics_any` union view and `otel_metrics_*_1m` rollup naming (not defined by me; needs a decision).
7. Instance identity expression `ResourceAttributes['service.instance.id']` (service.node.name) and host/pod/container expressions.
8. Infra attributes lookup (DC-INFRA-01) reused by Logs (DC-LOGS-01).
9. Duration/percent/bytes formatters (`asDuration`, `asPercent`, `asDecimalOrInteger`, `formatDurationFromTimeUnitChar`) for alert reason text.
