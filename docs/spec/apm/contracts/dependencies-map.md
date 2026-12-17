## Data contracts — Dependencies and Service map

Sources: raw/{dependency-inventory,svc-dependencies,dependency-operations,service-map,svc-service-map}.json, replays on Kibana 9.6.0 (work/dependencies-map/*.json), server source `@kbn/apm-plugin/server/{lib/connections,routes/dependencies,routes/service_map,routes/services}`, common code `@kbn/apm-plugin/common/service_map`, config `server/index.js`.
Spec ids: APM-DEPMAP-01..10 (probe/dependencies-map/SPEC.md).
Shared rules (bucket size `getBucketSize`, environment filter, kuery filter, comparison offset, rounding): DC-SHARED (Global & inventory contracts). Names used below: `bucket(start,end,numBuckets,min)`, `envFilter`, `kqlFilter`, `offsetShift`.

### Fallback answer (read first)

Kibana does NOT fall back to span events for the dependency **list** endpoints. It falls back only where a `searchServiceDestinationMetrics` flag exists.

| Endpoint | Flag | Source when `metrics-apm.service_destination` has 0 docs |
| --- | --- | --- |
| `GET dependencies/top_dependencies` | none, always metrics | stats from metrics only: returns `{dependencies: [], sampled: false}`. Spans are used only to classify nodes (service vs dependency) |
| `POST dependencies/top_dependencies/statistics` | hardcoded `true` | metrics only: empty |
| `GET dependencies/upstream_services` | none | metrics only: `{services: []}` |
| `GET services/{svc}/dependencies`, `/dependencies/breakdown` | none | metrics only: `[]` (verified in raw/svc-dependencies.json: both empty, 8768 exit spans exist) |
| `GET dependencies/charts/{latency,throughput,error_rate}`, `operations` | client param `searchServiceDestinationMetrics` | span events (`processor.event=span`) |
| `GET service-map/dependency` | none | metrics only: empty `transactionStats: {}` |
| `GET dependencies/metadata`, `operations/spans`, `charts/distribution` | none | always span/transaction events |

The client sets the flag from `GET /internal/apm/time_range_metadata`: `isUsingServiceDestinationMetrics = (count of metricset.name=service_destination docs with interval 1m in range, terminate_after 1) > 0`, default `true` while loading. Fixture: `false`. With `useSpanName=true` it also requires 0 destination docs lacking `span.name`.
Consequence for ClickHouse: there are no rollup metrics. Compute everything from raw spans (the fallback formulas) and ignore the flag. Result differs from this fixture's list pages (empty in Kibana, filled in ours).

### Shared definitions used by all DEP / MAP sections

```
exit span      := span with span.destination.service.resource (dest) set; RUM agents excluded (agent.name NOT IN js-base, rum-js, opentelemetry/webjs, otlp/webjs)
dest (CH)      := multiIf(SpanKind IN ('SPAN_KIND_CLIENT','SPAN_KIND_PRODUCER'),
                    multiIf(SpanAttributes['db.system']!='', SpanAttributes['db.system'],
                            SpanAttributes['messaging.system']!='', concat(SpanAttributes['messaging.system'],'/',SpanAttributes['messaging.destination.name']),
                            SpanAttributes['server.address']!='', concat(SpanAttributes['server.address'],':',SpanAttributes['server.port'])  -- drop ':' when no port
                            , ''), '')                                   -- per SPAN_SOURCE; exit span = dest != ''
span.type/subtype := db/db.system | messaging/messaging.system | external/http      (SPAN_SOURCE)
us             := intDiv(Duration,1000)
outcome        := event.outcome per SPAN_SOURCE (success|failure only; no 'unknown')
minutes        := (end - start)/60000          -- calculateThroughputWithRange; end inclusive, no +1
tpm            := count / minutes
child transaction of exit span S := row with ParentSpanId = S.SpanId AND (ParentSpanId != '' AND SpanKind IN (SERVER,CONSUMER)) -- processor.event=transaction
fixture dests  := postgresql(21439) redis(17509) inventory-service:8080 auth-service:8080 checkout-service:8080 api.stripe.com:443 payment-service:8080 api.sendgrid.com:443 kafka/orders   (all processor.event=span; type/subtype db/postgresql, db/redis, external/http, messaging/kafka)
```

---

### DC-DEP-01 Connection stats + destination map (shared algorithm, used by DEP-02,04,05,08)

- **Feeds:** APM-DEPMAP-01, 03 (upstream), 06; all list endpoints below.
- **Endpoint:** internal function `getConnectionStats({start,end,numBuckets,filter[],collapseBy:'downstream'|'upstream',offset,withTimeseries})`; constants `MAX_ITEMS=1500`.
- **Source (ES):** metrics `metricset.name=service_destination, interval=1m` (no 10m/60m) for stats, plus span+transaction events for classification. **CH:** `otel_traces` only.
- **Computation (ES, for reference):**
  1. Stats: filter `[...filter, metricset service_destination 1m, range(start+shift,end+shift), not RUM]`; composite(size 1500) on `service.name` x `span.destination.service.resource`; per bucket: `latency_sum=sum(span.destination.service.response_time.sum.us)`, `latency_count=sum(...response_time.count)`, `error_count=doc_count{event.outcome=failure}`, `success_count=doc_count{event.outcome=success}` (counts metric DOCS, not weighted), `sample=top_metrics(size1, sort @timestamp desc){service.environment,agent.name,span.type,span.subtype}`; optional `timeseries` date_histogram `bucket(start,end,numBuckets,min 60)` with extended_bounds and the same 4 aggs.
  2. Destination map (classification): `get_exit_span_doc_count` = count of span+transaction docs with dest exists (range, filter, not RUM). `p=min(10_000_000/total,1)`; sampling probability = `p` if `p<0.5` else `1` (random_sampler seed 1). Composite(size 10000) on `dependencyName` x `event.outcome`, per bucket the EARLIEST doc: `{span.type, span.subtype, span.id}`. Then `get_transactions_for_exit_spans`: transactions with `parent.id IN sampledSpanIds`, range `[start+shift, end+shift+5min]`, `size=#ids`, fields service.name/environment/agent.name/parent.id. A dependency name becomes a **service node** if ANY sampled span (earliest failure or earliest success) has a child transaction (merge keeps `serviceName`); otherwise a **dependency node** with `spanType/spanSubtype` of the sampled span. Env = child transaction's env or `'ENVIRONMENT_NOT_DEFINED'`. `sampled = probability != 1`.
  3. Join: each stats row `from = {serviceName, env, agent, type:service, id=hash(serviceName)}`, `to = destinationMap[dependencyName] ?? {dependencyName, spanType, spanSubtype, type:dependency, id=hash(dependencyName)}`. `location = collapseBy=='upstream' ? from : to`. Rows with the same `location.id` are summed (`latency_count, latency_sum, error_count, success_count`, timeseries joined by x).
  4. Final stats per location:
     `latency = latency_count>0 ? latency_sum/latency_count : null` (µs)
     `totalTime = latency_sum`
     `throughput = latency_count>0 ? latency_count/minutes : null` (tpm)
     `errorRate = (error+success)>0 ? error/(error+success) : null`
     timeseries use the same formulas per bucket (`x` = bucket key + offsetInMs).
  5. Impact (`getConnectionStatsItemsWithRelativeImpact`, over the returned items): `s_i = (latency_i ?? 0) * (throughput_i ?? 0)` (= latency_sum/minutes, µs per minute); `impact_i = finite(latency_i)&&finite(throughput_i) ? (s_i - min(s))/(max(s) - min(s))*100 : 0`. Min and max include items with `s=0`. One item (max=min) gives `0/0=NaN`: Unverified how UI renders it (JSON null).
- **Comparison:** `offset` (e.g. `1d`): second full call with `startWithOffset=start-shift`, `endWithOffset=end-shift`; `shift = start - moment(start).subtract(offset)`; timeseries `x + shift`. Previous stats matched to current by `location.id`; unmatched -> `previousStats: null`. Impact of previous period is computed within the previous period set.
- **Response shape:**
  ```ts
  type Loc = {id:string; type:'service'; serviceName:string; environment:string; agentName:string}
           | {id:string; type:'dependency'; dependencyName:string; spanType:string; spanSubtype:string};
  type Stats = {latency:{value:number|null;timeseries?:{x:number;y:number|null}[]}; totalTime:{value:number;timeseries?:{x:number;y:number}[]};
                throughput:{value:number|null;timeseries?:...}; errorRate:{value:number|null;timeseries?:...}; impact:number};
  type Row = {location:Loc; currentStats:Stats; previousStats:Stats|null};
  ```
- **ClickHouse (spans only, no rollup; count-weighted error rate):**
  ```sql
  WITH exit AS (
    SELECT ServiceName, {dest} AS dep, any(span_type) t, any(span_subtype) st,
           toUnixTimestamp64Milli(Timestamp) ts, SpanId, intDiv(Duration,1000) AS us, {outcome} AS outcome,
           ResourceAttributes['telemetry.sdk.language'] lang, {env} env
    FROM otel_traces WHERE Timestamp >= {start} AND Timestamp <= {end} AND dep != '' AND {envFilter} AND {kql}
      AND NOT (lang IN ('webjs'))                       -- RUM exclusion, Unverified mapping of agent.name list
  ), child AS (
    SELECT ParentSpanId, ServiceName, env FROM otel_traces
    WHERE ParentSpanId != '' AND SpanKind IN ('SPAN_KIND_SERVER','SPAN_KIND_CONSUMER')
      AND Timestamp >= {start} AND Timestamp <= {end} + INTERVAL 5 MINUTE)
  SELECT e.ServiceName, e.dep,
         count() n, sum(us) lat_sum, countIf(outcome='failure') fail, countIf(outcome='success') ok,
         argMax(e.env, ts) env, argMax(t, ts) t, argMax(st, ts) st,
         countIf(c.ServiceName != '') > 0 AS is_service, anyIf(c.ServiceName, c.ServiceName != '') AS callee   -- ANY child => service
  FROM exit e LEFT JOIN child c ON c.ParentSpanId = e.SpanId
  GROUP BY e.ServiceName, e.dep
  ```
  Then collapse downstream (by `callee` if `is_service` else `dep`) or upstream (by `ServiceName`) in the outer query and compute latency/throughput/errorRate/impact with the formulas above (impact needs the full result set: window functions `min/max(s) OVER ()`). Timeseries: `toStartOfInterval(Timestamp, INTERVAL {bucket} SECOND)` with `WITH FILL`. Joining all exit spans to children is exact; Kibana samples one span per (dep,outcome), so Kibana may miss a service classification that ANY-semantics finds. Large ranges: classification only needs `SELECT dep, anyIf(...)` over a sample (`SAMPLE`/`LIMIT 1 BY`).
- **Edge cases:** no metrics => empty (Kibana) but non-empty in CH. `sampled=true` only above 20M exit docs. A dependency with child transactions only in some calls is a service for all calls (merge). Dependencies named like services (`inventory-service:8080`) are shown as the service name (`getNodeName`).

---

### DC-DEP-02 Dependencies inventory table

- **Feeds:** APM-DEPMAP-01, 02.
- **Endpoint:** `GET /internal/apm/dependencies/top_dependencies?start&end&environment=ENVIRONMENT_ALL&kuery=&numBuckets=8` (UI always sends numBuckets 8; no offset param; comparison is NOT requested here, previous stats come from DEP-03).
- **Source:** DEP-01 with `filter=[envFilter, kqlFilter]`, `collapseBy:'downstream'`, `withTimeseries:false`, random sampler probability 1. ES requests (raw): `get_exit_span_doc_count`, `get_exit_span_samples`, `get_transactions_for_exit_spans`, `get_connection_stats`.
- **Computation:** DEP-01, then `statsItems.filter(item => item.location.type !== 'service')` (instrumented services are dropped from the inventory), then impact computed on the filtered set. Server returns all items (<=1500 service x dependency rows collapsed to dependency). The UI sorts client-side (default `impact desc`), paginates (25/page) and then asks DEP-03 for the current page names only.
  Display name: `dependencyName`. Icon: `spanType`/`spanSubtype`. Note UI table uses `latency.value, throughput.value, errorRate.value, impact`.
- **Comparison:** none on this call (`previousStats` is always `null` here because `offset` is undefined). Comparison sparklines/previous values come from DEP-03.
- **Response shape:** `{dependencies: (Omit<Row,'previousStats'>&{currentStats:Stats;previousStats:null})[]; sampled:boolean}`; item = `{location:{type:'dependency',id,dependencyName,spanType,spanSubtype}, currentStats, previousStats}`.
- **ClickHouse:** DEP-01 query, `WHERE NOT is_service`, group by `dep`, ORDER BY impact DESC is optional (client sorts). Single scan of exit spans, no rollup needed; for >1d ranges a rollup `otel_dep_1m(Timestamp,ServiceName,dep,outcome, count, sum_us)` AggregatingMergeTree is the equivalent of `service_destination` (1m only, because Kibana never reads 10m/60m here).
- **Edge cases:** fixture returns `{dependencies:[], sampled:false}`; `latency_count=0` rows: latency/throughput null, impact 0. RUM agents excluded.

---

### DC-DEP-03 Inventory sparklines and previous period

- **Feeds:** APM-DEPMAP-01 (sparklines, comparison).
- **Endpoint:** `POST /internal/apm/dependencies/top_dependencies/statistics?start&end&environment&kuery&numBuckets=8[&offset]` body `{dependencyNames: JSON.stringify(string[])}` (names of the current page only).
- **Source:** metrics only (`searchServiceDestinationMetrics:true` hardcoded in the route; no span fallback). ES request `get_latency_for_dependency`: filter `[envFilter, kqlFilter, range, service_destination 1m, terms span.destination.service.resource IN names]`; terms agg on dest (`size=names.length`) > date_histogram `bucket(start,end,8,min 60)`, extended_bounds [start,end].
- **Computation per bucket:** `latency_sum=sum(response_time.sum.us)`, `latency_count=sum(response_time.count)`, `total_count=sum(response_time.count)`, `failures.total_count=sum(response_time.count) under filter outcome=failure`, `throughput=rate(field=response_time.count, unit=minute)`.
  `latency.y = latency_sum/latency_count`, `errorRate.y = failures.total_count/total_count` (count-weighted here, unlike DEP-01), `throughput.y = rate` (= sum(count)/bucket_minutes). Empty buckets: 0/0 -> NaN -> `null`.
- **Comparison:** `offset` set => second request with `start-shift,end-shift`; `comparisonTimeseries` x shifted by `+shift`; `null` when the comparison request returns no buckets.
- **Response shape:** `{currentTimeseries: Record<dep,{latency,errorRate,throughput:{x:number;y:number|null}[]}>; comparisonTimeseries: same|null}`.
- **ClickHouse:**
  ```sql
  SELECT dep, toStartOfInterval(Timestamp, INTERVAL {bucket} SECOND) x, sum(us)/count() latency,
         countIf(outcome='failure')/count() err, count()/({bucket}/60) tpm
  FROM exit WHERE dep IN {names} AND ... GROUP BY dep, x ORDER BY dep, x WITH FILL FROM {start} TO {end} STEP {bucket}
  ```
  `bucket = bucket(start,end,8,60)` (DC-SHARED (Global & inventory contracts) bucket size; 24 h => seconds from calculateAuto.near(8,24h), Unverified value, 3 h expected).
- **Edge cases:** ES `rate` over a bucket divides by the real bucket length; last partial bucket is divided by full interval.

---

### DC-DEP-04 Service Dependencies tab: table

- **Feeds:** APM-DEPMAP-06 (`Dependencies` table).
- **Endpoint:** `GET /internal/apm/services/{serviceName}/dependencies?start&end&environment&numBuckets=20[&offset]` -> `{serviceDependencies: Row[]}`. (No kuery param.)
- **Source:** DEP-01, `filter=[term service.name=serviceName, envFilter]`, `collapseBy:'downstream'`, `withTimeseries:true`, random sampler probability 1.
- **Computation:** DEP-01 without the service filter-out: instrumented services stay (service rows link to the service overview, dependencies to DEP-07). Impact over all rows of the call. Timeseries bucket = `bucket(start,end,20,min 60)` (24 h => 3600s observed for numBuckets 20 on `service-map/dependency`).
- **Comparison:** `offset` => `previousStats` joined by `location.id` (service id = hash(serviceName)).
- **Response shape:** `{serviceDependencies: {location:Loc; currentStats:Stats; previousStats:Stats|null}[]}`.
- **ClickHouse:** DEP-01 with `AND ServiceName = {service}`; keep `is_service` rows (name = callee). Same SQL for the previous period with shifted range.
- **Edge cases:** fixture (24 h) returns `[]`; spec's earlier 2 h run showed rows because metrics existed then. A service calling itself: `callee=ServiceName` still listed.

### DC-DEP-05 Service Dependencies tab: "Time spent by dependency"

- **Feeds:** APM-DEPMAP-06 (stacked area + legend).
- **Endpoint:** `GET /internal/apm/services/{serviceName}/dependencies/breakdown?start&end&environment&kuery` -> `{breakdown: {title:string; data:{x:number;y:number}[]}[]}`.
- **Source:** DEP-01 with `numBuckets:100`, `collapseBy:'downstream'`, `filter=[envFilter, kqlFilter, term service.name]`, no offset.
- **Computation:** `y = latency_sum` per bucket (µs; total time = sum of `response_time.sum.us`), series `title = dependencyName | serviceName`. JS: `take(reverse(sortBy(items, i => i.stats.totalTime ?? 0)), 20)`. `stats.totalTime` is an object, so the sort key is not numeric: effective order is the join order reversed (Unverified, appears to be a Kibana bug). Implement the evident intent: top 20 by `sum(us)` desc. UI legend total = sum of series y (`latency x throughput` equals total time).
- **Comparison:** none.
- **ClickHouse:**
  ```sql
  SELECT callee_or_dep AS title, toStartOfInterval(Timestamp, INTERVAL {bucket} SECOND) x, sum(us) y
  FROM exit ... WHERE ServiceName={service} GROUP BY title, x  -- keep top-20 titles by sum(y)
  ```
  bucket = `bucket(start,end,100,min 60)`.
- **Edge cases:** fixture `{breakdown: []}`. Series with more than 20 deps are dropped, no `Other`.

---

### DC-DEP-06 Dependency overview header (type/subtype)

- **Feeds:** APM-DEPMAP-03 (title icon).
- **Endpoint:** `GET /internal/apm/dependencies/metadata?dependencyName&start&end` (no env/kuery).
- **Source:** span+transaction events (always; no flag).
- **Computation:** newest doc: `size 1, sort @timestamp desc, term span.destination.service.resource=dependencyName, range`; fields `span.type, span.subtype`.
- **Response shape:** `{metadata:{spanType?:string; spanSubtype?:string}}`. Verified: `postgresql` -> `db/postgresql`, `kafka/orders` -> `messaging/kafka`.
- **ClickHouse:** `SELECT type, subtype FROM exit WHERE dep={name} ORDER BY Timestamp DESC LIMIT 1`.
- **Edge cases:** no docs -> `{}`.

### DC-DEP-07 Dependency overview charts (latency, throughput, failed rate)

- **Feeds:** APM-DEPMAP-03 (3 cards), APM-DEPMAP-05 (same 3 cards with `spanName`).
- **Endpoints:** `GET /internal/apm/dependencies/charts/{latency|throughput|error_rate}?dependencyName&spanName=''&searchServiceDestinationMetrics&start&end&environment&kuery[&offset]`. `spanName` is required but `''` disables the filter (`spanName || null`).
- **Source:** flag true => `metrics service_destination 1m`; false => `processor.event=span`. **CH: span path only.** Document filter (span path): `[envFilter, kqlFilter, range, term span.name=spanName (if set), term dest=dependencyName]`, error chart additionally `event.outcome IN (success, failure)`.
- **Computation (span path), bucket sizes:**
  - latency, error rate: `fixed_interval = max(getBucketSize(start,end).bucketSize (numBuckets 50), 60) s`, `min_doc_count 0`, extended_bounds [start,end] (`getMetricsDateHistogramParams`).
  - throughput: `getBucketSize({start,end,minBucketSize:60}).intervalString` (numBuckets 50). 24 h => `1800s` (verified).
  - `latency.y = sum(span.duration.us)/doc_count` (µs; `0/0` -> null)
  - `throughput.y = rate(unit minute)` = `doc_count/(bucket_seconds/60)`; verified `5.7667 = 173/30`.
  - `errorRate.y = failures.doc_count / doc_count` of docs with outcome in (success,failure); empty bucket -> null.
  - Metrics path (not needed in CH): latency = `sum(response_time.sum.us)/sum(response_time.count)`, error = `sum(count | failure)/sum(count)`.
- **Comparison:** `offset` (UI sends it only if comparison enabled and valid) => same query on `[start-shift, end-shift]`, x shifted `+shift`; `comparisonTimeseries = null` without offset (never an empty array when requested but empty: array of buckets).
- **Response shape:** `{currentTimeseries:{x:number;y:number|null}[]; comparisonTimeseries:{x:number;y:number|null}[]|null}`.
- **ClickHouse:**
  ```sql
  SELECT toStartOfInterval(Timestamp, INTERVAL {bucket} SECOND) AS x,
         sum(us)/count() AS latency, count()/({bucket}/60) AS tpm,
         countIf(outcome='failure')/countIf(outcome IN ('success','failure')) AS err
  FROM exit WHERE dep={name} AND ({span_name}='' OR SpanName={span_name}) AND {envFilter} AND {kql}
  GROUP BY x ORDER BY x WITH FILL FROM {start} TO {end} STEP {bucket}   -- fill produces null/0 rows
  ```
  Empty bucket: return `null` for latency/error, `0` for throughput (rate of an empty bucket is 0, Unverified).
- **Edge cases:** dependency not found => buckets with null/0, not an error. Env `ENVIRONMENT_NOT_DEFINED` -> term on missing env.

### DC-DEP-08 Upstream services table

- **Feeds:** APM-DEPMAP-03 (`Upstream services`).
- **Endpoint:** `GET /internal/apm/dependencies/upstream_services?dependencyName&start&end&environment&kuery&numBuckets=20[&offset]` -> `{services: Row[]}`.
- **Source:** DEP-01 (metrics only; fixture `{services:[]}` verified).
- **Computation:** `filter=[term dest=dependencyName, envFilter, kqlFilter]`, `collapseBy:'upstream'`: location = caller service `{serviceName, environment (newest sample), agentName}`; stats per caller: latency, throughput, errorRate, impact (min-max over the callers of this dependency). UI asserts each location is a service. `upstream services` = distinct `ServiceName` having exit spans to `dependencyName`. Columns: name, latency, throughput, failed rate, impact, with previous.
- **Comparison:** `offset` => previous period rows matched by `location.id`.
- **ClickHouse:** DEP-01 grouped by `ServiceName` only with `WHERE dep={name}`; `agentName = 'opentelemetry/'||telemetry.sdk.language`.
- **Edge cases:** `dependencyName` that is a service (e.g. `payment-service:8080`) still lists callers.

### DC-DEP-09 Dependency Operations tab

- **Feeds:** APM-DEPMAP-04.
- **Endpoint:** `GET /internal/apm/dependencies/operations?dependencyName&start&end&environment&kuery&searchServiceDestinationMetrics[&offset]` -> `{operations: Op[]}`. UI calls twice (current and with offset) and merges by `spanName`.
- **Source:** flag true => service_destination metrics; false => `span`. **CH:** span path.
- **Computation (span path):** filter `[range(start+shift,end+shift), envFilter, kqlFilter, term dest, ]` (verified: with `offset=1d` the handler returns only the shifted period). terms on `span.name` size `MAX_NUM_OPERATIONS=500` (default order doc_count desc). Per op: `latency = avg(span.duration.us)`; `throughput = doc_count/minutes`; `failureRate = failure/(success+failure)` (null if both 0; doc counts); `total_time = sum(span.duration.us)`; `impact = (total_time - min)/(max - min)*100 || 0` over ALL ops returned (`calculateImpactBuilder`; single op or max=min => 0). Timeseries: date_histogram `bucket(start,end,50, min 60 only when metrics path)` (24 h => 1800s), each bucket `latency=avg`, `throughput = doc_count/minutes_of_the_WHOLE_range` (note: uses the range, not the bucket length), `failureRate`. Missing latency in a bucket: 0.
  Verified (current period, postgresql): `SELECT shop.inventory` 27098 µs, 2.0146 tpm (2901/1440), failure 0.00758 (22/2901), impact 46.42 = (78611357-9197560)/(158721811-9197560)*100.
  Metrics path: `latency = sum(response_time.sum.us)/sum(count)`, `throughput = sum(count)/minutes`.
- **Comparison:** `offset` second call, UI merges by span name.
- **Response shape:** `{operations:{spanName:string; latency:number|null; throughput:number; failureRate:number|null; impact:number; timeseries:{latency:{x,y}[]; throughput:{x,y}[]; failureRate:{x,y|null}[]}}[]}`.
- **ClickHouse:**
  ```sql
  SELECT SpanName, avg(us) latency, count()/{minutes} tpm,
         if(countIf(outcome IN ('success','failure'))=0, NULL, countIf(outcome='failure')/countIf(outcome IN ('success','failure'))) failure,
         sum(us) total_time,
         (sum(us) - min(sum(us)) OVER ()) / nullIf(max(sum(us)) OVER () - min(sum(us)) OVER (), 0) * 100 AS impact
  FROM exit WHERE dep={name} AND {envFilter} AND {kql} GROUP BY SpanName ORDER BY count() DESC LIMIT 500
  ```
  plus per-op bucket series (second query `GROUP BY SpanName, x`, only for the listed ops). `impact` NULL -> 0 (`coalesce`). Ranges before shift use shifted `{start}/{end}`.
- **Edge cases:** > 500 span names truncated silently; empty -> `[]`.

### DC-DEP-10 Operation detail: span samples

- **Feeds:** APM-DEPMAP-05 (`Trace sample`).
- **Endpoint:** `GET /internal/apm/dependencies/operations/spans?dependencyName&spanName&start&end&environment&kuery[&sampleRangeFrom&sampleRangeTo]` -> `{spans: Span[]}`.
- **Source:** spans + transactions events; second query transactions by trace.
- **Computation:** filter `[range, envFilter, kqlFilter, term dest, term span.name, (sampleRangeFrom>=0 && sampleRangeTo>0 ? range span.duration.us gte/lte)]`, `size=MAX_NUM_SPANS=1000`, NO sort (ES natural order; verified newest first in this fixture; the UI sorts client-side), fields `span.id, trace.id, span.name, service.name, agent.name, span.duration.us, @timestamp, event.outcome`. Hits missing a required field are skipped. Then `transactions` where `trace.id IN traceIds AND exists transaction.id`, `size=#traces`, `sort @timestamp desc`; one transaction per `trace.id` via lodash `keyBy` (the LAST one wins; with desc sort that is the OLDEST transaction of the trace, effectively an arbitrary one, so Unverified; intended: entry/root transaction). Output `transactionId/Type/Name` from it.
- **Response shape:** `{spans:{'@timestamp':number; spanId; spanName; serviceName; agentName; duration:number /*µs*/; traceId; outcome:'success'|'failure'|'unknown'; transactionId?; transactionType?; transactionName?}[]}`.
- **ClickHouse:** `SELECT ... FROM exit WHERE dep, SpanName, optional us BETWEEN ... ORDER BY Timestamp DESC LIMIT 1000` then `SELECT TraceId, argMin(SpanId, Timestamp) AS transactionId, argMin(SpanName,..) name, type FROM otel_traces WHERE TraceId IN {ids} AND (ParentSpanId='' OR SpanKind IN (SERVER,CONSUMER)) GROUP BY TraceId` (use the root/earliest transaction, deviation noted above). `outcome` missing -> `unknown`.
- **Edge cases:** the fixture replay `spanName=SELECT shop.inventory` returned 1000 spans (2901 exist; capped).

### DC-DEP-11 Operation detail: latency distribution

- **Feeds:** APM-DEPMAP-05 (`Latency distribution` with `All spans` and `Failed spans`).
- **Endpoint:** `GET /internal/apm/dependencies/charts/distribution?dependencyName&spanName&percentileThreshold=95&start&end&environment&kuery` -> `{allSpansDistribution, failedSpansDistribution}`.
- **Source:** span events only (`searchMetrics:false`).
- **Computation:** per series (all, and with extra `event.outcome=failure`), query `[range, envFilter, kqlFilter, term span.name, term dest]` (an empty `spanName` is `term span.name=''` and matches nothing: UI always sends a real name). Three steps:
  1. `percentiles(span.duration.us, hdr 3 digits)`; `percentileThresholdValue = percentiles["95.0"]`. If missing -> return `{}` (verified `{}` for no data).
  2. `min/max(span.duration.us)`; `durationMin=max(1,min)`, `durationMax=max(1,max*2)`; if no hits: steps of (0,1); steps = 100 points of a log scale: `x_i = round(invert(scaleLog().domain([min,max]).range([1,100]))(i))`, i=0..99, NaN->0.
  3. `range` agg with ranges `[ {to:0}, {from:x_i,to:x_{i+1}}, ..., {from:x_99} ]`; `overallHistogram=[{key:x_i, doc_count}]`, `totalDocCount`.
  Verified sample (all spans): `percentileThresholdValue 8551.5, durationMin 707, durationMax 6000000, totalDocCount 2901`, histogram keys 0, 645, 707, 775, ...
- **Response shape:** `{allSpansDistribution:{percentileThresholdValue?:number; durationMin?:number; durationMax?:number; totalDocCount?:number; overallHistogram?:{key:number;doc_count:number}[]}; failedSpansDistribution: same}`.
- **ClickHouse:** `SELECT quantileExact(0.95)(us)` (hdr is approximate, 3 digits; `quantileTDigest` acceptable), `min(us), max(us)`; compute the 100 log steps in the API layer (same JS as above) and then `SELECT countIf(us>=lo AND us<hi)` via `arrayJoin`/`histogram` or `multiIf` buckets in one scan.
- **Edge cases:** failed series with 0 docs -> `{}` (UI hides the series); `durationMax` is doubled so the last bucket is never populated.

---

## Service map

### DC-MAP-01 Service map: graph source data

- **Feeds:** APM-DEPMAP-07/08/09/10 (canvas); service-detail `Service map` tab and Overview card (same endpoint with `serviceName`).
- **Endpoint:** `GET /internal/apm/service-map?start&end&environment=ENVIRONMENT_ALL&serviceGroup=''&kuery=''&esQuery='<json>'[&serviceName]` (all optional except range/environment; `esQuery` JSON-string of a `bool` produced by the client from filter pills + controls). Gating: platinum/trial licence (403 `invalidLicenseMessage`), `xpack.apm.serviceMapEnabled` (404). Server resolves `serviceGroup` id -> saved object `kuery`, `maxNumberOfServices` = ui setting `apmServiceGroupMaxNumberOfServices` (fixture: 500).
- **Response:** `{spans: ExitSpan[]; tracesCount:number; servicesData: {service.name;agent.name;service.environment|null}[]; anomalies:{mlJobIds:string[]; serviceAnomalies:...[]}}`. The graph (nodes, edges, grouping) is built in the BROWSER from this payload (DC-MAP-02). Either implement the same payload or move the graph building to the API.
  ```ts
  type ExitSpan = {spanId:string; spanDestinationServiceResource:string; spanType?:string; spanSubtype?:string; agentName:string; serviceName:string; serviceEnvironment?:string;
                   destinationService?:{serviceName:string; agentName:string; serviceEnvironment?:string}}
  ```
- **Source:** ES search over span+transaction events (NO scripted metric, NO ES|QL), 4 phases. Config (xpack.apm.*, defaults): `serviceMapFingerprintBucketSize=100`, `serviceMapFingerprintGlobalBucketSize=1000`, `serviceMapTraceIdBucketSize=65`, `serviceMapTraceIdGlobalBucketSize=6`, `serviceMapMaxTraces=1000`, `serviceMapTerminateAfter=100000` and `serviceMapMaxTracesPerRequest=50` (not used by these queries), `serviceMapMaxAllowableBytes=2576980377`.
- **Computation:**
  1. **Trace sampling** (`get_trace_sample_ids`). Filter `Q = [range, envFilter, kql(serviceGroup.kuery), kql(kuery), term service.name=serviceName, esQuery.bool.filter+must]` plus `must_not = esQuery.bool.must_not`. (`esQuery.should` is dropped.) `unfilteredGlobal = !serviceName && !serviceGroup && !kuery && esQuery has no filter/must/must_not`.
     - unfilteredGlobal: events = span only, extra filter `exists dest`; fingerprint buckets size 1000, trace ids per bucket 6 (`sampler shard_size = 6*10 = 60`). Plus a 2nd msearch query for span links: span+transaction docs with `span.links` or `links.span_id` existing, composite `(span.name, transaction.name, service.name, service.environment)` size 1000, same sampler.
     - otherwise: events = span+transaction, no exists filter, fingerprint size 100, 65 trace ids per bucket (`shard_size 650`), no span-link query.
     - fingerprint = composite `(span.destination.service.resource [missing_bucket], service.name, service.environment [missing_bucket])`; only the first N fingerprints in key order are kept (no paging). Per fingerprint: `terms trace.id size=traceIdBucketSize order _key desc` (lexicographically largest ids, deliberately random-looking, no bias to large traces).
     - Merge: each trace gets `priority = its index inside its bucket`; `traceIds = take(uniq(sortBy(priority)), 1000)` (stable: all rank-0 traces of every fingerprint first, then rank-1, ...). `tracesCount = traceIds.length`. Fixture: 9 exit fingerprints x up to 6 => `tracesCount 50` (global); focused `checkout-service` (service filter): 347; kuery `service.name:"payment-service"`: 130; env=production + serviceName: 176. Timeout => error `ServiceMapTimeoutError`.
  2. **Exit-span samples** (`get_service_map_exit_span_samples`, `terminate_after 1_000_000`, `timeout 60s`): span+transaction docs `range AND trace.id IN traceIds AND exists dest`; composite `(service.name, dest)` size 10000; per bucket `eventOutcomeGroup` filters `success` / `others(not success)`; take `success` if it has a sample else `others`; sample = EARLIEST (`@timestamp asc`) doc: `span.id, span.type, span.subtype, dest, service.name, service.environment, agent.name`. So one representative span per (caller service, destination) pair. NOTE: the env filter is not re-applied in phases 2/3: all exit spans of the sampled traces appear, so neighbours of other environments leak in (fixture: `checkout-service` env=production request still returned staging nodes in spans).
  3. **Child transaction lookup** (`get_transactions_from_exit_spans`): `processor.event=transaction`, `range AND parent.id IN sampledSpanIds`, `size=#ids`, fields service.name, agent.name, parent.id, service.environment (NO 5 min buffer here, unlike DEP-01). Match: `destinationService = child transaction's service` for that span. An exit span with no child => plain dependency node.
  4. **Span links** (second part of phase 2/3, only when links exist): `get_service_map_span_link_samples` (outgoing: composite (service.name, span.name) size 1000 with `linked span ids` terms size 128 (`SPAN_LINK_IDS_LIMIT`) from `span.links.span.id` / `links.span_id`; incoming: composite (service.name, transaction.name) size 1000) and `get_spans_for_span_links` (composite (service.name, span.name) size 1000, `top_metrics`). Produces extra `{spanId, resource = dest ?? span.name, destinationService}` entries. Fixture: 0 links. CH: `Links` Nested (`Links.TraceId`, `Links.SpanId`); optional, implement after the parent/child path.
- **Computation of `servicesData`** (`get_service_stats_for_service_map`): range, `envFilter`, `terms service.name IN [serviceName]` (focused), `kql(serviceGroup)`, `kql(kuery)`, esQuery filters; terms `service.name` size `maxNumberOfServices(500)` with `terms agent.name` (first bucket). Source: `service_transaction` 1m rollup when available else transaction events (`getSearchTransactionsEvents`); if that rollup yields 0 buckets AND (kuery or esQuery filters) retry on `transaction` metric 1m (`..._fallback`). Env field = `null` when environment=ALL else the selected environment. Fixture: `servicesData: []` (no 1m rollups), so services come only from connections. CH: `SELECT ServiceName, any('opentelemetry/'||telemetry.sdk.language) FROM otel_traces WHERE transaction rows AND filters GROUP BY ServiceName LIMIT 500`. Isolated services (no connections) appear on the map ONLY through this list.
- **Computation of `anomalies`** (`get_service_anomalies`): ML anomaly records for the 4 detectors, composite service x job, error swallowed to `{mlJobIds:[],serviceAnomalies:[]}`. No ML in this stack: return the empty default (rule APM-DEPMAP-08 #3).
- **Comparison:** none.
- **ClickHouse (replacement computing edges exactly; sampling only to bound cost):**
  ```sql
  -- 1) trace sample (filtered map shown; global unfiltered: add dep != '' and only spans, caps 1000/6)
  WITH fp AS (
    SELECT TraceId, {dest} AS dep, ServiceName, {env} AS env,
           row_number() OVER (PARTITION BY dep, ServiceName, env ORDER BY TraceId DESC) AS rn,
           dense_rank() OVER (ORDER BY dep, ServiceName, env) AS fp_rank
    FROM otel_traces WHERE Timestamp BETWEEN {start} AND {end} AND {envFilter} AND {kql} AND {esFilters}
      AND ({service}='' OR ServiceName={service}))
  SELECT DISTINCT TraceId FROM fp WHERE fp_rank <= 100 AND rn <= 65 ORDER BY rn, TraceId DESC LIMIT 1000;   -- stable priority = rn
  -- 2+3) edges: caller service -> destination, with callee via parent/child
  SELECT p.ServiceName AS caller, argMin(p.env, p.Timestamp) env, p.dep, argMin(p.t, p.Timestamp) type, argMin(p.st, p.Timestamp) subtype,
         anyIf(c.ServiceName, c.ServiceName != '') AS callee, anyIf(c.env, c.ServiceName != '') callee_env, count() calls
  FROM otel_traces p LEFT JOIN otel_traces c
    ON c.TraceId = p.TraceId AND c.ParentSpanId = p.SpanId AND c.SpanKind IN ('SPAN_KIND_SERVER','SPAN_KIND_CONSUMER')
  WHERE p.TraceId IN ({sampled_trace_ids}) AND p.dep != '' AND p.Timestamp BETWEEN {start} AND {end}
  GROUP BY caller, p.dep
  ```
  The join key is `(TraceId, ParentSpanId=SpanId)` across different `ServiceName` (the edge is the cross-service parent->child span pair). Kibana joins on `parent.id` only; adding `TraceId` is safe and faster with the ORDER BY key. Returning one row per (caller, dep) matches the `spans[]` payload; `spanId` can be `argMin(SpanId,Timestamp)` (only the popover needs ids: no).
- **Edge cases:** no traces => `{spans:[],tracesCount:0,...}` (UI `No services available`); more than 1000 fingerprints (global) silently truncated; `tracesCount` is the number of sampled traces, not requests; node environment = env of the first sampled doc, so a service that runs in 2 environments shows one node (id is the service name only); service names `constructor` dropped. `serviceName` focus keeps neighbours up to the traces reached; "Hops/Max visible" controls are Unverified (client-side only).

### DC-MAP-02 Service map: nodes, edges and grouping (browser; reproduce server-side if the API returns the final graph)

- **Feeds:** APM-DEPMAP-08 steps 4-5, APM-DEPMAP-09 (node/edge types, bidirectional, grouped nodes).
- **Endpoint:** none (`transformToReactFlow(data)` in `common/service_map`); input = DC-MAP-01 response.
- **Computation:**
  1. Per `ExitSpan` `s`: `serviceNode = {id:s.serviceName, service.name, env, agent}`; `exitNode = {id: '>'+s.serviceName+'|'+s.spanDestinationServiceResource, dest, type, subtype}`; connection `serviceNode -> exitNode`. If `s.destinationService`: `exitSpanDestination: exitNode -> serviceNode(destinationService)`.
  2. `addMessagingConnections`: for each connection whose destination is a messaging exit node (`span.type == 'messaging'`), add `exitNode -> destServiceNode` for EVERY exitSpanDestination with the same resource (all consumers, e.g. `kafka/orders -> email-worker`).
  3. `allNodes` = nodes of all connections + `servicesData` entries (excluding service name `constructor`). `allServices` = all non-exit nodes + destination services of exit spans whose caller is in `allNodes` and which are not yet there; anomaly stats by service name.
  4. `mapNodes`: for each exit-span node: if it is a messaging exit span that is a SOURCE of some connection, it stays a dependency; otherwise if it has a `destinationService`, it is REPLACED by that service node (original resource kept as `span.destination.service.resource` on the node); else it is a dependency node `{id: '>'+resource, label: resource, type/subtype = alphabetically first non-null among its samples}`. So per resource there is one dependency node regardless of which service calls it.
  5. `mapEdges`: for each connection, `source/target = mapped nodes`; drop if missing or `source.id == target.id`; edge `id = source.id+'~'+target.id`; `resources[]` = distinct resources of the target when it is an exit/resource-bearing node; label `"<source> to <target>"`; duplicates merged (resources appended).
  6. `markBidirectionalConnections`: sort edges by id; when `B~A` exists and `A~B` was seen, mark the first `bidirectional=true` and drop the second (`isInverseEdge`). Rendered arrow at both ends.
  7. `groupResourceNodes(nodes, edges)`: candidate = dependency node whose `isSpanGroupingSupported(type, subtype)`: NOT groupable for type/subtype `aws/servicename`, `cache/*`, `db/*`, `external/graphql|grpc|websocket`, `template/handlebars`; everything else (external http, messaging, unknown) is groupable. For each candidate collect its source node ids; group id `resourceGroup{<sorted source ids joined by ';'>}`; keep groups with `targets >= MINIMUM_GROUP_SIZE = 4`. Replace targets by one `groupedResources` node `{label: "<N> resources", count:N, groupedConnections:[{id,label,spanType,spanSubtype}]}`; edges `source -> group` per source (one per source), and `group -> X` for edges that left any grouped target towards a non-grouped node. `nodesCount` = ungrouped node count.
  Fixture: 8 exits => with the global map `api.sendgrid.com:443` (source email-worker), `api.stripe.com:443` (source payment-service) are 1-target groups: no grouping (< 4). `postgresql`/`redis` are `db`: never grouped.
- **Response shape (React Flow):** `{nodes:{id,type:'service'|'dependency'|'groupedResources',data:{id,label,isService,agentName?,spanType?,spanSubtype?,serviceAnomalyStats?,groupedConnections?,count?}}[]; edges:{id,source,target,data:{isBidirectional,resources[],sourceLabel,targetLabel,isGrouped?}}[]; nodesCount; tracesCount}`.
- **Direction:** always caller -> callee (parent span's service -> child span's service, or -> dependency). Messaging: producer -> broker node -> consumer.
- **ClickHouse:** pure post-processing of the DC-MAP-01 rows (TypeScript, move the code as is). Node id of a service = `ServiceName`; of a dependency = `'>'||dep`.
- **Edge cases:** self-edge dropped; 2 services calling each other => one bidirectional edge; kuery/env/service filters do not touch step 4/5 (they act only on trace sampling in DC-MAP-01).

### DC-MAP-03 Node popover: dependency node and edge

- **Feeds:** APM-DEPMAP-09 (node popover for dependency nodes; edge popover `Details for connection`; `Dependency Details` button).
- **Endpoint:** `GET /internal/apm/service-map/dependency?dependencies=<name>|<name>&dependencies=...&sourceServiceName=<caller>&environment&start&end[&offset]` (dependency node click: `dependencies=<label>`, no `sourceServiceName`; edge click: `sourceServiceName=<source service>`, `dependencies=<edge.resources[]>`; not called for grouped nodes, nor when the edge source is a messaging dependency). The KQL filter is deliberately not applied (UI shows `The KQL filter is not applied in the displayed stats.`).
- **Source:** metrics only (`service_destination` 1m): no fallback (fixture replay returned `{currentPeriod:{transactionStats:{}}, previousPeriod:{transactionStats:{}}}`).
- **Computation:** filter `[service_destination 1m, terms dest IN dependencies, (term service.name=sourceServiceName), range(start+shift,end+shift), envFilter]`. `latency_sum=sum(response_time.sum.us)`, `count=sum(response_time.count)`, `successful_or_failed=doc_count{outcome IN (failure,success)}`, `successful=doc_count{outcome=success}`. Total: `latency = latency_sum/count` (µs), `throughput = count/minutes`, `failedTransactionsRate = (sof - succ)/sof` (doc counts; `nullifyEmptyRedMetricPoints` for the series). `count==0` => `{failedTransactionsRate: undefined, transactionStats:{throughput: undefined, latency: undefined}}`. Timeseries: `date_histogram bucket(start,end,20,min 1s)` (24 h => 3600s verified); series points: latency `y = latency_sum` of the bucket (NOT divided by count, Kibana quirk), throughput `y = bucket.doc_count / minutes_of_whole_range` (metric doc count, whole range), failed rate per bucket as above. Implement the intended values in CH: per bucket `latency = sum(us)/count()`, `throughput = count()/(bucket_seconds/60)`, `failed = failures/total`.
- **Comparison:** `offset` => `previousPeriod` same shape with shifted range, x shifted back.
- **Response shape:** `{currentPeriod:{failedTransactionsRate?:{value:number|null;timeseries?:{x;y}[]}; transactionStats:{throughput?:{value;timeseries?}; latency?:{value;timeseries?}}}; previousPeriod: same|undefined}`. For a service node the older `cpuUsage/memoryUsage` blocks no longer exist in this route (see DC-MAP-04).
- **ClickHouse:** `SELECT sum(us)/count() lat, count()/{minutes} tpm, countIf(outcome='failure')/countIf(outcome IN ('success','failure')) err FROM exit WHERE dep IN {deps} AND ({source}='' OR ServiceName={source}) AND {envFilter}` + same grouped by bucket; env filter only (no kql).
- **Edge cases:** edge with empty `resources[]` uses payload metrics `edge.data.metrics` (`latencyMs, throughputPerMin, errorRate`) when present; this stack never provides them. Messaging edge: static text `No metrics available` (no request). Type/Subtype of a dependency node come from the node data (DC-MAP-02), `spanType == 'resource'` shows Type/Subtype only.

### DC-MAP-04 Node popover: service node

- **Feeds:** APM-DEPMAP-09 (service node click).
- **Endpoint:** none on `/service-map`. A service-node click opens the lazily loaded `ServiceFlyout` (service overview embedded; document-based charts, `preferDocumentBasedCharts:true`), filters = environment, range, transactionType, latencyAggregationType. Metrics shown: latency (avg), throughput, failed transaction rate, transactions table, infrastructure (CPU/memory), alerts count, SLOs. It reuses the service-overview contracts (reference the service-overview area contracts; not traced further: Unverified which internal calls the flyout issues). The old route `GET /internal/apm/service-map/service/{name}` no longer exists in 9.6 (only `service-map`, `service-map/dependency`, `service-map/service_badges`).
- **ClickHouse:** reuse service-overview queries for one service: latency avg `sum(us)/count()` over transactions, throughput `count()/minutes`, failed rate over transactions outcome, CPU/memory from `otel_metrics_gauge` (`process.cpu.utilization`/`system.memory...`, see infrastructure contract).
- **Edge cases:** no data message `No data for selected environment...`; KQL ignored in stats (info icon).

### DC-MAP-05 Service badges (alerts and SLOs on nodes)

- **Feeds:** APM-DEPMAP-09 (alert and SLO badges), APM-DEPMAP-09 filters (`Alert status`, `SLO status`).
- **Endpoint:** `POST /internal/apm/service-map/service_badges?start&end&environment&kuery` body `{serviceNames: JSON.stringify(string[])}`. `kuery` accepted and ignored.
- **Source:** alerts index (`.alerts-observability.apm.alerts*`, via `apmAlertsClient`) and SLO summary (`sloClient.getGroupedStats({type:'apm', environment, serviceNames, size})`); not span data.
- **Computation:** `names = unique(serviceNames)`; `size = min(names.length, 1000)`; empty list => `{alerts:[],slos:[]}`. Alerts: filter `kibana.alert.status=active`, `kibana.alert.time_range` overlaps `[start, badgesEnd]` (end extended to now when the picker end is in the past, `getAlertsBadgeEndMs`), `terms service.name IN names`, environment query (`also SLO alerts with env '*'`); terms `service.name` size `size` > `cardinality(kibana.alert.uuid)`. SLOs: per service worst status by priority `violated > degrading > noData > healthy` (first status with count>0) with count (`sloStatus`, `sloCount`; default `healthy/0`).
- **Response shape:** `{alerts:{serviceName:string;alertsCount:number}[]; slos:{serviceName:string;sloStatus:'violated'|'degrading'|'noData'|'healthy';sloCount:number}[]}`. Fixture: `{alerts:[],slos:[]}`.
- **ClickHouse:** not span-derived; depends on the alerts/SLO implementation (signals-alerts area). If those are not implemented, return empty arrays (map still works).
- **Edge cases:** failure to read alerts is swallowed (`apmAlertsClient` catch -> `[]`); page kuery and node popover kuery ignored.

---

### Shared helpers used (to merge into the shared section)

- `getBucketSize(start,end,numBuckets,minBucketSize)` / `calculateAuto.near` (DEP-01,03,04,05,07,09, MAP-03): numBuckets 8 (inventory sparklines), 20 (service dependencies, upstream, map popover), 50 (default, charts/operations), 100 (breakdown); min 60 s for metric-backed endpoints; 24 h => 1800 s at 50, 3600 s at 20.
- `calculateThroughputWithRange` = `count/((end-start)/60000)`.
- `getOffsetInMs` comparison: `shift = start - moment(start).subtract(offset)`, shifted range, x shifted forward.
- `environmentQuery` (ALL = none; NOT_DEFINED = missing; else term on `service.environment` OR `resource.attributes.deployment.environment.name`).
- `kqlQuery`, esQuery filter extraction (MAP-01), RUM agent exclusion list.
- Min-max impact normalisation (two variants: `latency*throughput` in DEP-01, `sum(span.duration.us)` in DEP-09).
- Outcome helper `event.outcome` (success/failure) and error-rate rules: count-weighted (DEP-03,07,09) vs doc-weighted (DEP-01 over rollup docs).
- Exit-span expression `{dest}`, span.type/subtype, parent/child join `ParentSpanId=SpanId` on `otel_traces`.
- `time_range_metadata` (`isUsingServiceDestinationMetrics`) flag: not needed in CH.
- Latency distribution log-step histogram (DEP-11) shared with transaction/failed-correlation contracts.
- ES `top_metrics` newest/earliest sample => ClickHouse `argMax/argMin`.
