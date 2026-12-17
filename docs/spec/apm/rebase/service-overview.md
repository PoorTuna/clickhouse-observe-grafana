# Re-base: Service overview (AREA OVR) on the lab OTel dataset

Contracts: `kibana-apm/probe/contracts/service-overview.md` (DC-OVR-01..16). Dataset: `findings/SCHEMA.md`.
Lab state when queried: clock 2026-12-15 22:2x UTC, raw spans since 22:19:44, SM/SG flushes since 22:21:58 (one flush per 60 s, at ~:58.9 each minute). Samples below use windows between 22:22 and 22:28, so counts are small; fidelity numbers are indicative, not statistical. All queries are read-only, with `SETTINGS max_execution_time=30, max_memory_usage=500000000` (omitted in listings below, append it).

## Area summary

| DC | Source | Fidelity | Gap |
| --- | --- | --- | --- |
| OVR-01 latency | SM (avg exact, p95/p99 interpolated) when only service + kind-type + resource filters; RAW for exact type / span-attr KQL / roots that are not SERVER/CONSUMER | avg +-0.5% over a window; p95 -5..+16%, p99 +-16% per bucket; SM x-bucket shifted by flush phase (up to 60 s) | non-server roots invisible on SM; type only SERVER->request, CONSUMER->messaging; 1w comparison impossible (72 h TTL) |
| OVR-02 throughput | SM (delta of cumulative count) or RAW | count within +-3% per 60 s bucket (flush phase), exact over a window | same as 01 |
| OVR-03 failed rate | SM (status.code ERROR / all) or RAW | same counts as RAW; semantic change: Unset+Ok = success, no "unknown outcome" | HTTP 5xx with StatusCode Unset is not a failure on either source |
| OVR-04 table rows | SM grouped by span.name, or RAW | avg latency +-0.5%, impact +-0.1 pt, p95 -2..+130% (low-latency names worst) | none for avg/throughput/error/impact; p95 needs finer SM buckets |
| OVR-05 table sparklines | RAW (SM possible for avg/throughput/error) | exact on RAW | none |
| OVR-06 instances main | RAW (+ SM for latency/throughput/error via ResourceAttributes) + RT gauges/sums | tx part exact; CPU/memory only for 5 of ~18 services | CPU/memory missing for dotnet/go/nodejs/cpp/php/ruby/rust; 5 services have no node id |
| OVR-07 instances sparklines | RAW + RT | exact where data exists | as 06 |
| OVR-08 instance details | RAW (latest row ResourceAttributes) | all service/container fields present; no k8s, no cloud | k8s/cloud attrs missing (compose lab) |
| OVR-09 annotations | RAW (derived only) | derived logic reproducible; stored annotations need a new table | lab has a single version `3.2.0`, so always `[]` |
| OVR-10 agent | RAW (latest row resource) | agent exact; runtime name from `process.runtime.name` for 11/18 services | image-provider, telemetry-docs have no sdk attrs; cart/currency/python have no runtime name |
| OVR-11 icons | RAW | language + Docker only (container.id on 10/18) | no Kubernetes, no cloud |
| OVR-12 details | RAW | versions, instances, container ids, OS, sdk version OK | zones/regions/k8s empty |
| OVR-13 types | RAW (SM only knows request/messaging) | exact | `unknown` type is common (accounting, flagd, load-generator) |
| OVR-14 alerts count | UNAVAILABLE | n/a | needs an alert store (not part of the collector dataset) |
| OVR-15 SLOs | UNAVAILABLE (constant empty shape) | n/a | no SLO store |
| OVR-16 dependencies | SG (+ SM client spans for latency) | edge counts exact, no env/version on edges | defined in the dependencies area; SG has no resource attrs |

## Shared SQL fragments (used below as TXHDR / SMD / PQ)

Conventions: `{env:String}` is `''` for ENVIRONMENT_ALL, else compared with `ResourceAttributes['deployment.environment.name']` (no environment is set anywhere in the lab, so the only value that matches is `''`; "Not defined" = attribute missing). Timestamps are UTC. Kibana inclusive range: `>= from AND <= to`.

**TXHDR** (RAW transaction rows, prefix of every RAW query):
```sql
WITH multiIf(SpanKind='Consumer' OR SpanAttributes['messaging.system']!='','messaging',
             mapContains(SpanAttributes,'http.request.method') OR mapContains(SpanAttributes,'http.method') OR mapContains(SpanAttributes,'url.full')
             OR mapContains(SpanAttributes,'http.url') OR mapContains(SpanAttributes,'rpc.system') OR mapContains(SpanAttributes,'rpc.system.name')
             OR mapContains(SpanAttributes,'rpc.method'),'request','unknown') AS txtype,
     (ParentSpanId='' OR SpanKind IN ('Server','Consumer')) AS is_tx,
     (StatusCode='Error') AS is_fail,           -- Unset and Ok both = success (no unknown outcome in OTel data)
     intDiv(Duration,1000) AS dur_us
```
(The `txtype` rule must accept both old and new semconv spellings: the lab mixes `http.method`/`http.request.method`, `http.status_code`/`http.response.status_code`, `rpc.system`/`rpc.system.name`.)

**SMD** (spanmetrics histogram -> per-flush deltas; the cumulative-counter handling):
```sql
d AS (
  SELECT Attributes['span.kind'] AS kind, Attributes['span.name'] AS span_name, Attributes['status.code'] AS status, ResourceAttributes, TimeUnix,
         Count - lagInFrame(Count,1,toUInt64(0)) OVER w AS dcount,
         Sum   - lagInFrame(Sum,1,toFloat64(0))   OVER w AS dsum,                 -- ms
         arrayMap((c,p)->c-p, BucketCounts, lagInFrame(BucketCounts,1,arrayResize(CAST([],'Array(UInt64)'),17)) OVER w) AS dbuckets
  FROM otel_metrics_histogram
  WHERE MetricName='traces.span.metrics.duration' AND ServiceName={service:String}
    AND ({env:String}='' OR ResourceAttributes['deployment.environment.name']={env:String})
    AND TimeUnix >= {from:DateTime64(3)} - INTERVAL 120 SECOND AND TimeUnix <= {to:DateTime64(3)} + INTERVAL 60 SECOND
  WINDOW w AS (PARTITION BY Attributes, StartTimeUnix ORDER BY TimeUnix))
```
Delta rules: series = `Attributes` + `StartTimeUnix` (the partition). The first row of a partition has lag default 0, so a new series (first flush, or collector restart which changes StartTimeUnix / collector.instance.id) contributes its full value. The first point inside the range gets its predecessor from the 120 s look-back (2 flushes). A reset inside one partition does not occur (a reset changes StartTimeUnix). The outer query then keeps `TimeUnix >= from AND TimeUnix <= to + 60 s`: a delta stamped at flush time t covers (t-60 s, t], so the last flush slightly after `to` is included. The x position of a delta is `TimeUnix - 30 s` (flush midpoint) floored to the bucket. `traces.span.metrics.calls` is redundant (Count of the histogram equals it); only the histogram is read. SM covers only `span.kind IN (SPAN_KIND_SERVER, SPAN_KIND_CONSUMER)` here.

**PQ** (percentile from SM buckets, linear interpolation inside the bucket, `+Inf` bucket returns the last finite bound 15000 ms):
```sql
[2,4,6,8,10,50,100,200,400,800,1000,1400,2000,5000,10000,15000]::Array(Float64) AS bounds,
(b, q) -> arrayFirstIndex(c -> c >= q*arraySum(b), arrayCumSum(b)) AS qi,
(b, q) -> if(arraySum(b)=0, NULL, if(qi(b,q) > 16, bounds[16],
    (if(qi(b,q)=1,0,bounds[qi(b,q)-1]) + (bounds[qi(b,q)] - if(qi(b,q)=1,0,bounds[qi(b,q)-1]))
     * (q*arraySum(b) - if(qi(b,q)=1,0,arrayCumSum(b)[qi(b,q)-1])) / b[qi(b,q)])))  AS pq
-- usage: pq(sumForEach(dbuckets), 0.95) * 1000   -- ms -> us
```

## Lab observations

- Transactions (Kibana rule `root OR kind SERVER/CONSUMER`): 21 039 spans; 3 981 of them are roots whose kind is not SERVER/CONSUMER (accounting `Internal` roots 4 004 = one per Consumer span, frontend-web `Client` roots ~1 100, load-generator Internal/Client, cart Client roots). SM keeps these kinds as `SPAN_KIND_INTERNAL/CLIENT` but cannot tell root from non-root, so SM undercounts transactions for accounting (half), frontend-web (all), load-generator, flagd (some roots are SERVER, fine).
- Transaction type rule I use derives `request` (http*/url/rpc attributes), `messaging` (Consumer or messaging.system), else `unknown`. Counts: accounting messaging 7 007 / unknown 7 007; flagd request 1 310 / unknown 1 233 (Server spans with no rpc/http attributes at all); load-generator unknown 183 / request 21; frontend-web request 2 122. `page-exit` never occurs.
- Attribute spelling is mixed per runtime: `http.method`/`http.status_code` (frontend-proxy envoy, image-provider/telemetry-docs nginx, load-generator), `http.request.method`/`http.response.status_code` (nodejs, dotnet, php, ruby, rust), `rpc.system`+`rpc.grpc.status_code` (java, go-old) vs `rpc.system.name`+`rpc.response.status_code` (go product-catalog, cpp currency). `StatusCode` is almost always `Unset` (only currency uses `Ok`); HTTP 500/422 server spans are `Unset` in several cases, so "failed" = `StatusCode='Error'` misses them (frontend: one 500 Error, 422 Unset).
- Frontend (Next.js) has two Server spans per request, most named just `GET` / `POST` (48% impact on the table), the route is only in `SpanAttributes['http.route']` on the second one; Kibana would show the same `GET` row, a better name needs `http.route` as a RAW grouping.
- Node identity: `service.instance.id` on 8/18 services (ad, accounting, cart, checkout, fraud-detection, load-generator, payment, recommendation), `host.name` on 12; none on currency, email, frontend-proxy, image-provider, telemetry-docs (they collapse to `_service_node_name_missing_`). Every service has exactly one instance (1 container each).
- Single `service.version` (`3.2.0`) everywhere, 3 services have none (frontend-web, image-provider, telemetry-docs). No `deployment.environment*`, no `k8s.*`, no `cloud.*`.
- Runtime metrics for the instances table (DC-OVR-06 preference chains): `system.cpu.utilization` exists only for load-generator and it is per `cpu`/`state` (gauge points with `state=idle` etc.; a plain average of all points is meaningless); `jvm.cpu.recent_utilization` for ad, fraud-detection, recommendation (+kafka, which has no spans); `process.cpu.utilization` only load-generator. Memory: `jvm.memory.used/limit` (UpDownCounter, `otel_metrics_sum`, with `jvm.memory.type=heap|non_heap` and pool name) for the 3 JVM services; `system.memory.utilization` only load-generator. dotnet/go/nodejs services expose only `dotnet.process.memory.working_set`, `go.memory.used`, `v8js.memory.heap.used`, which are not in Kibana's chain.
- SM begins at the first spanmetrics flush (22:21:58); RAW has data from 22:19:44. SM `collector.instance.id` is part of Attributes, a collector restart makes parallel series.
- Service graph: virtual nodes appear as `server='unknown'`/`kafka` with `connection_type=virtual_node`; every edge series also carries `failed='true'` rows in `traces_service_graph_request_total`, and the `_failed_total` metric repeats them (do not sum both).
- Retention is 72 h on every table: `offset=1w` comparison can never have data, `1d` only for ranges that end after day 1 and are shorter than 2 days.

---

### DC-OVR-01 Latency chart
- **Source:** SM (`traces.span.metrics.duration`, SMD) when the filters are service, transaction name (`span.name` is an SM attribute), resource-level environment, and a transaction type that is expressible by kind (`request` = SERVER, `messaging` = CONSUMER). RAW (TXHDR) when the type must be exact (the `unknown` type, or SERVER spans without http/rpc attributes), when KQL touches span attributes, or when root non-server transactions must be counted (accounting, frontend-web, load-generator). Comparison = same query on the shifted range.
- **ClickHouse SQL (RAW):**
```sql
-- TXHDR
SELECT toUnixTimestamp(toStartOfInterval(Timestamp, INTERVAL {bucket:UInt32} SECOND))*1000 AS x,
       if(count()=0, NULL, avg(dur_us))            AS y_avg,
       if(count()=0, NULL, quantile(0.95)(dur_us)) AS y_p95,
       if(count()=0, NULL, quantile(0.99)(dur_us)) AS y_p99, count() AS n
FROM otel_traces
WHERE is_tx AND ServiceName={service:String} AND txtype={type:String}
  AND ({env:String}='' OR ResourceAttributes['deployment.environment.name']={env:String})
  AND Timestamp >= {from:DateTime64(3)} AND Timestamp <= {to:DateTime64(3)}
GROUP BY x ORDER BY x WITH FILL FROM toUnixTimestamp({from:DateTime64(3)})*1000 TO toUnixTimestamp({to:DateTime64(3)})*1000 STEP {bucket:UInt32}*1000
-- overallAvgDuration: avg(dur_us) without GROUP BY. Offset: run on [from-shift,to-shift], add shift to x.
```
  RAW sample (frontend, request, bucket 60, 22:20-22:26): 6 rows: `22:21 avg 176117 us p95 1112229 p99 2054839 n 781`, `22:22 145638 / 898398 / 1485859 n 743`, last bucket filled `NULL`.
- **ClickHouse SQL (SM):**
```sql
WITH <PQ>, <SMD>
SELECT toUnixTimestamp(toStartOfInterval(TimeUnix - INTERVAL 30 SECOND, INTERVAL {bucket:UInt32} SECOND))*1000 AS x,
       sum(dcount) AS n, sum(dsum)/sum(dcount)*1000 AS y_avg,
       pq(sumForEach(dbuckets),0.95)*1000 AS y_p95, pq(sumForEach(dbuckets),0.99)*1000 AS y_p99
FROM d
WHERE kind = if({type:String}='messaging','SPAN_KIND_CONSUMER','SPAN_KIND_SERVER')
  AND TimeUnix >= {from:DateTime64(3)} AND TimeUnix <= {to:DateTime64(3)} + INTERVAL 60 SECOND
GROUP BY x ORDER BY x          -- fill empty buckets in the app (WITH FILL works the same as RAW)
```
  Sample (same service, 22:21..22:23): `22:22 n 747 avg 143147 p95 852999 p99 1726500`, `22:23 n 758 avg 138641 p95 915714 p99 1545200`.
- **Fidelity vs Kibana:** Kibana avg is count-weighted sum/count; SM `sum(dsum)/sum(dcount)` is the same estimator. Per 60 s bucket versus RAW on the same x bucket: 22:22 n 747 vs 743 (+0.5%), avg 143147 vs 145638 (-1.7%), p95 852999 vs 898398 (-5.1%), p99 1726500 vs 1485859 (+16%); 22:23 n 758 vs 781, avg -11%, p95 -12%, p99 -16% (a flush straddles minute boundaries, flush phase ~:58.9). Over a 4-minute window the avg difference is below 0.5% (see DC-OVR-04 table). Percentiles: bucket edges `[...,100,200,400,800,1000,1400,2000,5000,10000]` ms give error up to one bucket width relative to the bucket, that is 10-50% for values between 10 and 50 ms and under 10% above 400 ms. Kibana itself uses HDR so it is not exact either. Chart granularity: SM cannot produce buckets below 60 s (one flush per minute), RAW can; at the UI sizes (bucket 10 s for a 15 min range) SM bars would be wrong, so use RAW below 5 min buckets.
- **Gap / collector option:** (1) more percentile resolution: `connectors.spanmetrics.histogram.explicit.buckets` with finer bounds, or `histogram: {type: exponential, max_size: 160}` (ClickHouse exporter writes `otel_metrics_exp_histogram`); (2) 15 s flush: `metrics_flush_interval: 15s`; (3) transaction type / root flag: a transform processor before the connector `set(attributes["span.is_root"], "true") where parent_span_id == SpanID(0x0000000000000000)` plus spanmetrics `dimensions: [{name: span.is_root}, {name: rpc.system}, {name: http.request.method}, {name: messaging.system}]`; (4) 1w comparison needs TTL > 8 days.

### DC-OVR-02 Throughput chart
- **Source:** SM delta of `Count`, RAW as fallback (same rules as 01).
- **ClickHouse SQL:** RAW:
```sql
-- TXHDR
SELECT toUnixTimestamp(toStartOfInterval(Timestamp, INTERVAL {bucket:UInt32} SECOND))*1000 AS x,
       if(count()=0, NULL, count()/({bucket:UInt32}/60.0)) AS y_tpm, count() AS n
FROM otel_traces WHERE is_tx AND ServiceName={service:String} AND txtype={type:String}
  AND ({env:String}='' OR ResourceAttributes['deployment.environment.name']={env:String})
  AND Timestamp >= {from:DateTime64(3)} AND Timestamp <= {to:DateTime64(3)}
GROUP BY x ORDER BY x WITH FILL FROM toUnixTimestamp({from:DateTime64(3)})*1000 TO toUnixTimestamp({to:DateTime64(3)})*1000 STEP {bucket:UInt32}*1000
```
  SM: `WITH <SMD> SELECT ... AS x, sum(dcount)/({bucket}/60.0) AS y_tpm FROM d WHERE kind=... GROUP BY x`.
  Sample frontend request, bucket 60, 22:22-22:26: RAW `22:22 743, 22:23 781, 22:24 741, 22:25 213 (partial)`; SM `747, 758, 765`.
- **Fidelity vs Kibana:** formula identical (`count / bucketMinutes`, not scaled for partial buckets, empty = NULL). SM vs RAW per 60 s bucket: +0.5%, -2.9%, +3.2%; total of three buckets 2265 vs 2270 (+0.2%). SM x position is flush-midpoint shifted, so a bucket can leak up to 3% into its neighbour at 60 s; at 300 s the leak is under 1%.
- **Gap / collector option:** none beyond 01 (type/root rules).

### DC-OVR-03 Failed transaction rate chart
- **Source:** SM (`status.code`) or RAW.
- **ClickHouse SQL:** RAW `SELECT x, countIf(is_fail)/nullIf(count(),0) AS y_rate ...` (same frame as 02). SM: `sumIf(dcount, status='STATUS_CODE_ERROR')/nullIf(sum(dcount),0)`. `average` = same without GROUP BY (not mean of buckets). Denominator = all transactions because OTel has no "unknown outcome" (Unset and Ok count as success).
  Sample frontend request, bucket 60: RAW `22:24 0.002699 (2 of 741)`, other buckets 0; SM `22:24 0.002614 (2 of 765)`.
- **Fidelity vs Kibana:** Kibana: `event.outcome` from SPAN_SOURCE; here status-only: ERROR = failure, Unset/Ok = success. The same 2 failures appear on both sources. Differences: a SERVER span with HTTP 5xx and `StatusCode Unset` is success (frontend 500 vs Error counts), `rpc.grpc.status_code != 0` with `Unset` too. Optional RAW refinement: `OR toUInt16OrZero(coalesce(nullIf(SpanAttributes['http.response.status_code'],''),SpanAttributes['http.status_code'])) >= 500`.
- **Gap / collector option:** none for parity; to get the 5xx refinement on SM add `http.response.status_code` / `http.status_code` as spanmetrics dimensions.

### DC-OVR-04 Transactions table, main rows
- **Source:** SM grouped by `span.name` (no filter beyond type-by-kind and search), RAW when KQL on span attributes, or non-server roots, or exact type. Alerts merge: UNAVAILABLE (`alertsCount = 0`, `hasActiveAlerts = false`). `transactionOverflowCount = 0`.
- **ClickHouse SQL (RAW):**
```sql
-- TXHDR
SELECT SpanName AS name, avg(dur_us) AS latency_avg, quantile(0.95)(dur_us) AS latency_p95,
       count()/(dateDiff('millisecond', {from:DateTime64(3)}, {to:DateTime64(3)})/60000.0) AS throughput_tpm,
       countIf(is_fail)/nullIf(count(),0) AS errorRate,
       100*sum(dur_us)/sum(sum(dur_us)) OVER () AS impact, count() AS n
FROM otel_traces WHERE is_tx AND ServiceName={service:String} AND txtype={type:String}
  AND ({env:String}='' OR ResourceAttributes['deployment.environment.name']={env:String})
  AND ({search:String}='' OR positionCaseInsensitive(SpanName,{search:String})>0)
  AND Timestamp >= {from:DateTime64(3)} AND Timestamp <= {to:DateTime64(3)}
GROUP BY SpanName ORDER BY n DESC LIMIT 1000
```
  SM: `WITH <PQ>, <SMD> SELECT span_name AS name, sum(dsum)/sum(dcount)*1000, pq(sumForEach(dbuckets),0.95)*1000, sum(dcount)/minutes, sumIf(dcount,status='STATUS_CODE_ERROR')/nullIf(sum(dcount),0), 100*sum(dsum)/sum(sum(dsum)) OVER () FROM d WHERE kind=... GROUP BY span_name ORDER BY sum(dcount) DESC`.
  Sample (frontend, request, 22:22-22:26, RAW | SM): top rows shown, both sources return the same name set. `GET`: avg 108630 | 108143, p95 675258 | 711622, tpm 444 | 397, err 0.00056 | 0.00063, impact 48.30 | 48.38. `GET /api/cart`: 72959 | 75392, p95 393656 | 387333, impact 2.87 | 2.95. `GET /api/recommendations`: 925877 | 921417, p95 1955148 | 1982273, err 0.0067 | 0.0075, impact 34.77 | 34.55.
- **Fidelity vs Kibana:** impact formula is `100 * group duration sum / total` (SM sums `Sum`), matches within 0.1 pt in the sample (rows sum to 100 incl. all groups). avg within 0.5% on big groups, up to 4% on small ones. Throughput differs between sources only because the SM window is flush-aligned (397 vs 444 tpm for a 4-minute RAW window that starts mid-flush; this goes away on longer ranges). p95 error vs RAW (SM/RAW-1): GET +5.4%, cart -1.6%, recommendations +1.4%, products/[productId] +16%, products/index +5.5%, POST +12%, currency +11.6%, `/api/data` (10 ms RAW p95) +130% (bucket 10-50 ms). Use RAW for p95/p99 of fast endpoints (< 50 ms).
- **Gap / collector option:** as 01 (finer buckets / exponential histogram). Alerts column needs the alert store (DC-OVR-14).

### DC-OVR-05 Transactions table, sparklines
- **Source:** RAW (visible rows only, <= 5 names, tiny scan). SM would work for avg/throughput/error by `span.name` but not for percentile lines on a small bucket.
- **ClickHouse SQL (RAW):**
```sql
-- TXHDR
SELECT SpanName AS name, toUnixTimestamp(toStartOfInterval(Timestamp, INTERVAL {bucket:UInt32} SECOND))*1000 AS x,
       avg(dur_us) AS latency, count() AS throughput_count, countIf(is_fail)/nullIf(count(),0) AS errorRate
FROM otel_traces WHERE is_tx AND ServiceName={service:String} AND txtype={type:String} AND SpanName IN {names:Array(String)}
  AND ({env:String}='' OR ResourceAttributes['deployment.environment.name']={env:String})
  AND Timestamp >= {from:DateTime64(3)} AND Timestamp <= {to:DateTime64(3)}
GROUP BY name, x ORDER BY name, x WITH FILL FROM toUnixTimestamp({from:DateTime64(3)})*1000 TO toUnixTimestamp({to:DateTime64(3)})*1000 STEP {bucket:UInt32}*1000
```
  Sample (`names=['GET','POST']`, bucket 60): `GET 22:22 latency 100180 count 517 err 0`, `GET 22:23 107527 535 0`, `GET 22:24 115200 533 0.00188`, `GET 22:25 116256 191 0`.
  `WITH FILL` on a two-key sort fills per name (the ORDER BY has name first; note the fill is per name only because name precedes x; add `INTERPOLATE` or fill in the app for names that are absent).
- **Fidelity vs Kibana:** identical formulas (raw count per bucket, convert to tpm in the client). Impact per row: reuse 04 with `names` filter (total over the filtered set).
- **Gap / collector option:** none.

### DC-OVR-06 Top N instances table + bubble chart: main rows
- **Source:** RAW for the transaction part (matches Kibana's "legacy 1m" docs: no rollup choice). SM can also do latency/throughput/error per instance because `ResourceAttributes['service.instance.id']` is on the SM rows; the CPU/memory part is RT (`otel_metrics_gauge` for CPU, `otel_metrics_sum` for JVM memory).
- **ClickHouse SQL:**
```sql
-- transactions (RAW)  [TXHDR, plus the node alias]
WITH ..., coalesce(nullIf(ResourceAttributes['service.instance.id'],''), nullIf(ResourceAttributes['host.name'],''), '_service_node_name_missing_') AS node
SELECT node AS serviceNodeName, avg(dur_us) AS latency,
       count()/(dateDiff('millisecond',{from:DateTime64(3)},{to:DateTime64(3)})/60000.0) AS throughput,
       countIf(is_fail)/count() AS errorRate            -- denominator = all tx (instances variant)
FROM otel_traces WHERE is_tx AND ServiceName={service:String} AND txtype={type:String} AND ({env:String}='' OR ResourceAttributes['deployment.environment.name']={env:String})
  AND Timestamp >= {from:DateTime64(3)} AND Timestamp <= {to:DateTime64(3)}
GROUP BY node ORDER BY latency DESC LIMIT 100;
-- CPU (gauge, first available wins)
SELECT node, coalesce(
   if(countIf(MetricName='system.cpu.utilization' AND Attributes['state']='idle')>0, 1 - avgIfOrNull(Value, MetricName='system.cpu.utilization' AND Attributes['state']='idle'), NULL),
   avgIfOrNull(Value, MetricName='process.runtime.jvm.system.cpu.utilization'), avgIfOrNull(Value, MetricName='process.runtime.jvm.cpu.utilization'),
   avgIfOrNull(Value, MetricName='jvm.cpu.recent_utilization'), avgIfOrNull(Value, MetricName='process.cpu.utilization')) AS cpuUsage
FROM otel_metrics_gauge WHERE ServiceName={service:String} AND TimeUnix BETWEEN {from:DateTime64(3)} AND {to:DateTime64(3)}
  AND MetricName IN (...) GROUP BY node;
-- Memory (JVM heap, otel_metrics_sum)
SELECT node, avgIfOrNull(Value, MetricName='jvm.memory.used' AND Attributes['jvm.memory.type']='heap')
           / nullIf(avgIfOrNull(Value, MetricName='jvm.memory.limit' AND Attributes['jvm.memory.type']='heap'),0) AS memoryUsage
FROM otel_metrics_sum WHERE ServiceName={service:String} AND MetricName IN ('jvm.memory.used','jvm.memory.limit') AND TimeUnix BETWEEN ... GROUP BY node;
-- app-side join (LEFT JOIN tx rows; if tx rows empty list the metric-only rows), ORDER BY {sortField} LIMIT 100
```
  Samples: `ad`: tx `30e11977-... latency 2668 us, 20 tpm, err 0`; CPU `0.000290` (jvm.cpu.recent_utilization); memory `0.3517` (heap used/limit). `frontend`: `9dfa61c9200b 159860 us, 686 tpm, err 0.00073`, no CPU/memory rows (nodejs metrics are not in the chain). `currency`: node `_service_node_name_missing_` 34.8 us 45 tpm. `load-generator` (type request): CPU `0.1871` (1 - idle).
  SM variant for the tx part (same SMD with `node` from ResourceAttributes, `GROUP BY node`): `ad 2792 us 22.5 tpm err 0`, `frontend 157572 us 744 tpm err 0.00067`, close to RAW (2668 / 20, 159860 / 686).
- **Fidelity vs Kibana:** tx numbers match by construction. The CPU `system.cpu.utilization` chain differs: Kibana averages every point, but the lab metric is per `cpu`/`state`, so parity would produce a number near 1/#states; I return `1 - avg(idle)` (decision for the user). Coverage: CPU for 3 JVM services + load-generator, memory for 3 JVM services + load-generator; all other services return nulls in those two columns.
- **Gap / collector option:** add `process.cpu.utilization` / `process.memory.usage` and runtime-specific candidates to the chain (nodejs `v8js.memory.heap.used`, go `go.memory.used`, dotnet `dotnet.process.memory.working_set`) so the column is not empty; or run `docker_stats` / `hostmetrics` with `container.id` and join on `ResourceAttributes['container.id']` (present on 10/18 services). Services without node id (currency, email, frontend-proxy, image-provider, telemetry-docs) show one `_service_node_name_missing_` row: add `resourcedetection` with `docker`/`system` detectors to fill `host.name`.

### DC-OVR-07 Instances table sparklines
- **Source:** RAW (tx) + RT (metrics).
- **ClickHouse SQL:** 06 with `AND node IN {ids:Array(String)}`, `GROUP BY node, x` and `WITH FILL`; tx buckets `max(calculateAuto.near(20, range), 60)` s, metric buckets without the 60 s floor.
```sql
-- tx
SELECT node AS serviceNodeName, toUnixTimestamp(toStartOfInterval(Timestamp, INTERVAL {bucket:UInt32} SECOND))*1000 AS x,
       avg(dur_us) AS latency, count()/({bucket:UInt32}/60.0) AS throughput, countIf(is_fail)/count() AS errorRate
FROM otel_traces ... AND node IN {ids:Array(String)} ... GROUP BY node, x ORDER BY node, x WITH FILL FROM ... TO ... STEP {bucket:UInt32}*1000
-- cpu
SELECT node, toUnixTimestamp(toStartOfInterval(TimeUnix, INTERVAL {bucket:UInt32} SECOND))*1000 AS x, avgIfOrNull(Value, MetricName='jvm.cpu.recent_utilization') AS cpuUsage
FROM otel_metrics_gauge WHERE ServiceName={service:String} AND MetricName='jvm.cpu.recent_utilization' AND node IN {ids:Array(String)} ... GROUP BY node, x ORDER BY node, x WITH FILL ...
```
  Sample (`ad`, ids `[30e11977-...]`, bucket 60): tx `22:22 lat 3098 tpm 21 err 0`, `22:23 2559 27 0`, `22:24 2205 20 0`, `22:25 3345 20 0`; cpu `0.000275, 0.000300, 0.000267, 0.000316`.
- **Fidelity vs Kibana:** exact on RAW. JVM CPU gauges are exported every ~10-60 s, one or two points per 60 s bucket.
- **Gap / collector option:** as 06.

### DC-OVR-08 Instance row actions and expanded details
- **Source:** RAW latest row (resource attributes), optionally latest metric row.
- **ClickHouse SQL:**
```sql
WITH coalesce(nullIf(ResourceAttributes['service.instance.id'],''), nullIf(ResourceAttributes['host.name'],''), '_service_node_name_missing_') AS node
SELECT Timestamp, node, ResourceAttributes['service.version'] AS service_version, ResourceAttributes['process.runtime.name'] AS runtime_name,
  ResourceAttributes['process.runtime.version'] AS runtime_version, ResourceAttributes['container.id'] AS container_id,
  ResourceAttributes['host.name'] AS host_name, ResourceAttributes['k8s.pod.name'] AS pod, ResourceAttributes['cloud.provider'] AS cloud,
  'opentelemetry/' || ResourceAttributes['telemetry.sdk.language'] AS agent_name
FROM otel_traces WHERE ServiceName={service:String} AND node={node:String} AND Timestamp >= {from:DateTime64(3)} AND Timestamp <= {to:DateTime64(3)}
ORDER BY Timestamp DESC LIMIT 1
```
  Sample (`ad`, node 30e11977-...): `service_version 3.2.0, runtime_name OpenJDK Runtime Environment, runtime_version 24.0.2+12, container_id 136062a4..., host_name 136062a44d41, pod '', cloud '', agent_name opentelemetry/java`.
- **Fidelity vs Kibana:** Service and Container accordions fill (version, runtime, container.id, host.name); Kubernetes (pod, namespace, deployment) and Cloud rows are empty; the infra-metrics second query (kubernetes by container.id) has no equivalent. The ORDER BY reads the most recent part of a service's ORDER BY key range; fine at one row.
- **Gap / collector option:** `k8sattributes` processor (adds `k8s.namespace.name`, `k8s.pod.name`, `k8s.pod.uid`, `k8s.deployment.name`, `k8s.replicaset.name`) and `resourcedetection` (cloud.*) in the collector; no change needed for Service/Container.

### DC-OVR-09 Deployment annotations
- **Source:** RAW (derived markers). Stored annotations (`apm_annotations`): new table, not in the OTel dataset.
- **ClickHouse SQL:**
```sql
-- 1) versions in range (ES terms size 10, doc_count desc)
SELECT ResourceAttributes['service.version'] AS v, count() AS n FROM otel_traces
WHERE (ParentSpanId='' OR SpanKind IN ('Server','Consumer')) AND ServiceName={service:String}
  AND ({env:String}='' OR ResourceAttributes['deployment.environment.name']={env:String})
  AND Timestamp >= {from:DateTime64(3)} AND Timestamp <= {to:DateTime64(3)} AND v != '' GROUP BY v ORDER BY n DESC LIMIT 10;
-- if fewer than 2 rows: return []
-- 2) first seen per version (no lower time bound; bounded by 72 h retention), keep markers inside the window
SELECT ResourceAttributes['service.version'] AS v, min(Timestamp) AS first_seen FROM otel_traces
WHERE (ParentSpanId='' OR SpanKind IN ('Server','Consumer')) AND ServiceName={service:String} AND v IN {versions:Array(String)}
GROUP BY v HAVING first_seen >= {from:DateTime64(3)} AND first_seen <= {to:DateTime64(3)};
```
  Sample (frontend): step 1 returns 1 row `3.2.0 2997`, so the contract result is `[]`. No service has more than one version in the lab.
- **Fidelity vs Kibana:** logic identical (RAW tx replaces 1m rollups, so "first seen" is exact instead of rollup-delayed). Retention limit: "first ever" is first within 72 h, so a version older than 72 h shows up as first seen at the oldest retained row and can produce a marker inside the window by accident when the range covers the TTL edge. Services without `service.version` (frontend-web, image-provider, telemetry-docs) never yield markers.
- **Gap / collector option:** to test the feature, redeploy a service with another `OTEL_SERVICE_VERSION` (no collector change); stored annotations require a new table, outside the dataset.

### DC-OVR-10 Service agent (header language)
- **Source:** RAW latest row's resource.
- **ClickHouse SQL:**
```sql
SELECT 'opentelemetry/' || ResourceAttributes['telemetry.sdk.language'] AS agentName, ResourceAttributes['telemetry.sdk.name'] AS telemetrySdkName,
       ResourceAttributes['telemetry.sdk.language'] AS telemetrySdkLanguage, ResourceAttributes['process.runtime.name'] AS runtimeName,
       ResourceAttributes['process.runtime.version'] AS runtimeVersion
FROM otel_traces WHERE ServiceName={service:String} AND ({env:String}='' OR ResourceAttributes['deployment.environment.name']={env:String})
  AND Timestamp >= {from:DateTime64(3)} AND Timestamp <= {to:DateTime64(3)}
  AND (ResourceAttributes['telemetry.sdk.language']!='' OR ResourceAttributes['telemetry.sdk.name']!='')
ORDER BY Timestamp DESC LIMIT 1
```
  Samples (agentName | runtimeName | runtimeVersion): ad `opentelemetry/java | OpenJDK Runtime Environment | 24.0.2+12`; checkout `opentelemetry/go | go | go1.27.4`; frontend `opentelemetry/nodejs | nodejs | 26.14.0`; quote `opentelemetry/php | cli | 8.5.13`; shipping `opentelemetry/rust | rustc | 1.100.1`; accounting `opentelemetry/dotnet | .NET | 11.0.1`; email `opentelemetry/ruby | ruby | 4.0.5`; cart `opentelemetry/dotnet | '' | ''`; currency `opentelemetry/cpp`; load-generator `opentelemetry/python`; frontend-web `opentelemetry/webjs`; frontend-proxy `opentelemetry/cpp` with `telemetry.sdk.name = envoy`; image-provider and telemetry-docs: no row (nothing returned, no badge).
- **Fidelity vs Kibana:** resolves the contract's "Unverified" item: the OTel resource attribute behind `service.runtime.name` is `process.runtime.name` (java gives exactly "OpenJDK Runtime Environment", as in the Kibana fixture); `process.runtime.description` is a longer string and is not needed. Runtime name is missing for cart (dotnet), currency, flagd, python, frontend-web, frontend-proxy. Language-agnostic agent name rule works for 16/18 services (envoy's `sdk.name` is not `opentelemetry`, decide whether it should still show as OTel).
- **Gap / collector option:** nginx services (image-provider, telemetry-docs) emit no SDK attrs; add via `resource` processor `upsert telemetry.sdk.language`/`name` per service or accept no badge.

### DC-OVR-11 Service metadata icons
- **Source:** RAW, one row picked by "most badge attributes".
- **ClickHouse SQL:**
```sql
SELECT 'opentelemetry/' || ResourceAttributes['telemetry.sdk.language'] AS agentName,
  multiIf(arrayExists(k -> startsWith(k,'k8s.'), mapKeys(ResourceAttributes)), 'Kubernetes', ResourceAttributes['container.id']!='', 'Docker', '') AS containerType,
  ResourceAttributes['cloud.provider'] AS cloudProvider,
  (ResourceAttributes['container.id']!='') + (ResourceAttributes['cloud.provider']!='') + (ResourceAttributes['telemetry.sdk.language']!='')
    + (ResourceAttributes['host.os.type']!='' OR ResourceAttributes['os.type']!='') AS score
FROM otel_traces WHERE ServiceName={service:String} AND ({env:String}='' OR ResourceAttributes['deployment.environment.name']={env:String})
  AND Timestamp >= {from:DateTime64(3)} AND Timestamp <= {to:DateTime64(3)} ORDER BY score DESC, Timestamp DESC LIMIT 1
```
  Samples: ad `opentelemetry/java, Docker, '', score 3`; currency `opentelemetry/cpp, '', '', 1`; frontend-proxy `opentelemetry/cpp`; frontend-web `opentelemetry/webjs`.
- **Fidelity vs Kibana:** language and Docker badges work; Kubernetes and cloud badges never appear in the compose lab. `ORDER BY score` scans the whole range; apply `LIMIT 1 BY` on a small time slice (last 5 min) in practice.
- **Gap / collector option:** `k8sattributes`, `resourcedetection` (cloud). Without them the badge row is language + Docker.

### DC-OVR-12 Service metadata details
- **Source:** RAW aggregate.
- **ClickHouse SQL:**
```sql
SELECT arrayStringConcat(arrayReverseSort(groupUniqArray(10)(ResourceAttributes['service.version'])),',') AS versions,
  uniqExact(coalesce(nullIf(ResourceAttributes['service.instance.id'],''), nullIf(ResourceAttributes['host.name'],''), '_service_node_name_missing_')) AS totalNumberInstances,
  length(groupUniqArrayIf(10)(ResourceAttributes['container.id'], ResourceAttributes['container.id']!='')) AS container_ids,
  groupUniqArrayIf(10)(ResourceAttributes['cloud.availability_zone'], ResourceAttributes['cloud.availability_zone']!='') AS zones,
  argMax(ScopeName, Timestamp) AS framework, argMax(ResourceAttributes['os.type'], Timestamp) AS os,
  argMax(ResourceAttributes['host.arch'], Timestamp) AS arch, argMax(ResourceAttributes['telemetry.sdk.version'], Timestamp) AS sdkVersion,
  argMax(ResourceAttributes['telemetry.distro.version'], Timestamp) AS autoVersion
FROM otel_traces WHERE ServiceName={service:String} AND ({env:String}='' OR ResourceAttributes['deployment.environment.name']={env:String})
  AND Timestamp >= {from:DateTime64(3)} AND Timestamp <= {to:DateTime64(3)}
```
  Samples: ad `versions 3.2.0, instances 1, container ids 1, os linux, arch amd64, sdkVersion 1.68.0, autoVersion 2.34.0 (telemetry.distro.version), framework io.opentelemetry.opentelemetry-instrumentation-annotations-1.16`; frontend `3.2.0, 1, 1, linux, amd64, sdk 3.1.2, framework @opentelemetry/instrumentation-grpc`.
- **Fidelity vs Kibana:** version list, node count, container ids, os, sdk version, auto/distro version (`telemetry.distro.version` replaces `labels.telemetry_auto_version`) all available. `framework` is the instrumentation scope of the sampled row: it changes between spans (grpc, http, annotations); Kibana picks one scope as well (top hit), so choose the scope of the latest SERVER span rather than any row. Kubernetes block (namespaces etc.) and cloud block are empty.
- **Gap / collector option:** k8sattributes / resourcedetection as 08.

### DC-OVR-13 Transaction types select
- **Source:** RAW (SM cannot distinguish `unknown`; it only knows kinds).
- **ClickHouse SQL:**
```sql
-- TXHDR (txtype)
SELECT txtype AS t, count() AS c FROM otel_traces WHERE is_tx AND ServiceName={service:String}
  AND Timestamp >= {from:DateTime64(3)} AND Timestamp <= {to:DateTime64(3)}
GROUP BY t HAVING t != 'page-exit' ORDER BY c DESC LIMIT 100
```
  Samples: accounting `unknown 7007, messaging 7007`; flagd `request 1310, unknown 1233`; load-generator `unknown 183, request 21`; frontend-web `request 2122`; cart `request 363, unknown 48`.
- **Fidelity vs Kibana:** the list and ordering rule are the same; the types here depend on my attribute rule (the contract's SPAN_SOURCE rule is not in the lab files). Surprise: `unknown` is the default for accounting (tie with messaging) and shows non-transaction-looking spans (accounting's Internal roots, load-generator Internal roots). Environment is ignored, as in Kibana.
- **Gap / collector option:** the `span.is_root` / type dimensions of DC-OVR-01 would make SM able to serve this; none needed for RAW.

### DC-OVR-14 Alerts count
- **Source:** UNAVAILABLE. The dataset (spans + spanmetrics + service graph) has no alert state.
- **ClickHouse SQL:** n/a. Contract result `{serviceName, alertsCount: 0}` until an alert store exists (signals-alerts area).
- **Fidelity vs Kibana:** none (badge always 0). The "badge end = max(end, now)" rule moves to whichever store is chosen.
- **Gap / collector option:** not a collector problem; needs a rule evaluator that writes alert rows (e.g. a ClickHouse alerts table fed by the replacement's rule engine).

### DC-OVR-15 SLOs
- **Source:** UNAVAILABLE. Return the constant `{results: [], total: 0, page: 0, perPage: 1, activeAlerts: {}, statusCounts: {violated:0, degrading:0, healthy:0, noData:0}}`; hide badge and callout.
- **Gap / collector option:** none (SLO definitions are app state). The data to compute SLIs exists: availability = SM status counts (DC-OVR-03 SM query), latency = SM histogram buckets (le 100/200/400/800 ms bounds are present).

### DC-OVR-16 Dependencies table (Overview)
- **Source:** SG for call counts/failures per edge (`traces_service_graph_request_total` cumulative deltas) and SG `traces_service_graph_request_client` histogram for latency; SM `SPAN_KIND_CLIENT` rows give client-side latency per `span.name`. Defined in the dependencies area; shown here only to confirm feasibility.
- **ClickHouse SQL (SG, calls and failures per dependency):**
```sql
WITH d AS (
  SELECT Attributes['client'] AS client, Attributes['server'] AS server, Attributes['connection_type'] AS ctype, Attributes['failed'] AS failed, TimeUnix,
         Value - lagInFrame(Value,1,toFloat64(0)) OVER (PARTITION BY MetricName, Attributes, StartTimeUnix ORDER BY TimeUnix) AS dv
  FROM otel_metrics_sum WHERE MetricName='traces_service_graph_request_total'
    AND TimeUnix >= {from:DateTime64(3)} - INTERVAL 120 SECOND AND TimeUnix <= {to:DateTime64(3)} + INTERVAL 60 SECOND AND Attributes['client']={service:String})
SELECT server AS dependency, ctype, sum(dv) AS calls, sumIf(dv, failed='true') AS failed_calls,
       sum(dv)/(dateDiff('millisecond',{from:DateTime64(3)},{to:DateTime64(3)})/60000.0) AS tpm
FROM d WHERE TimeUnix >= {from:DateTime64(3)} AND TimeUnix <= {to:DateTime64(3)} + INTERVAL 60 SECOND
GROUP BY server, ctype HAVING calls > 0 ORDER BY calls DESC
```
  Sample (frontend, 22:22-22:26 plus lookback): 8 rows incl. `product-catalog 1147 calls (287 tpm)`, `cart 365`, `recommendation 219 (2 failed)`, `currency 219`, `ad 104`, `shipping 43`, `unknown (virtual_node) 41`, `checkout 10`. checkout: `currency 28, cart 20, shipping 20, product-catalog 18, email 10, payment 10, kafka (virtual_node) 8`. (Without `HAVING calls > 0` the query also lists old virtual-node series with 0 delta.)
- **Fidelity vs Kibana:** edge counts match the call graph; SG has no ResourceAttributes, so the environment filter (`environment` param) cannot be applied on SG (only on SM/RAW); `connection_type` gives db/messaging/virtual nodes; `server='unknown'` is a virtual node for an uninstrumented callee.
- **Gap / collector option:** servicegraph `dimensions` / `virtual_node_peer_attributes` (e.g. `db.system`, `peer.service`, `server.address`) to name virtual nodes instead of `unknown`; env on edges needs the RAW/SM path.
