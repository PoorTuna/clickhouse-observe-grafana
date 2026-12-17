# Re-base: Signals & Alerts (DC-MET / DC-INFRA / DC-LOGS / DC-ALERT) on the OTel-collector lab dataset

Contracts: `kibana-apm/probe/contracts/signals-alerts.md`. Dataset: `otel-lab/findings/SCHEMA.md`. Lab queried 2026-12-15 ~22:20-22:30 UTC
(the lab clock; data only ~5 min deep when queried: sample sizes are small, windows are 3 min, not 5-30 min). Read-only.

Conventions in the SQL below
- `{svc:String}`, `{from:DateTime64(3)}`, `{to:DateTime64(3)}`, `{bucket:UInt32}` (seconds), `{win:UInt32}` (seconds).
- Tables: `otel.otel_metrics_gauge|_sum|_histogram`, `otel.otel_traces`. There is NO `otel_metrics_any` view and no 1m rollup in the lab: every query names the right table (the table is fixed per metric, listed in DC-MET-10). A UNION ALL CTE is used where one panel mixes tables (JVM: cpu is gauge, memory/threads are sum).
- `{inst}` = instance identity. `service.instance.id` is present on only 8/18 services in the demo (not on frontend, product-catalog, flagd...), so use
  `coalesce(nullIf(ResourceAttributes['service.instance.id'],''), nullIf(ResourceAttributes['host.name'],''), nullIf(ResourceAttributes['container.id'],''))`.
  In this compose lab `host.name` = first 12 hex of `container.id` (container hostname), not a node name.
- `{env_filter}`: the demo carries NO `deployment.environment(.name)` anywhere. Only ALL and NOT_DEFINED are reachable; the environment selector will list nothing but "not defined". Filter syntax for later (when set): `ResourceAttributes['deployment.environment.name'] = {env}` (resource-level, so valid on SM too).
- Cumulative counters (all runtime `_sum` rows and SM/SG are `AggregationTemporality=2`): per-series delta, series = `cityHash64(Attributes, StartTimeUnix [, instance])`. Per bucket take `max(v)` (monotonic) then `v - lagInFrame(v)` per series; first point of a series in range: `0` baseline if `StartTimeUnix >= {from}` (series born in range, value is the delta since start) else the point is dropped (delta unknown, `lag` default = itself); negative delta (reset) -> `greatest(0, d)`. A restart gives a new `StartTimeUnix` so it is a new series: no reset arithmetic needed.
- Runtime export interval is 60 s for every language (checked: java, nodejs, go, dotnet, python all 60 s gaps). Spanmetrics flush also 60 s, at one shared instant per minute (e.g. hh:mm:58.88x).
- NaN trap: ClickHouse `avgIf` over zero matching rows returns NaN, and NaN poisons the outer `avg` (Kibana ES|QL ignores nulls). Use the `-OrNull` form `avgIfOrNull / maxIfOrNull` (returns NULL, outer avg skips it). Verified: plain `avgIf` gave `nan` for every column of the JVM overview, `avgIfOrNull` gave real values.
- DateTime64 arithmetic trap: `now64() - {win:UInt32}` subtracts nanoseconds, not seconds. Always `now64() - toIntervalSecond({win:UInt32})`.

## Area summary

| DC id | Source | Fidelity | Gap / option |
|---|---|---|---|
| DC-MET-01 dispatch | client + RT | exact; ingestion always otel_native, sdk always otel_other. Dispatch must add `dotnet` (5 runtimes, not 4) | .NET has no Kibana template: build our own (DC-MET-07b) |
| DC-MET-02 mixed_ingestion | none | stub `{hasMultipleAgentTypes:false}` (every row is otel-native) | none |
| DC-MET-03 Java | RT (gauge+sum+histogram) | all panels reproducible; names match the contract; differs: memory is `_sum` not gauge, Serial GC pools (Eden/Survivor/Tenured), `jvm.memory.limit` missing for Metaspace, no `jvm.system.cpu.utilization` | none required |
| DC-MET-04 Java APM-OTel variant | RT | drop (classic ingestion path does not exist) | - |
| DC-MET-05 Go | RT (`_sum`) | 4 panels reproducible; ALL 6 fields exist (gen.py had only 2); p95 of cumulative counters is meaningless (use rate) | none |
| DC-MET-06 Node.js | RT (gauge + sum + hist) | Event Loop Utilization/Delay exact (p50/p90/p99 + min/max/mean/stddev); classic Process Memory/CPU panels have NO data (no `process.*` from Node) | use `v8js.memory.heap.*` instead |
| DC-MET-07 Python | RT | `process.runtime.cpython.memory{type=rss}` + `cpython.gc.*` exist (legacy and new names both) | one Python service only (load-generator) |
| DC-MET-07b .NET (new) | RT (`_sum`) | new `dotnet.*` semconv names, NOT the legacy `process.runtime.dotnet.*` of the Kibana template | rewrite metric names |
| DC-MET-08 legacy charts | RT | not needed; GC/CPU/heap charts covered by DC-MET-03 | - |
| DC-MET-09 Node name | RT | exact, needs instance fallback (service.instance.id missing on 10/18 services) | optional: `service.instance.id` resource attr in the demo |
| DC-MET-10 name map | - | table below (real names) | - |
| DC-INFRA-01 infra attrs | RT/SM resource attrs | containers + hosts work (host = container hostname); pods EMPTY | k8sattributes processor (k8s variant has it) for pods |
| DC-INFRA-02 infra tables | RT | only python load-generator emits `system.*` and has no host.name: Hosts table empty; no hostmetrics receiver; Containers/Pods tabs: no data | add `hostmetrics` and/or `docker_stats` receiver |
| DC-LOGS-01 / 02 | UNAVAILABLE | no `otel_logs` table, no logs pipeline | add `logs` pipeline + clickhouse exporter |
| DC-ALERT-01 / 02 | app-owned `apm_alerts` | independent of the lab (our engine) | - |
| DC-ALERT-03 latency | SM (cheap) / RAW | avg 0.3% off RAW, count 0.6% off, p95 +0.4%..+15% (coarse buckets), +52% in the 5-10 s bucket | finer SM bucket bounds |
| DC-ALERT-04 failed rate | SM / RAW | span counts within 0.4 % (SQL final form not re-run) | status.code dimension |
| DC-ALERT-05 error count | RAW only (exception events) | not executed | - |
| DC-ALERT-06 anomaly | - | skipped | - |
| DC-ALERT-07 lifecycle | app | engine design only | - |

## Runtime inventory in the lab (what really arrives; 18 services; 60 s export)

| Language (telemetry.sdk.language) | Services | Tables and names | Does NOT emit |
|---|---|---|---|
| java | ad, fraud-detection, kafka, recommendation | gauge `jvm.cpu.recent_utilization` (1); sum (cumulative, non-monotonic = current value) `jvm.memory.{used,committed,limit,used_after_last_gc}` (By), `jvm.thread.count` ({thread}), `jvm.class.count`, `jvm.cpu.count`; sum monotonic `jvm.class.loaded/unloaded`, `jvm.cpu.time` (s); histogram `jvm.gc.duration` (s, cumulative, bounds [0.01,0.1,1,10]) | `jvm.system.cpu.utilization`, `jvm.buffer.*` |
| nodejs | frontend, payment | gauge `nodejs.eventloop.delay.{min,max,mean,stddev,p50,p90,p99}` (s), `nodejs.eventloop.utilization` (1), `v8js.memory.heap.used`, `v8js.memory.heap.space.{physical_size,available_size}` (By, attr `v8js.heap.space.name`), `v8js.resource.active`; sum `nodejs.eventloop.time` (s, attr `nodejs.eventloop.state` active/idle, monotonic), `v8js.memory.heap.space.size`; histogram `v8js.gc.duration` (s, attr `v8js.gc.type` minor/major/incremental) | any `process.*` (no process.cpu / process.memory from Node) |
| go | checkout, product-catalog, flagd | sum only: non-monotonic `go.goroutine.count`, `go.processor.limit` ({thread}), `go.memory.used` (By, attr `go.memory.type` stack/other), `go.memory.limit`, `go.memory.gc.goal`, `go.config.gogc` (%); monotonic `go.memory.allocated` (By), `go.memory.allocations` | |
| dotnet | accounting, cart | sum only, scope `System.Runtime`: `dotnet.gc.collections` (attr `gc.heap.generation` gen0/gen1/gen2), `dotnet.gc.heap.total_allocated`, `dotnet.gc.last_collection.heap.size` and `.fragmentation.size` (gen0/gen1/gen2/loh/poh), `dotnet.gc.last_collection.memory.committed_size`, `dotnet.gc.pause.time` (s), `dotnet.thread_pool.{thread.count,queue.length,work_item.count}`, `dotnet.exceptions` (attr `error.type`), `dotnet.jit.*`, `dotnet.process.cpu.{count,time}`, `dotnet.process.memory.working_set`, `dotnet.assembly.count`, `dotnet.timer.count`, `dotnet.monitor.lock_contentions`; also `process.memory.usage`, `process.memory.virtual`, `process.cpu.time`, `process.thread.count`, `process.unix.file_descriptor.count`; gauge `process.uptime` (s) | legacy `process.runtime.dotnet.*` |
| python | load-generator only | gauge `process.cpu.utilization`, `process.runtime.cpython.cpu.utilization`, `system.cpu.utilization`, `system.memory.{usage,utilization}`, `system.swap.*`, `system.thread_count`; sum `process.memory.usage`, `process.runtime.cpython.{memory (type rss/vms), cpu_time (type user/system), gc_count (count 0/1/2), context_switches, thread_count}`, new-style `cpython.gc.{collections,collected_objects,uncollectable_objects}` (attrs `cpython.gc.generation` AND `generation`), `system.{cpu.time,disk.*,network.*}` | |
| cpp, rust, php, ruby, webjs, (none) | currency, frontend-proxy, shipping, quote, email, frontend-web, image-provider, telemetry-docs | 1-7 metric names each (SDK `http.*`/`rpc.*`, or only span metrics) | any runtime metrics |

kafka additionally emits `kafka.*` gauges (`kafka.lag.max`, `kafka.request.time.{50p,99p}`, `kafka.logs.flush.time.*`): not a Kibana panel.
Every runtime point is cumulative temporality (`AggregationTemporality=2`) in `_sum`; Java `jvm.memory.*`/`jvm.thread.count` are non-monotonic, i.e. already a current value (no delta; just `avg`/`last`). Only `jvm.gc.duration`, `v8js.gc.duration`, SM and SG are histograms.
The minimum usable runtime bucket is 60 s (one point per series per minute). Kibana's ES|QL `BUCKET(@timestamp,100,...)` is 1 min for a 1 h range: identical; for ranges under 1 h it is finer than the data and Kibana shows gaps too.

## DC-MET-01 Metrics tab dispatch
- **Source:** client logic + `telemetry.sdk.language`. RT.
- **ClickHouse:**
  ```sql
  SELECT any(ResourceAttributes['telemetry.sdk.language']) lang, any(ResourceAttributes['telemetry.sdk.name']) sdk
  FROM otel.otel_metrics_sum WHERE ServiceName={svc:String} AND TimeUnix BETWEEN {from:DateTime64(3)} AND {to:DateTime64(3)}
  ```
- **Lab dispatch table:**

  | lang | services | dashboard |
  |---|---|---|
  | java | ad, fraud-detection, kafka, recommendation | DC-MET-03 |
  | go | checkout, product-catalog, flagd | DC-MET-05 |
  | nodejs | frontend, payment | DC-MET-06 |
  | python | load-generator | DC-MET-07 |
  | dotnet | accounting, cart | DC-MET-07b (own template; Kibana shows "not available") |
  | cpp, rust, php, ruby, webjs, none | currency, frontend-proxy, shipping, quote, email, frontend-web, image-provider, telemetry-docs | callout "not available" (php: Kibana has a PHP template but `quote` emits 1 metric name: the panels would be empty) |

- **Fidelity vs Kibana:** dispatch logic identical (`sdk` is always `otel_other`, ingestion always `otel_native`). Only change: add `dotnet` as a supported language.
- **Gap:** `telemetry.sdk.language` is missing on image-provider, telemetry-docs -> "no data" callout.

## DC-MET-02 mixed_ingestion
- **Source:** none. Every row is OTel-native: stub `{hasMultipleAgentTypes:false}`. No query.
- **Fidelity:** exact. **Gap:** none.

## DC-MET-03 Java dashboard (otel_native-otel_other-java)
- **Source:** RT, three tables: `jvm.cpu.recent_utilization` = gauge; `jvm.memory.*`, `jvm.thread.count`, `jvm.class.count` = sum; `jvm.gc.duration` = histogram. So the contract's "otel_metrics_any union" is needed (UNION ALL of gauge + sum, as below).
- **Metric/unit map:** `jvm.cpu.recent_utilization` (1, 0..1), `jvm.memory.used|committed|limit|used_after_last_gc` (By; attrs `jvm.memory.type` heap/non_heap + `jvm.memory.pool.name`), `jvm.thread.count` ({thread}; attrs `jvm.thread.state` runnable/waiting/timed_waiting + `jvm.thread.daemon` true/false), `jvm.class.count` ({class}). All names exactly as the contract's DC-MET-03 field list.
- **Pools** (Serial GC): heap `Eden Space`, `Survivor Space`, `Tenured Gen` (used/committed/limit/used_after_last_gc all present). non_heap: ad `Metaspace`, `Compressed Class Space`, `CodeCache`; kafka/fraud-detection/recommendation `Metaspace`, `Compressed Class Space`, `CodeHeap 'non-nmethods'`, `CodeHeap 'profiled nmethods'`, `CodeHeap 'non-profiled nmethods'`. `jvm.memory.limit` exists for every pool except `Metaspace` (relative % is NULL there; same as Kibana). Pool names contain single quotes: bind as parameters, never interpolate.
- **GC** (`jvm.gc.duration`, histogram, s): attrs `jvm.gc.name` Copy (minor) / MarkSweepCompact (major), `jvm.gc.action` `end of minor GC` / `end of major GC`. The 9.6 JVM dashboard has no GC panel; the legacy gc rate chart (DC-MET-08) is reproducible (below).
- **ClickHouse, JVM overview** (ran on kafka and ad):
  ```sql
  WITH m AS (
    SELECT MetricName, Attributes, ResourceAttributes, TimeUnix, Value FROM otel.otel_metrics_gauge
     WHERE ServiceName={svc:String} AND TimeUnix BETWEEN {from:DateTime64(3)} AND {to:DateTime64(3)} AND MetricName='jvm.cpu.recent_utilization'
    UNION ALL
    SELECT MetricName, Attributes, ResourceAttributes, TimeUnix, Value FROM otel.otel_metrics_sum
     WHERE ServiceName={svc:String} AND TimeUnix BETWEEN {from:DateTime64(3)} AND {to:DateTime64(3)} AND MetricName IN ('jvm.memory.used','jvm.memory.limit','jvm.thread.count')),
  s1 AS (
    SELECT coalesce(nullIf(ResourceAttributes['service.instance.id'],''), nullIf(ResourceAttributes['host.name'],''), nullIf(ResourceAttributes['container.id'],'')) inst,
           ResourceAttributes['host.name'] host, Attributes['jvm.memory.pool.name'] pool, Attributes['jvm.thread.daemon'] daemon, Attributes['jvm.thread.state'] st,
           toStartOfMinute(TimeUnix) b,
           avgIfOrNull(Value, MetricName='jvm.cpu.recent_utilization') cpu,
           avgIfOrNull(Value, MetricName='jvm.memory.used'  AND Attributes['jvm.memory.type']='heap')     hu,
           avgIfOrNull(Value, MetricName='jvm.memory.used'  AND Attributes['jvm.memory.type']='non_heap') ou,
           avgIfOrNull(Value, MetricName='jvm.memory.limit' AND Attributes['jvm.memory.type']='heap')     hl,
           maxIfOrNull(Value, MetricName='jvm.thread.count') thr
    FROM m GROUP BY inst, host, pool, daemon, st, b),
  s2 AS (SELECT inst, host, pool, b, avg(cpu) cpu, avg(hu) hu, avg(ou) ou, avg(hl) hl, sum(thr) thr FROM s1 GROUP BY inst, host, pool, b),
  s3 AS (SELECT inst, host, b, avg(cpu) cpu, sum(hu) hu, sum(ou) ou, sum(hl) hl, sum(thr) thr FROM s2 GROUP BY inst, host, b)
  SELECT inst, host, avg(cpu) cpu, avg(hu/nullIf(hl,0)) heap_usage_perc, avg(hu) heap_used, avg(ou) off_heap_used, max(thr) max_threads, max(b) last_seen
  FROM s3 GROUP BY inst, host ORDER BY last_seen DESC LIMIT 100
  ```
  Result kafka (1 row): `inst d5201b02-dcaa-4057-b9c9-77529f21fa86, host 30c5d8aa5dec, cpu 0.00131, heap_usage_perc 0.626, heap_used 253,897,144, off_heap_used 94,927,564, max_threads 106`. ad (1 row): `cpu 0.00038, heap% 0.318, heap 41,230,368, non-heap 75,764,440, threads 46`.
  Fixes vs the contract SQL: `avgIf` -> `avgIfOrNull` (plain `avgIf` returned `nan` in every column); s3 `max(thr)` -> `sum(thr)` (thread counts are split per state/daemon series; one instance's total is the sum of its series; 106 = 23 runnable + 63 timed_waiting + 20 waiting for kafka).
- **Time-series panels (ran, bucket 60 s, kafka):**
  - CPU line: per (bucket, inst) `avg(Value)`, `max(Value)`, then `avg` over instances: `22:21 0.00263/0.00263, 22:22 0.00222/0.00222` (3 rows; avg=max while 1 point/bucket, they diverge only for `{bucket}` > 60 s).
  - Relative memory by pool (heap): `avgIfOrNull(used)/nullIf(avgIfOrNull(limit),0)` by (bucket, pool): `22:21 Eden 0.651, Survivor 0.907, Tenured 0.663` (9 rows = 3 pools x 3 buckets). Absolute memory: `avg(used)` stacked by pool. Non-heap relative is NULL for Metaspace.
  - Threads (stacked by state): per (bucket, state, daemon, inst) `avg` first, then `sum` over daemon: `22:21 runnable 23, timed_waiting 63, waiting 20`. For `{bucket}` > 60 never `sum` raw points.
  - Loaded classes: `avg(Value)` of `jvm.class.count`: `22:20 13115, 22:21 13604, 22:22 13624`. It works in the lab (empty in the gen.py fixture).
  - Heap region table (per pool, ran, kafka): `Eden limit 111,869,952, used_avg 70,930,024, used% 0.902, after_gc_max 0, committed 111,869,952`; `Survivor limit 13,959,168, used 12,661,336 (0.907), after_gc 12,661,336`; `Tenured limit 279,642,112, used 185,271,384 (0.663), after_gc 51,053,640 (0.183)`. After-GC columns are populated (empty with gen.py).
  - GC per minute (legacy `gc_rate_line_chart`/`gc_time_line_chart`; delta from the cumulative histogram `Count`/`Sum`):
    ```sql
    SELECT t, gc, sum(dc) gc_count, sum(ds) gc_seconds, round(sum(dc)*60/{bucket:UInt32},1) per_minute FROM (
      SELECT t, gc, series,
        greatest(0, c - if(isNull(pc), if(st >= {from:DateTime64(3)}, 0, c), pc)) dc,
        greatest(0, s - if(isNull(ps), if(st >= {from:DateTime64(3)}, 0, s), ps)) ds
      FROM (SELECT toStartOfInterval(TimeUnix, INTERVAL {bucket:UInt32} SECOND) t, Attributes['jvm.gc.name'] gc,
                   cityHash64(Attributes, StartTimeUnix, ResourceAttributes['service.instance.id'], ResourceAttributes['host.name']) series, StartTimeUnix st,
                   max(Count) c, max(Sum) s,
                   lagInFrame(toNullable(c),1) OVER (PARTITION BY series ORDER BY t) pc,
                   lagInFrame(toNullable(s),1) OVER (PARTITION BY series ORDER BY t) ps
            FROM otel.otel_metrics_histogram WHERE ServiceName={svc:String} AND MetricName='jvm.gc.duration' AND TimeUnix BETWEEN {from:DateTime64(3)} AND {to:DateTime64(3)}
            GROUP BY t, gc, series, st))
    GROUP BY t, gc ORDER BY t, gc
    ```
    ad, 4 rows: `22:21 Copy 28 collections 0.096 s; MarkSweepCompact 1, 0.048 s; 22:22 Copy 0; MarkSweepCompact 0`. (The first bucket of a series born inside the range equals its cumulative value: baseline 0 is correct since `StartTimeUnix >= {from}`.)
- **Fidelity vs Kibana:** field names identical to the contract; differences: GC pools are Serial (Eden/Survivor/Tenured), not `G1 Old Gen`; `jvm.memory.*` in `_sum`; `jvm.cpu.recent_utilization` ~0.0004-0.003 in the idle lab (shown as 0.13 %); `jvm.system.cpu.utilization` absent (DC-MET-04 system CPU series would be NULL: dropped template). Bucket: 1 point per 60 s, so ranges up to 100 min = every point; longer ranges average points.
- **Gap / collector option:** none. GC histogram bounds [0.01,0.1,1,10] are SDK defaults (only matter for a GC-latency percentile, absent from Kibana panels).


## DC-MET-04 Java APM-OTel variant (classic_apm-otel_other-java)
- **Source:** n/a. The `classic_apm-*` dispatch keys cannot occur (ingestion is always otel_native). Drop the template. Everything it shows is a subset of DC-MET-03 (JVM top 10 table = overview with `LIMIT 10 ORDER BY heap_used DESC`; heap/non-heap memory = per-type sums). Its `jvm.memory.committed` filter works for non-heap in the lab (committed exists for all non-heap pools), so the "non-heap panel empty" edge case of the ES fixture disappears.
- **Gap:** `jvm.system.cpu.utilization` absent (system CPU series would be NULL).

## DC-MET-05 Go dashboard (otel_native-otel_other-go)
- **Source:** RT, `otel_metrics_sum` only (every `go.*` metric is a sum; cumulative; `go.memory.allocated`/`allocations` monotonic; the rest non-monotonic = current value).
- **Metric map (Kibana panel -> lab):** Memory: `go.memory.used` (By, attr `go.memory.type` stack/other: two series per instance), `go.memory.allocated` (By, monotonic cumulative bytes allocated), `go.memory.allocations` ({allocation}, monotonic count); Processors: `go.processor.limit` ({thread}, value 20 on checkout); Goroutines: `go.goroutine.count` ({goroutine}); GC goal: `go.memory.gc.goal` (By). Extras not in the template: `go.memory.limit`, `go.config.gogc`. All 6 template fields exist (gen.py had 2).
- **ClickHouse (ran, checkout, bucket 60):**
  ```sql
  SELECT toStartOfInterval(TimeUnix, INTERVAL {bucket:UInt32} SECOND) t, MetricName, quantileTDigest(0.95)(Value) p95
  FROM otel.otel_metrics_sum
  WHERE ServiceName={svc:String} AND MetricName IN ('go.memory.used','go.memory.allocated','go.memory.allocations','go.processor.limit','go.goroutine.count','go.memory.gc.goal')
    AND TimeUnix BETWEEN {from:DateTime64(3)} AND {to:DateTime64(3)} GROUP BY t, MetricName ORDER BY MetricName, t
  ```
  Result: 18 rows (6 metrics x 3 buckets); e.g. `22:21 go.goroutine.count 92; 22:22 92; 22:23 94`, `go.memory.allocated 18,636,000 -> 23,426,888 -> 40,238,504`, `go.memory.allocations 77,035 -> 88,364 -> 179,164`, `go.memory.gc.goal 5,206,600 -> 5,350,192`.
  `go.memory.used` p95 across `stack` and `other` series mixes the two types (p95 of {3.1 MB, 17 MB} = about 17 MB): this is what the Kibana template shows too (the contract's open question): to split, `GROUP BY Attributes['go.memory.type']`.
- **Fidelity vs Kibana:** with one instance per service p95 = the value itself (1 point/bucket). For multiple instances, the p95 is over instances. Kibana's TDigest and `quantileTDigest` agree for these sizes. The template's "Memory" chart of `go.memory.allocated`/`allocations` is a cumulative counter: it rises monotonically (18.6 MB -> 40.2 MB in 2 min) and resets on restart. As specified it is faithful but unhelpful; recommended panel = per-second rate:
  ```sql
  SELECT t, round(sum(d)/{bucket:UInt32},1) bytes_per_s FROM (
    SELECT t, greatest(0, c - if(isNull(pc), if(st >= {from:DateTime64(3)}, 0, c), pc)) d FROM (
      SELECT toStartOfInterval(TimeUnix, INTERVAL {bucket:UInt32} SECOND) t, cityHash64(Attributes, StartTimeUnix, ResourceAttributes['service.instance.id'], ResourceAttributes['host.name']) series,
             StartTimeUnix st, max(Value) c, lagInFrame(toNullable(c),1) OVER (PARTITION BY series ORDER BY t) pc
      FROM otel.otel_metrics_sum WHERE ServiceName={svc:String} AND MetricName='go.memory.allocated' AND TimeUnix BETWEEN {from:DateTime64(3)} AND {to:DateTime64(3)} GROUP BY t, series, st))
  GROUP BY t ORDER BY t
  ```
  checkout, 3 rows: `22:21 310,600 B/s (first bucket: series started in range), 22:22 79,848, 22:23 280,194`.
- **Gap:** none. product-catalog and flagd have no `service.instance.id`; `host.name`/`container.id` is used as the instance.

## DC-MET-06 Node.js dashboards (otel_native-otel_other-nodejs)
- **Source:** RT, gauge table (event loop) + sum + histogram. Services: frontend, payment (1 instance each).
- **Metric map (template field -> lab):** `nodejs.eventloop.delay.p90` / `.p50` (s, gauge) -> same; additional `.p99`, `.min`, `.max`, `.mean`, `.stddev` available; `nodejs.eventloop.utilization` (1, gauge, 0..1) -> same, exists (gen.py had none); classic template's `process.memory.usage` and `process.cpu.utilization`: **NOT emitted by Node** (no `process.*` for nodejs services): those two classic panels have no data, but the OTel-native template only draws the two event-loop panels, so nothing is lost. Memory is covered by `v8js.memory.heap.used` (gauge, By, split `v8js.heap.space.name`: new_space, old_space, code_space, large_object_space, ... 14 spaces) and `v8js.memory.heap.space.size` (sum); GC by `v8js.gc.duration` histogram (s; `v8js.gc.type` minor/major/incremental).
- **ClickHouse (ran, frontend, bucket 60):**
  ```sql
  SELECT toStartOfInterval(TimeUnix, INTERVAL {bucket:UInt32} SECOND) t,
         coalesce(nullIf(ResourceAttributes['service.instance.id'],''), ResourceAttributes['host.name']) inst,
         argMaxIf(Value,TimeUnix,MetricName='nodejs.eventloop.delay.p90') p90,
         argMaxIf(Value,TimeUnix,MetricName='nodejs.eventloop.delay.p50') p50,
         argMaxIf(Value,TimeUnix,MetricName='nodejs.eventloop.utilization') elu
  FROM otel.otel_metrics_gauge
  WHERE ServiceName={svc:String} AND MetricName IN ('nodejs.eventloop.delay.p90','nodejs.eventloop.delay.p50','nodejs.eventloop.utilization')
    AND TimeUnix BETWEEN {from:DateTime64(3)} AND {to:DateTime64(3)} GROUP BY t, inst ORDER BY t
  ```
  Result: 3 rows, one instance (`9dfa61c9200b` = container hostname fallback: frontend has no `service.instance.id`): `22:21 p90 0.010199 s, p50 0.010101 s, elu 0.0299`; `22:22 ... elu 0.0272`; `22:23 ... elu 0.0334`. Top-5 instances by doc count: add `ORDER BY count() DESC LIMIT 5` per series (there is 1 instance per service in the lab; the contract's "unverified order key" stays unverified).
- **Fidelity vs Kibana:** `last_value` per bucket = `argMax`. Event loop delay resolution is ~10 ms (p50 0.0101 s: Node's `monitorEventLoopDelay` histogram floor), so p50/p90 look flat; the Kibana panel does the same.
- **Gap:** none for the native template. For a "Process Memory/CPU" panel there is no source: the SDK does not emit `process.*` for Node.

## DC-MET-07 Python / PHP dashboards
- **Python source:** RT (`load-generator`). Template fields exist: `process.runtime.cpython.memory` (By, `_sum` non-monotonic, attr `type` rss/vms; rss 102,031,360 B) -> `WHERE Attributes['type']='rss'` (panel "Memory usage"); GC stats: `cpython.gc.collections` ({collection}), `cpython.gc.collected_objects` ({object}), `cpython.gc.uncollectable_objects` ({object}), all monotonic cumulative sums, split by generation attr (`cpython.gc.generation` and a duplicate `generation`, values 0/1/2). Legacy `process.runtime.cpython.gc_count` (unit `By` [sic], attr `count` 0/1/2) is emitted as well. The Kibana template uses `max()` of a cumulative counter (a rising line); better = per-bucket delta (same SQL pattern as DC-MET-05 rate). Also available: `process.runtime.cpython.cpu_time` (s, type user/system), `process.runtime.cpython.context_switches`, `system.*`.
- **ClickHouse:**
  ```sql
  SELECT toStartOfInterval(TimeUnix, INTERVAL {bucket:UInt32} SECOND) t, avg(Value) rss
  FROM otel.otel_metrics_sum WHERE ServiceName={svc:String} AND MetricName='process.runtime.cpython.memory' AND Attributes['type']='rss'
    AND TimeUnix BETWEEN {from:DateTime64(3)} AND {to:DateTime64(3)} GROUP BY t ORDER BY t
  ```
  (GC panel: `max(Value)` per (t, `Attributes['cpython.gc.generation']`) of the three `cpython.gc.*` names.) Not re-run separately: same pattern as the Go query (checked attribute and name inventory only; the Go query validates the sum-table path).
- **PHP:** the lab's PHP service (`quote`) emits 1 metric name and no `php.*`/`process.cpu.time`: the PHP template would render empty. Not supported in the lab; keep the contract text for real PHP agents.
- **Fidelity:** python exact (one Python service). **Gap:** none.

## DC-MET-07b .NET dashboard (new; Kibana has no otel_native template)
- **Source:** RT, `_sum` only, scope `System.Runtime` (runtime metrics of .NET 9 / `OpenTelemetry.Instrumentation.Runtime` semantic-convention names). The Kibana classic template used legacy names (`process.runtime.dotnet.gc.collections.count`, `process.runtime.dotnet.gc.heap.size`, `process.runtime.dotnet.thread_pool.threads.count`): they do **not exist** in the lab. Name map to use:

  | Kibana (legacy) | Lab metric | unit | kind | attrs |
  |---|---|---|---|---|
  | `process.memory.usage` | `process.memory.usage` (also `dotnet.process.memory.working_set`) | By | non-monotonic sum | - |
  | `process.runtime.dotnet.gc.collections.count` (labels.generation) | `dotnet.gc.collections` | {collection} | monotonic cumulative | `gc.heap.generation` gen0/gen1/gen2 |
  | `process.runtime.dotnet.gc.heap.size` (gen0..poh) | `dotnet.gc.last_collection.heap.size` | By | non-monotonic (size after last GC) | `gc.heap.generation` gen0/gen1/gen2/loh/poh |
  | `...thread_pool.threads.count` | `dotnet.thread_pool.thread.count` | {thread} | non-monotonic | - |
  | (none) | `dotnet.gc.pause.time` (s, monotonic), `dotnet.gc.heap.total_allocated` (By, monotonic), `dotnet.exceptions` ({exception}, monotonic, `error.type`), `dotnet.thread_pool.queue.length`, `dotnet.process.cpu.time` (s, monotonic), `dotnet.jit.compilation.time` | | | |
  Note `dotnet.gc.last_collection.heap.size` is the size at the last GC, not the live heap (semconv): label the panel accordingly.
- **ClickHouse (ran, cart, one row per instance):**
  ```sql
  WITH ser AS (
    SELECT coalesce(nullIf(ResourceAttributes['service.instance.id'],''), nullIf(ResourceAttributes['host.name'],'')) inst, MetricName, Attributes['gc.heap.generation'] gen,
           cityHash64(Attributes, StartTimeUnix) sid, StartTimeUnix st,
           argMax(Value, TimeUnix) last_v, argMin(Value, TimeUnix) first_v, avg(Value) avg_v, max(TimeUnix) last_ts
    FROM otel.otel_metrics_sum
    WHERE ServiceName={svc:String} AND TimeUnix BETWEEN {from:DateTime64(3)} AND {to:DateTime64(3)}
      AND MetricName IN ('process.memory.usage','dotnet.gc.collections','dotnet.thread_pool.thread.count','dotnet.gc.last_collection.heap.size')
    GROUP BY inst, MetricName, gen, sid, st)
  SELECT inst,
    argMaxIf(last_v, last_ts, MetricName='process.memory.usage') working_mem,
    sumIf(last_v - if(st >= {from:DateTime64(3)}, 0, first_v), MetricName='dotnet.gc.collections' AND gen='gen0') gc0,
    sumIf(last_v - if(st >= {from:DateTime64(3)}, 0, first_v), MetricName='dotnet.gc.collections' AND gen='gen1') gc1,
    sumIf(last_v - if(st >= {from:DateTime64(3)}, 0, first_v), MetricName='dotnet.gc.collections' AND gen='gen2') gc2,
    argMaxIf(last_v, last_ts, MetricName='dotnet.thread_pool.thread.count') pool_threads,
    avgIf(avg_v, MetricName='dotnet.gc.last_collection.heap.size' AND gen='gen0') heap_gen0,
    avgIf(avg_v, MetricName='dotnet.gc.last_collection.heap.size' AND gen='loh') heap_loh
  FROM ser GROUP BY inst
  ```
  Result 1 row: `inst a225d9fe-3f94-471a-9f52-b62e28984c41, working_mem 108,728,320, gc0 3, gc1 1, gc2 3, pool_threads 5, heap_gen0 21,931, heap_loh 10,120,064`.
  `gc*` is `last - first` inside the range for series that began before `{from}`: it misses the increment between the last point before `{from}` and the first point in range (up to one 60 s interval); for series born in the range the baseline is 0.
- **Fidelity vs Kibana:** the Kibana "table by host.name (size 25)" becomes a table by instance (host.name is the container id in the lab). Panels: new names, same shapes.
- **Gap / option:** none; only 2 .NET services (accounting, cart).

## DC-MET-08 legacy `metrics/charts`
- **Source:** not needed. For a classic CPU / memory / heap / thread / GC chart set use DC-MET-03. `system.cpu.utilization` / `system.memory.utilization` exist only for the Python service (see INFRA), so the legacy "System CPU/memory" charts have no data for 17/18 services. GC rate/time: query above in DC-MET-03.

## DC-MET-09 Node name control + `metrics/nodes`
- **Source:** RT, union of gauge + sum (doc counts over both; optionally histogram).
- **ClickHouse (ran, product-catalog):**
  ```sql
  SELECT inst value, count() doc_count FROM (
    SELECT coalesce(nullIf(ResourceAttributes['service.instance.id'],''), nullIf(ResourceAttributes['host.name'],''), nullIf(ResourceAttributes['container.id'],'')) inst
      FROM otel.otel_metrics_sum WHERE ServiceName={svc:String} AND TimeUnix BETWEEN {from:DateTime64(3)} AND {to:DateTime64(3)}
    UNION ALL
    SELECT coalesce(nullIf(ResourceAttributes['service.instance.id'],''), nullIf(ResourceAttributes['host.name'],''), nullIf(ResourceAttributes['container.id'],'')) inst
      FROM otel.otel_metrics_gauge WHERE ServiceName={svc:String} AND TimeUnix BETWEEN {from:DateTime64(3)} AND {to:DateTime64(3)})
  GROUP BY value ORDER BY doc_count DESC LIMIT 50
  ```
  Result 1 row: `bf582873270c 126` (product-catalog has no `service.instance.id`; the fallback is the container hostname).
- **Panel filter:** `coalesce(...) IN ({selected})`, applied inside every panel's WHERE (the expression, not a column; it is not index-friendly: for production add a materialised `InstanceId` column or compare against `ResourceAttributes['service.instance.id']` when the service has one).
- **Fidelity:** exact except that "Appears in N documents" counts rows, not documents; row counts grow with metric cardinality (one row per attribute set per point), same in Kibana. **Gap / option:** set `service.instance.id` (OTEL_RESOURCE_ATTRIBUTES) on every service; today 8 of 18 have it.

## DC-MET-10 Metric name map (Kibana field -> lab `MetricName`)

| Concept | Lab metric | Table | Unit / kind | Present? |
|---|---|---|---|---|
| system.cpu.utilization | `system.cpu.utilization` | gauge | 1 | python only (load-generator, attr `cpu.state`...) |
| system.memory.utilization | `system.memory.utilization` | gauge | 1 | python only |
| process.cpu.utilization | `process.cpu.utilization` | gauge | 1 | python only |
| process.memory.usage | `process.memory.usage` | sum | By | python, dotnet |
| jvm.memory.used/committed/limit/used_after_last_gc | same | sum non-monotonic | By | java: all four |
| jvm.thread.count / jvm.class.count | same | sum non-monotonic | {thread} / {class} | java |
| jvm.cpu.recent_utilization | same | gauge | 1 | java |
| jvm.system.cpu.utilization | - | - | - | NO |
| jvm.gc.duration | same | histogram cumulative | s, bounds [0.01,0.1,1,10] | java |
| go.* (6 template fields) | same | sum | By / {goroutine} / {thread} / {allocation} | go: all |
| nodejs.eventloop.delay.p50/p90/p99, .utilization | same | gauge | s / 1 | nodejs |
| python `process.runtime.cpython.memory`, `cpython.gc.*` | same | sum | By / {collection} | python |
| .NET legacy `process.runtime.dotnet.*` | `dotnet.*` (new semconv, see DC-MET-07b) | sum | | dotnet |


## DC-INFRA-01 `infrastructure_attributes`
- **Source:** RT: resource attributes of metric rows (also valid on SM rows, which carry the full resource). Union of gauge + sum + histogram (3 queries; or sum + gauge only: every service emits at least one of them).
- **ClickHouse (ran, kafka):**
  ```sql
  WITH m AS (
    SELECT ResourceAttributes ra FROM otel.otel_metrics_gauge     WHERE ServiceName={svc:String} AND TimeUnix BETWEEN {from:DateTime64(3)} AND {to:DateTime64(3)}
    UNION ALL SELECT ResourceAttributes FROM otel.otel_metrics_sum       WHERE ServiceName={svc:String} AND TimeUnix BETWEEN {from:DateTime64(3)} AND {to:DateTime64(3)}
    UNION ALL SELECT ResourceAttributes FROM otel.otel_metrics_histogram WHERE ServiceName={svc:String} AND TimeUnix BETWEEN {from:DateTime64(3)} AND {to:DateTime64(3)})
  SELECT arrayFilter(x->x!='', groupUniqArray(500)(ra['container.id'])) containerIds,
         arrayFilter(x->x!='', groupUniqArray(500)(ra['host.name']))    hostNames,
         arrayFilter(x->x!='', groupUniqArray(500)(ra['k8s.pod.name'])) podNames
  FROM m
  ```
  Result (1 row, 296 source rows): `containerIds ['30c5d8aa5decb34149b8562ea96f1db87016bf80c5a103c7c7591934ff0b8fb0'], hostNames ['30c5d8aa5dec'], podNames []`.
- **Lab facts** (21 distinct service names seen in metrics, 20 min window): `container.id` on 11, `host.name` on 13, `service.instance.id` on 9, `k8s.pod.name` on 0. Missing `container.id`/`host.name`: currency, email, frontend-proxy, frontend-web, image-provider, load-generator, telemetry-docs; flagd, shipping and (spans) have host.name but no container.id. `k8s.pod.name` on none (compose variant has no k8sattributes; the prod k8s collector variant adds `k8s.*`; whether the processor also covers the metrics pipeline is not verified, the compose file lists the same pipelines "minus k8sattributes"). `host.name` is the container's hostname (= `container.id[0:12]`), so "hosts" == containers here, not machines.
- **Fidelity vs Kibana:** containerIds, hostNames exact. The Kibana second step (hostNames replaced by hosts of the infra metrics for those containers) is not applicable: there are no infra metrics (INFRA-02); keep the service's own host names. `podNames` empty: tab "Pods" hidden, same as Kibana did with the fixture. 
- **Gap / option:** `k8sattributes` processor on traces + metrics (+ later logs) pipelines in K8s -> `k8s.pod.name`, `k8s.namespace.name`, `k8s.node.name`, `k8s.deployment.name` on all spans/metrics/SM resource.

## DC-INFRA-02 Infrastructure tables (Containers / Pods / Hosts)
- **Source:** RT, but the contract's required infra metrics (`system.cpu.*`, `system.memory.*`, `container.*`) come from the OTel Collector `hostmetrics` / `docker_stats` receivers, which this collector does not have (receivers: only `otlp`). Scope names: the only `system.*` rows in the lab have scope `opentelemetry.instrumentation.system_metrics` (Python SDK, service load-generator, 364 rows / 5 min: `system.cpu.utilization`, `system.memory.{usage,utilization}`, `system.swap.*`, `system.disk.*`, `system.network.*`, `system.cpu.time`, `system.thread_count`) and no `container.*` anywhere.
- **Result for the lab:** the only `system.*` emitter, load-generator, has NO `host.name` and NO `container.id` resource attribute (verified), so its system metrics cannot be joined to a host row by `host.name`. Hosts table: one row per `hostNames` entry with CPU/memory NULL and `hasSystemMetrics=false` (Kibana fixture behaviour: tab effectively empty); for load-generator `hostNames` is empty so the table is empty. Containers table: rows exist (container ids from INFRA-01), all metric columns NULL (no `container.*` metrics). Pods: hidden.
- **ClickHouse (hosts table):**
  ```sql
  SELECT ResourceAttributes['host.name'] host,
         avgIf(Value, MetricName='system.cpu.utilization') cpu,
         avgIf(Value, MetricName='system.memory.utilization' AND Attributes['system.memory.state']='used') mem
  FROM otel.otel_metrics_gauge
  WHERE ResourceAttributes['host.name'] IN {hostNames:Array(String)} AND MetricName IN ('system.cpu.utilization','system.memory.utilization')
    AND ScopeName LIKE '%system_metrics%' AND TimeUnix BETWEEN {from:DateTime64(3)} AND {to:DateTime64(3)}
  GROUP BY host ORDER BY host LIMIT {limit:UInt32}
  ```
  Not executed against the lab (no `system.*` row has a matching `host.name`; use `avgIfOrNull` for the NaN rule). `hasSystemMetrics = count(system.* rows with that host.name) > 0`. Note `system.cpu.utilization` from the Python SDK has many series per instance (80 rows per 20 min vs 3 for memory: per cpu core/state), so a plain `avg` is not "CPU %": attribute names not inspected.
- **Fidelity vs Kibana:** equal to the Kibana fixture behaviour (tab effectively empty). **Gap / collector option:** add `hostmetrics` receiver (cpu, memory, load, network) to a collector running per host; `docker_stats` or `kubeletstats` for containers/pods. Both need resource detection (`resourcedetection`/`k8sattributes`) so `host.name` matches the app's `host.name` for the join.

## DC-LOGS-01 / DC-LOGS-02 Logs tab and trace logs
- **Source:** UNAVAILABLE. The collector has no logs pipeline (`service.pipelines`: traces, metrics/otlp, metrics/servicegraph, metrics/spanmetrics); `otel.otel_logs` does not exist (`SHOW TABLES`: otel_metrics_{gauge,sum,histogram,exponential_histogram,summary}, otel_traces, otel_traces_trace_id_ts(+_mv)). SDK-exported logs are rejected by the OTLP receiver (no logs pipeline).
- **What this removes from the product:**
  - Service Logs tab (APM-SIG-01/02/03) and its "Open in Discover" link: gone, the tab must be hidden or show "no logs pipeline configured".
  - Transaction/trace "Logs" tab and "Trace logs" action (DC-LOGS-02) and the "5 documents" counter on the trace sample card: gone.
  - Log-based links in the Infrastructure tab prompt (containerIds for the Logs query): `infrastructure_attributes` keeps running, but only the Infra tab uses it.
  - Alerts: no log-count / log-threshold rule, and the `apm.error_rate` rule cannot use log-based errors (Kibana's `logs-apm.error` has them; the lab only has exception span events).
  - "Log Patterns" (already out of scope).
  - Log correlation fields such as `trace.id` in log rows; trace-to-logs cross links.
- **Partial substitute available now (in-spans):** span events, `Events.Name='exception'` with `Events.Attributes['exception.message'|'exception.type'|'exception.stacktrace']`, are in `otel_traces` and give a per-trace "events" list (the transaction waterfall already shows them). Not a replacement for application logs.
- **Gap / collector option:** add a `logs` pipeline (receivers `otlp`; processors `batch`; exporter `clickhouse` with `create_schema`): creates `otel.otel_logs` (Timestamp, TraceId, SpanId, SeverityText, SeverityNumber, ServiceName, Body, ResourceAttributes, LogAttributes) with the same TTL; the DC-LOGS SQL in the contract then works unchanged (drop the container-id branch: OTel logs always carry resource `service.name`). Also set SDK env `OTEL_LOGS_EXPORTER=otlp` (the demo has the code path; the collector rejects it today).


## Alerts: common to DC-ALERT-01..07

- **Alert store / lifecycle (01, 02, 07)** is our own engine (`apm_rules`, `apm_alerts`, `apm_rule_runs`); the lab dataset is irrelevant to those tables. Only the executors (03..05) read the lab.
- **Transaction predicate** (`{is_txn}`): RAW `SpanKind IN ('Server','Consumer')`; SM `Attributes['span.kind'] IN ('SPAN_KIND_SERVER','SPAN_KIND_CONSUMER')`. (Kibana's `transaction.type` = request / messaging needs `http.*`/`rpc.*`/`messaging.*` span attributes: derive from SpanKind in SM: Server -> `request`, Consumer -> `messaging`; RAW can do the same plus `rpc.system`.) Enum spelling differs: RAW `Server`/`Error`, SM `SPAN_KIND_SERVER`/`STATUS_CODE_ERROR`.
- **Environment** in group keys: no `deployment.environment(.name)` exists, so `service.environment` is always `ENVIRONMENT_NOT_DEFINED` ("Not defined"). Supported on SM via `ResourceAttributes[...]` (SM rows carry the full resource) when it appears.
- **Which executors can run on SM (cheap, 60 s lag) vs RAW:**

  | Executor | SM? | Condition | RAW needed when |
  |---|---|---|---|
  | 03 latency, avg | YES | `sum(Δ Sum)/sum(Δ Count)` over the window, group = service + span.name (+ kind -> type) + resource attrs | `transaction.name`-independent filters on span attributes (http.*, db.*, KQL on span attrs), custom `groupBy` on span attributes |
  | 03 latency, p95/p99 | YES, approximate | interpolated from the 16 explicit bounds | when the threshold is sensitive to bucket width (see error table) |
  | 04 failed transaction rate | YES | `calls` counter split by `status.code`; failed = `STATUS_CODE_ERROR`, success = Unset + Ok. Exact (counts equal RAW) | `event.outcome` derived from HTTP status (4xx/5xx on `Unset` spans), span-attribute filters |
  | 05 error count (exception events) | NO | SM counts spans with `STATUS_CODE_ERROR`, not exception events, and has no `exception.type`/grouping key | always RAW: `ARRAY JOIN Events` |
  | 06 anomaly | n/a | skipped | |
  Rule of thumb for the engine: run SM executors when the rule has no span-attribute filter and `windowSize >= 2 min` (window quantised to the 60 s flush); RAW otherwise. SM scan cost per run: ~(groups x flushes) rows (about 150 series per minute for the whole lab), RAW: all server/consumer spans in the window (about 800 spans/min for frontend-proxy alone).
- **SM window arithmetic** (used by 03 and 04): the points are at shared instants (hh:mm:58.88x). For a window of `{win}` seconds ending at `T1` = latest flush instant: last value = latest point `<= T1`; base value = latest point `<= T1 - win + 5 s` (the +5 s tolerance matters: the instants drift by ns, and without it the base falls one flush earlier and the delta covers `win+60 s`: measured 3153 vs 2371 spans); no base point -> series born in the window -> base 0. Effective window = `win` rounded to a flush instant: lag up to 60 s behind `now()`.

## DC-ALERT-01 alerts_count / DC-ALERT-02 Alerts tab list
- **Source:** app-owned `apm_alerts` (ReplacingMergeTree). No dependency on the lab dataset. SQL as in the contract (unchanged). Environment filter degenerates to NOT_DEFINED/ALL.
- **Fidelity:** n/a (new engine). **Gap:** none. The rule `tags` default `['apm','service.name:<svc>']` still valid.

## DC-ALERT-03 Latency threshold executor (`apm.transaction_duration`)
- **Source:** SM (avg and p95/p99) / RAW (custom groupBy on span attrs, span-attribute KQL).
- **ClickHouse, SM executor** (cumulative histogram deltas; ran; window 180 s ending at `T1=2026-12-15 22:25:58.886768833`). `{t1}` = latest flush instant, `{win}` seconds, threshold ms in the `HAVING`:
  ```sql
  WITH s AS (
    SELECT ServiceName svc, Attributes['span.name'] name, cityHash64(Attributes, StartTimeUnix) sid,
      argMaxIf(Count, TimeUnix, TimeUnix <= {t1:DateTime64(9)}) c1, argMaxIf(Sum, TimeUnix, TimeUnix <= {t1:DateTime64(9)}) s1,
      argMaxIf(BucketCounts, TimeUnix, TimeUnix <= {t1:DateTime64(9)}) b1,
      countIf(TimeUnix <= {t1:DateTime64(9)} - toIntervalSecond({win:UInt32}) + toIntervalSecond(5)) has_base,
      argMaxIf(Count, TimeUnix, TimeUnix <= {t1:DateTime64(9)} - toIntervalSecond({win:UInt32}) + toIntervalSecond(5)) c0,
      argMaxIf(Sum, TimeUnix, TimeUnix <= {t1:DateTime64(9)} - toIntervalSecond({win:UInt32}) + toIntervalSecond(5)) s0,
      argMaxIf(BucketCounts, TimeUnix, TimeUnix <= {t1:DateTime64(9)} - toIntervalSecond({win:UInt32}) + toIntervalSecond(5)) b0,
      argMax(ExplicitBounds, TimeUnix) bounds
    FROM otel.otel_metrics_histogram
    WHERE MetricName='traces.span.metrics.duration' AND Attributes['span.kind'] IN ('SPAN_KIND_SERVER','SPAN_KIND_CONSUMER')
      AND TimeUnix BETWEEN {t1:DateTime64(9)} - toIntervalSecond({win:UInt32}) - toIntervalSecond(90) AND {t1:DateTime64(9)}
      AND ServiceName = {svc:String}                 -- each filter only when the rule param is set
    GROUP BY svc, name, sid),
  d AS (SELECT svc, name, c1 - c0 dc, s1 - s0 ds,
          arrayMap((x,i) -> x - if(has_base > 0, b0[i], 0), b1, arrayEnumerate(b1)) db, bounds FROM s),
  g AS (SELECT svc, name, sum(dc) cnt, sum(ds) tot, sumForEach(db) buckets, any(bounds) bounds FROM d GROUP BY svc, name HAVING cnt > 0)
  SELECT svc, name, cnt, round(tot/cnt, 2) avg_ms,
    arrayFirstIndex(x -> x >= cnt*0.95, arrayCumSum(buckets)) i95,
    round(if(i95 = 0, 0, if(i95 > length(bounds), bounds[length(bounds)],
      if(i95 = 1, 0, bounds[i95-1]) + (bounds[i95] - if(i95 = 1, 0, bounds[i95-1])) * (cnt*0.95 - if(i95 = 1, 0, arrayCumSum(buckets)[i95-1])) / buckets[i95])), 1) p95_ms
  FROM g ORDER BY cnt DESC
  -- fire: avg_ms > {threshold_ms}   (or p95_ms > ...)   STRICT '>'
  ```
  (`sumForEach` of the per-series bucket deltas merges series: `collector.instance.id` and `status.code` split SM series; summing across them is correct.)
- **RAW executor** (same shape as the contract, with the fixed predicate):
  ```sql
  SELECT ServiceName, SpanName, count() cnt, round(avg(Duration)/1e6,2) avg_ms, round(quantile(0.95)(Duration)/1e6,1) p95_ms
  FROM otel.otel_traces
  WHERE SpanKind IN ('Server','Consumer') AND Timestamp + toIntervalNanosecond(Duration) > {t1:DateTime64(9)} - toIntervalSecond({win:UInt32})
    AND Timestamp + toIntervalNanosecond(Duration) <= {t1:DateTime64(9)}
  GROUP BY ServiceName, SpanName HAVING avg_ms > {threshold_ms:Float64} ORDER BY avg_ms DESC LIMIT 1000
  ```
  (the executor's real window is `Timestamp >= now() - win` as in Kibana; the end-time form above is only for the aligned comparison with SM.)
- **Run result, same 3-minute aligned window (SM vs RAW):**

  | service / transaction | n SM | n RAW | avg SM ms | avg RAW ms | p95 SM ms | p95 RAW ms | p95 error |
  |---|---|---|---|---|---|---|---|
  | frontend-proxy ingress | 2357 | 2371 | 147.39 | 147.16 | 745.1 | 687.2 | +8.4 % |
  | frontend GET | 1557 | 1567 | 108.98 | 109.37 | 713.6 | 620.8 | +15.0 % |
  | frontend GET /api/recommendations | 133 | 136 | 889.44 | 879.57 | 1979.5 | 1971.2 | +0.4 % |
  | checkout PlaceOrder | 5 | 5 | 2170.41 | 2170.41 | 8750 | 5766.4 | +51.7 % |
  | payment Charge | 5 | 5 | 1.37 | 1.37 | 3.5 | 2.6 | +34.6 % |

  (5 rows from SM, 5 rows from RAW.) Count differences 0.4-2.2 % (spans in flight at the flush boundary: SM counts at connector arrival, RAW by span end time); avg within 0.3-1.1 %. Percentile error comes from the bucket bounds [2,4,6,8,10,50,100,200,400,800,1000,1400,2000,5000,10000,15000] ms: linear interpolation inside the bucket (e.g. 400-800 ms for the frontend p95, 5000-10000 for PlaceOrder) cannot resolve the true shape. Sub-2 ms services report p95 1.9 ms where RAW says 0.1 ms.
  A cruder run with an un-aligned window (`now() - 180 s`) gave avg 147.39 vs 155.98 (-5.5 %) and p95 745 vs 804 (-7.3 %) for frontend-proxy: the alignment of the window (flush instants vs. `now()`), not the method, produces most of that.
- **Fidelity vs Kibana:** Kibana evaluates `now - window` over raw docs (or the 1m rollup when `searchAggregatedTransactions`); the avg alert matches within about 1 %; the p95/p99 alert on SM is biased high by up to +52 % in the 5-10 s bucket. Grouping: SM cannot group by `transaction.type` from http/rpc attrs: use SpanKind (Server->request, Consumer->messaging). `latency` rule `transactionType` param then maps to SpanKind in SM.
- **Gap / collector option:** finer bounds on the spanmetrics connector (`histogram.explicit.buckets: [...]`) cut the percentile error; adding `dimensions: [http.request.method, http.response.status_code]` would allow status-code filters on SM.


## DC-ALERT-04 Failed transaction rate executor (`apm.transaction_error_rate`)
- **Source:** SM (exact) / RAW. `traces.span.metrics.calls` (sum, cumulative, monotonic) carries `status.code`: failed = `STATUS_CODE_ERROR`, successful = `STATUS_CODE_UNSET` + `STATUS_CODE_OK`. RAW: `StatusCode='Error'` vs the rest.
- **Outcome rule difference:** Kibana's `event.outcome` has a third value `unknown` (excluded from the rate). OTel spans have no outcome: `Unset` is the usual state of a successful server span (the demo's gRPC/HTTP servers leave Ok unset). Treating Unset as success matches the Kibana rate for the OTel-native path; a client-side 4xx on an `Unset` server span is NOT a failure in either (needs `http.response.status_code` -> RAW only).
- **ClickHouse, SM executor** (same window arithmetic as ALERT-03):
  ```sql
  WITH s AS (
    SELECT ServiceName svc, Attributes['span.name'] name, Attributes['status.code'] sc, cityHash64(Attributes, StartTimeUnix) sid,
      argMaxIf(Value, TimeUnix, TimeUnix <= {t1:DateTime64(9)}) v1,
      argMaxIf(Value, TimeUnix, TimeUnix <= {t1:DateTime64(9)} - toIntervalSecond({win:UInt32}) + toIntervalSecond(5)) v0
    FROM otel.otel_metrics_sum
    WHERE MetricName='traces.span.metrics.calls' AND Attributes['span.kind'] IN ('SPAN_KIND_SERVER','SPAN_KIND_CONSUMER')
      AND TimeUnix BETWEEN {t1:DateTime64(9)} - toIntervalSecond({win:UInt32}) - toIntervalSecond(90) AND {t1:DateTime64(9)}
    GROUP BY svc, name, sc, sid)
  SELECT svc, name, sumIf(v1-v0, sc='STATUS_CODE_ERROR') failed, sumIf(v1-v0, sc!='STATUS_CODE_ERROR') ok,
         round(100*failed/(failed+ok),2) rate
  FROM s GROUP BY svc, name HAVING failed + ok > 0 AND rate >= {threshold:Float64} ORDER BY failed DESC LIMIT 1000
  ```
  (A series with no point before the window yields `v0 = 0`: correct, it was born inside the window.)
- **RAW executor:**
  ```sql
  SELECT ServiceName svc, SpanName name, countIf(StatusCode='Error') failed, countIf(StatusCode!='Error') ok, round(100*failed/(failed+ok),2) rate
  FROM otel.otel_traces WHERE SpanKind IN ('Server','Consumer') AND Timestamp >= now64() - toIntervalSecond({win:UInt32})
  GROUP BY svc, name HAVING rate >= {threshold:Float64} ORDER BY (failed+ok) DESC LIMIT 1000
  ```
- **Fire:** `rate >= threshold` ('>=' as in Kibana; the reason text says '>').
- **Run status:** the Docker daemon went down during the session (named pipe `docker_engine` gone) before this exact SQL could be re-run after the window-baseline fix; treat the two statements above as NOT executed in their final form. Evidence gathered with an earlier, equivalent form: per-minute cumulative of `calls` for frontend-proxy `ingress` (OK series + ERROR series, bucket instants hh:mm:58.88) went 1570 -> 2388 -> 3130 -> 3927; delta over the 3 min `22:22:58 -> 22:25:58` = 2357 vs RAW 2366 spans by end time (-0.4 %). Failure counts: ERROR series cumulative = 2 for ingress since 22:21:46 vs RAW 1 in the 3-min window (not window-aligned: unverified). The first, buggy run (baseline missed) compared cumulative totals to a 3-min RAW window and must be ignored.
- **Fidelity vs Kibana:** counts equal within 0.5 % (SM counts at connector arrival); the rate on low-traffic groups (e.g. `payment Charge` 5 spans in 3 min) is noisy in both. Differences: Unset = success (see above), no `unknown` bucket, transaction type from SpanKind.
- **Gap / collector option:** `spanmetrics: dimensions: [http.response.status_code]` to base failure on HTTP status; otherwise RAW.

## DC-ALERT-05 Error count executor (`apm.error_rate`)
- **Source:** RAW only. Errors are span exception events (`Events.Name = 'exception'`, attributes `exception.type`, `exception.message`, `exception.stacktrace`); SM `status.code=ERROR` counts failed *spans*, a different quantity (a failed span may have zero or several exception events). No logs exist, so log-based errors are not available.
- **ClickHouse:**
  ```sql
  SELECT ServiceName svc, ev_type, count() cnt
  FROM (SELECT ServiceName, Timestamp, Events.Name en, Events.Attributes ea FROM otel.otel_traces WHERE Timestamp >= now64() - toIntervalSecond({win:UInt32}) AND has(Events.Name, 'exception'))
  ARRAY JOIN en AS evn, ea AS evattr
  WHERE evn = 'exception' GROUP BY svc, ev_type HAVING cnt >= {threshold:UInt64} ORDER BY cnt DESC
  ```
  with `ev_type = evattr['exception.type']`; grouping key (`error.grouping_key`) = `cityHash64(exception.type, first stacktrace frame)` computed in the executor (no stored column exists). `transaction.name` of the error = name of the owning server span: join `otel_traces` on TraceId/parent chain (not a column on the exception row; groupBy default includes it: costly, cap to `ServiceName, exception.type` unless asked).
- **Run status:** not executed (Docker daemon went down before this query). Lab facts that apply: exceptions exist as span events (the demo's `paymentFailure` 10 % flag and `productCatalogFailure` flag generate them; failed spans seen in 3 min: frontend GET 1-2, recommendation ListRecommendations 1-2, payment Charge/checkout PlaceOrder 2 on SM). Verify the `ARRAY JOIN` form before shipping.
- **Fidelity vs Kibana:** structural: Kibana's `error.grouping_key` and denormalised `transaction.name` do not exist in the lab; exception-type grouping is the practical substitute.
- **Gap:** none beyond log-based errors (DC-LOGS).

## DC-ALERT-06 anomaly
- Skipped, as in the contract. Nothing in the lab changes it (no ML). SM histograms could drive a simple statistical baseline (z-score on per-minute avg latency) as a future replacement; not specified here.

## DC-ALERT-07 rule store, scheduling, lifecycle
- **Source:** app. Executors read the lab as above; no change to the contract's design except:
  1. SM-based executors must evaluate on the 60 s flush grid: schedule the rule 5-10 s after the :58 instant, otherwise 'latest flush' is up to 60 s stale (the effective window is `win` rounded to a flush).
  2. A collector restart creates new series (new `StartTimeUnix` / `collector.instance.id`): per-series delta handles it; the first evaluation after a restart sees `base=0` for the new series (the whole cumulative value counts, the right answer since it started in the window). Lost counts: whatever the old collector instance held un-flushed.
  3. Chart preview (flyout) over SM: `date_histogram` = per-flush delta; resolution 60 s; same arithmetic as the ALERT-03 SQL with `lagInFrame`.
- **Gap:** none.


## Lab observations
- Data was only ~5 min deep and the Docker daemon died mid-session: all samples are 1-3 min windows; sections not re-run are marked.
- `service.instance.id` on 9 of 21 services seen in metrics, `host.name` 13, `container.id` 11, `k8s.pod.name` 0, `deployment.environment*` 0. Instance identity needs `coalesce(instance.id, host.name, container.id)`.
- `host.name` is the container hostname (12 hex chars), not a machine. load-generator (the only `system.*` source) has neither host.name nor container.id.
- Java services are Serial GC (Eden/Survivor/Tenured, `Copy`/`MarkSweepCompact`); `jvm.memory.*` and `jvm.thread.count` live in `_sum`; `jvm.system.cpu.utilization` absent. `recommendation` reports language java.
- Go and .NET runtime metrics are `_sum` only; .NET uses new `dotnet.*` names; Python emits both legacy `process.runtime.cpython.*` and new `cpython.gc.*` (duplicate attrs `cpython.gc.generation`/`generation`); Node emits no `process.*` but full event-loop and `v8js.*`.
- No `otel_logs`, no hostmetrics receiver, no k8sattributes (compose), 6 non-runtime-instrumented services (cpp, rust, php, ruby, webjs, none).
- SM flush instants are shared (hh:mm:58.88x) but drift by ns: base-point lookup needs a few seconds tolerance.
- ClickHouse traps: `avgIf` -> NaN (use `avgIfOrNull`), `DateTime64 - integer` subtracts ns.
