## Data contracts — Service overview (AREA OVR)

Kibana 9.6.0 source read from the container (`@kbn/apm-plugin/server/routes/**`, `@kbn/apm-data-access-plugin`), plus live replays. Panels on `/app/apm/services/{svc}/overview` and the Transactions tab (`svc-transactions.json` repeats the same latency/throughput/error_rate/groups calls, so the contracts below cover both pages).

Conventions used in the SQL sketches (do not re-derive, see DC-SHARED (Global & inventory contracts) for the rules):
- `tx` = transaction event rows: `FROM otel_traces WHERE (ParentSpanId='' OR SpanKind IN ('SPAN_KIND_SERVER','SPAN_KIND_CONSUMER'))`.
- `{svc}` = `ServiceName = {service}`; `{env}` = environment filter (DC-SHARED environment filter); `{kql}` = translated kuery (DC-SHARED kuery filter); `{type}` = `transaction.type` expression from SPAN_SOURCE `= {transactionType}`.
- `dur_us = intDiv(Duration,1000)`; `is_fail` = `event.outcome='failure'` expression from SPAN_SOURCE; `is_ok` = outcome success.
- `{bucket}` = bucket seconds (DC-SHARED bucket size). Kibana buckets are `date_histogram fixed_interval` = epoch-aligned: `intDiv(toUnixTimestamp(Timestamp), {bucket}) * {bucket}`. All Kibana series use `extended_bounds=[start,end]` and `min_doc_count=0`, so every bucket in `[start,end]` exists: use `ORDER BY ts WITH FILL FROM .. TO .. STEP {bucket}` (or fill in JS).
- Range filter in Kibana is `@timestamp >= start AND <= end` (inclusive both ends, epoch ms). Use `Timestamp >= {start} AND Timestamp <= {end}`.
- Empty-bucket rule (all RED charts, `nullifyEmptyRedMetricPoints`): a bucket with `doc_count = 0` or a NaN/null value becomes `{x, y: null}` (not 0). This includes throughput: an empty bucket is `null`, not `0`.
- Rollup note: Kibana reads pre-aggregated 1m/10m/60m metrics docs. On ClickHouse the same numbers come from raw `otel_traces` (or a rollup table with count, sum, quantile state); results are identical for count/sum/avg, percentiles are approximate on both (HDR vs quantile sketch, see DC-SHARED percentiles). Rollup docs carry `_doc_count`; every `doc_count` below means "number of transactions", not number of rollup docs.
- Fixture caveat (probe only): the live ES now has the `*.1m` rollup data streams empty (downsampled into 10m/60m), so anything that Kibana pins to the 1m docs (instances table latency/throughput/error, annotations) returns empty live; the raw JSON `svc-overview.json` calls 21/25 show the same (only cpu/memory filled). Contracts below come from the source, not from those empty results.

---

### DC-OVR-01 Latency chart
- **Feeds:** APM-OVR-04 (Latency chart, Metric select avg/p95/p99), the comparison overlay. Also the Transactions tab latency chart (same call).
- **Endpoint:** `GET /internal/apm/services/{svc}/transactions/charts/latency`
  params: `environment` (`ENVIRONMENT_ALL`), `kuery`, `start`, `end`, `transactionType` (required in UI), `transactionName` (optional; Transactions tab detail only), `latencyAggregationType` = `avg|p95|p99` (default `avg`), `offset` (`1d`/`1w`, only when comparison on), `documentType`, `rollupInterval`, `bucketSizeInSeconds` (all three picked by the client, DC-SHARED rollup + bucket rules), `useDurationSummary` (bool).
  Observed 24 h: `documentType=serviceTransactionMetric, rollupInterval=10m, bucketSizeInSeconds=600, useDurationSummary=true`.
- **Source:** `service_transaction` rollup (10m here) when no `transactionName`; `transaction` rollup (1m/10m/60m) when filtering by transaction name; raw transaction events if no rollups. Rule: DC-SHARED rollup selection. ClickHouse: raw `otel_traces` tx rows, or a count/sum/quantile rollup.
- **Computation:**
  - Filter: `service.name`, range `[start-off, end-off]`, environment, kuery, `transaction.name` (if given), `transaction.type`.
  - Duration field choice (`getDurationFieldForTransactions`): rollup doc types use `transaction.duration.summary` when `useDurationSummary=true` else `transaction.duration.histogram`; raw events use `transaction.duration.us`. **The client sends `useDurationSummary=true` for `avg` and `false` for `p95/p99`** (the summary field is `aggregate_metric_double`, percentiles on it fail: verified, ES returned `unsupported_aggregation_on_downsampled_index` with `useDurationSummary=true&latencyAggregationType=p95`).
  - Per bucket: `latency = avg(field)` for avg; `percentiles(field, [95])` / `[99]` for p95/p99. `avg(summary)` = `sum(duration) / count` over the bucket (count-weighted, NOT average of averages).
  - `overallAvgDuration = avg(field)` over the whole range, `null` if falsy (`|| null`), always an average even when the selected type is p95/p99. For `avg`, the unit is µs.
  - Bucket `y` = null when bucket doc_count = 0 (see conventions).
- **Comparison:** same query with `[start-off, end-off]`, same `bucketSizeInSeconds`, where `offset` is parsed with moment duration: `shift = start - moment(start).subtract(offset)` (calendar-correct; 1d = 86 400 000 ms, 1w = 604 800 000 ms). Result x values re-based: `x' = x + (current[0].x - previous[0].x)`, i.e. aligned by position to the first current bucket. Previous period only computed when `offset` is present; otherwise `{latencyTimeseries: [], overallAvgDuration: null}`. The two queries run in parallel.
- **Response shape:**
```ts
type Latency = {
  currentPeriod:  { overallAvgDuration: number|null; latencyTimeseries: {x:number /*ms epoch*/; y:number|null /*µs*/}[] };
  previousPeriod: { overallAvgDuration: number|null; latencyTimeseries: {x:number; y:number|null}[] };  // x shifted to current
}
```
  (Server returns `{x,y}` only: `nullifyEmptyRedMetricPoints` drops `docCount`.)
- **ClickHouse:**
```sql
SELECT intDiv(toUnixTimestamp(Timestamp), {bucket}) * {bucket} * 1000 AS x,
       avg(intDiv(Duration,1000))                       AS y_avg,   -- avg
       quantile(0.95)(intDiv(Duration,1000))             AS y_p95,   -- p95 (use quantileTDigestMerge on a rollup)
       quantile(0.99)(intDiv(Duration,1000))             AS y_p99,
       count() AS n
FROM otel_traces
WHERE {tx} AND {svc} AND {type} AND {env} AND {kql} AND ({txName} IS NULL OR SpanName = {txName})
  AND Timestamp BETWEEN {start} AND {end}
GROUP BY x ORDER BY x WITH FILL FROM {start_ms} TO {end_ms} STEP {bucket}*1000;
-- y = if(n = 0, NULL, y_*). overallAvgDuration = avg(intDiv(Duration,1000)) over the range.
-- previous period: same query on [start-shift, end-shift], then add shift to x.
```
- **Edge cases:** no docs → `latencyTimeseries: [], overallAvgDuration: null` (aggregations absent); series entirely null buckets before rollups exist; `transactionType` missing → UI does not call (panels wait for DC-OVR-13). p99 can be much greater than p95 in sparse buckets (few docs).

---

### DC-OVR-02 Throughput chart
- **Feeds:** APM-OVR-05.
- **Endpoint:** `GET /internal/apm/services/{svc}/throughput` params: `environment, kuery, start, end, transactionType, transactionName?, offset?, documentType, rollupInterval, bucketSizeInSeconds` (observed `serviceTransactionMetric`, `10m`, `600`). (`transactionType` is optional in the server `termQuery`, the UI always sends it.)
- **Source:** `service_transaction` rollup (transaction rollup if a transaction name is set); raw tx rows on ClickHouse.
- **Computation:** filters as DC-OVR-01. Per bucket: `throughput = rate(unit=minute)` = `sum(_doc_count) / (bucketSeconds/60)`; verified live: bucket `doc_count 8`, 600 s bucket, `y = 0.8` tpm. Not scaled for partial first/last buckets. `y = null` when `doc_count = 0`.
- **Comparison:** as DC-OVR-01 (shifted range, `offsetPreviousPeriodCoordinates`).
- **Response shape:** `{ currentPeriod: {x:number; y:number|null}[]; previousPeriod: {x:number; y:number|null}[] }` (note: arrays directly, not wrapped; the UI computes `Throughput` in tpm).
- **ClickHouse:**
```sql
SELECT intDiv(toUnixTimestamp(Timestamp), {bucket}) * {bucket} * 1000 AS x,
       count() / ({bucket} / 60.0) AS y
FROM otel_traces WHERE {tx} AND {svc} AND {type} AND {env} AND {kql} AND ({txName} IS NULL OR SpanName={txName})
  AND Timestamp BETWEEN {start} AND {end}
GROUP BY x ORDER BY x WITH FILL ...;   -- empty bucket -> NULL (not 0)
```
- **Edge cases:** the latency/error charts share the same x grid; tooltip "tpm" is this `y` unchanged. The dashed comparison series uses shifted x.

---

### DC-OVR-03 Failed transaction rate chart
- **Feeds:** APM-OVR-06.
- **Endpoint:** `GET /internal/apm/services/{svc}/transactions/charts/error_rate` params as throughput (`transactionType` required, `transactionName` optional, `offset`, `documentType`, `rollupInterval`, `bucketSizeInSeconds`).
- **Source:** `service_transaction` rollup (observed 10m); the `transaction` rollup for a transaction name; ClickHouse raw tx rows.
- **Computation:** filters as DC-OVR-01 but `transaction.type IN (transactionType)`. Outcome counts depend on the doc type:
  - `serviceTransactionMetric`: `successful_or_failed = value_count(event.success_count)`, `successful = sum(event.success_count)`.
  - any other doc type (transaction metric / events): `successful_or_failed = count(event.outcome IN (failure, success))`, `successful = count(event.outcome = success)`.
  - `rate = (successful_or_failed - successful) / successful_or_failed`; `NaN` (0/0) becomes `null`.
  - `average` (the legend value "avg.") = the same formula over the whole range, **not** the mean of the buckets.
  - Server transactions with HTTP 4xx are not failures: encoded in `event.outcome` (SPAN_SOURCE), no extra filter. Transactions with unknown outcome are excluded from both counts (denominator = success + failure only).
- **Comparison:** shifted range and `offsetPreviousPeriodCoordinates`; previous `average` returned.
- **Response shape:**
```ts
{ currentPeriod:  { timeseries: {x:number; y:number|null /*0..1*/}[]; average: number|null },
  previousPeriod: { timeseries: {x:number; y:number|null}[];          average: number|null } }
```
  (`average` observed `0.00828` current, `0` previous.) UI multiplies by 100.
- **ClickHouse:**
```sql
SELECT intDiv(toUnixTimestamp(Timestamp),{bucket})*{bucket}*1000 AS x,
       countIf(is_fail) / countIf(is_fail OR is_ok) AS y          -- NULL if denominator 0 (use nullIf)
FROM otel_traces WHERE {tx} AND {svc} AND {type} AND {env} AND {kql} AND Timestamp BETWEEN {start} AND {end}
GROUP BY x ORDER BY x WITH FILL ...;
-- average: same expression without GROUP BY.
```
- **Edge cases:** bucket with only unknown outcomes → null. Average null when no outcomes.

---

### DC-OVR-04 Transactions table, main rows
- **Feeds:** APM-OVR-08 (Transactions table on Overview; the Transactions tab table is the same two calls).
- **Endpoint:** `GET /internal/apm/services/{svc}/transactions/groups/main_statistics` params: `environment, kuery, start, end, transactionType, latencyAggregationType (avg|p95|p99), useDurationSummary (true for avg, false for percentiles), documentType, rollupInterval, searchQuery (wildcard on transaction.name, "" in UI)`. Observed 24 h: `transactionMetric`, `60m`, `useDurationSummary=true`.
- **Source:** `transaction` rollup, interval chosen by DC-SHARED (60m for a 24 h range here). ClickHouse: raw tx rows.
- **Computation:**
  - Filter: `service.name`, `(transaction.name = '_other' OR transaction.type = {type})`, range, environment, kuery, `wildcard(transaction.name, searchQuery)` case-insensitive (`*q*` style; empty = match all).
  - `GROUP BY transaction.name`, ES `terms size=1000 order _count desc` (`MAX_NUMBER_OF_TX_GROUPS = 1000`). `maxCountExceeded = sum_other_doc_count > 0`.
  - Row fields:
    - `latency` = avg of duration field (summary for avg, histogram percentile for p95/p99; duration field chosen as DC-OVR-01) -> µs.
    - `throughput = count / ((end-start)/60000)` (tpm over the **whole range**: `calculateThroughputWithRange`, `count` = bucket doc_count = number of transactions).
    - `errorRate = (sf - s) / sf` where `sf` = count with outcome in (failure,success), `s` = count success (doc-type independent form from DC-OVR-03, transaction rollups use the filter form).
    - **`impact = 100 * sum(duration of the group) / sum(duration of all matched docs)`** (percentage share of total duration, using the same duration field; `0` when total = 0). This is NOT min-max normalised, rows sum to ~100: observed 97.59 + 1.45 + 0.96. (This corrects spec text "normalised latency x throughput".) Total includes the `_other` overflow group docs.
    - `alertsCount` = active alerts count per `transaction.name` (see below), default 0.
  - `transactionOverflowCount = sum(transaction.aggregation.overflow_count)` (only >0 when Kibana's APM-server aggregation overflowed; OTel/ClickHouse: always 0 unless a cardinality cap is added).
  - Alerts merge: second ES query on the alerts index: `kibana.alert.status = active`, `kibana.alert.time_range` overlaps `[start, max(end, now)]` (past end extended to now), `service.name`, `transaction.type`, environment, wildcard `transaction.name`; `terms transaction.name size 1000` ordered by `cardinality(kibana.alert.uuid)`. Output `hasActiveAlerts = any alertsCount > 0`.
  - No sorting or top-N server side: UI sorts client side (default Impact desc), pages by 5, filters by search box client side.
- **Comparison:** none in this call (comparison sparklines come from DC-OVR-05).
- **Response shape:**
```ts
{ transactionGroups: { name: string; latency: number|null /*µs*/; throughput: number /*tpm*/; errorRate: number|null /*0..1*/;
                       impact: number /*0..100*/; alertsCount: number; transactionType: string }[];
  maxCountExceeded: boolean; transactionOverflowCount: number; hasActiveAlerts: boolean }
```
- **ClickHouse:**
```sql
SELECT SpanName AS name,
  avg(dur_us)                         AS latency,        -- p95: quantile(0.95)(dur_us)
  count() / ({end_ms}-{start_ms})*60000 AS throughput,   -- = count / minutes in range
  countIf(is_fail) / nullIf(countIf(is_fail OR is_ok),0) AS errorRate,
  100 * sum(dur_us) / (SELECT sum(dur_us) FROM <same filter without GROUP BY>) AS impact
FROM otel_traces WHERE {tx} AND {svc} AND {type} AND {env} AND {kql}
  AND ({search} = '' OR positionCaseInsensitive(SpanName, {search}) > 0) AND Timestamp BETWEEN {start} AND {end}
GROUP BY SpanName ORDER BY count() DESC LIMIT 1000;
```
- **Edge cases:** empty -> `transactionGroups: []`. Names beyond 1000 groups are lost (`maxCountExceeded`). `impact` computed over all groups including those beyond what is displayed. For p95/p99 the `impact` total uses the histogram `sum` (identical value, same share).

---

### DC-OVR-05 Transactions table, sparklines
- **Feeds:** APM-OVR-08 (latency / throughput / failed rate sparklines + dashed comparison).
- **Endpoint:** `GET /internal/apm/services/{svc}/transactions/groups/detailed_statistics` params: `environment, kuery, start, end, transactionType, transactionNames` (JSON array string of the visible page rows, <= 5), `latencyAggregationType, useDurationSummary, documentType, rollupInterval, bucketSizeInSeconds` (observed `3600` with `60m` rollup), `offset?`. Called for the visible page only.
- **Source:** same as DC-OVR-04.
- **Computation:** filter as DC-OVR-04 but `transaction.type = {type}` (no `_other` clause), `terms transaction.name include=transactionNames size=len(names)`. Per group and bucket:
  - `latency` per DC-OVR-01 rules;
  - **`throughput.y = doc_count of the bucket` (transactions per bucket, NOT per minute; observed `54` per 3600 s bucket, i.e. 0.9 tpm). The UI converts**: Unverified: the client divides by bucket minutes before drawing. Contract: return raw count per bucket;
  - `errorRate` per DC-OVR-03 form (`calculateFailedTransactionRate` on the bucket);
  - all three through `nullifyEmptyRedMetricPoints`;
  - `impact` = same share formula as DC-OVR-04 (group sum / total sum within this filtered query, where the total is limited to the filtered range/type, not the `_other` clause).
- **Comparison:** `offset` -> second query on shifted range; previous series x re-based to the **first current group's** first series (`firstCurrentPeriod = currentPeriod[0]`), so alignment is by position using one reference series.
- **Response shape:**
```ts
{ currentPeriod:  Record<string /*transaction name*/, {transactionName:string; latency:{x:number;y:number|null}[];
                       throughput:{x:number;y:number|null}[]; errorRate:{x:number;y:number|null}[]; impact:number}>;
  previousPeriod: Record<string, same> }
```
- **ClickHouse:** DC-OVR-04 query with `AND SpanName IN {names}` and `GROUP BY SpanName, bucket` (`count() AS throughput_count`) + `WITH FILL`. Empty bucket => null for all three series.
- **Edge cases:** a requested name with no docs in range is absent from `currentPeriod`. Search box does not refetch main rows.

---

### DC-OVR-06 Top N instances table + bubble chart: main rows
- **Feeds:** APM-OVR-11 (table columns latency, throughput, failed rate, CPU, memory; bubble chart uses latency x throughput of the same rows; `Top N instances` title = row count).
- **Endpoint:** `GET /internal/apm/services/{svc}/service_overview_instances/main_statistics` params: `environment, kuery, latencyAggregationType, start, end, transactionType, offset?, sortField (serviceNodeName|latency|throughput|errorRate|cpuUsage|memoryUsage), sortDirection (asc|desc)`. No documentType/rollupInterval params: **always the legacy 1m `transaction` metric docs** (`processor.event=metric`, `transaction.duration.histogram` exists, not 10m/60m interval, not `service_transaction`), or raw transaction events when `searchAggregatedTransactions=false` (config `auto`: true if any metric doc with `transaction.duration.histogram` in range matching kuery). Therefore on ClickHouse read raw tx rows (no rollup choice).
- **Computation (two queries then a JS merge):**
  1. Transaction stats, `terms service.node.name missing='_service_node_name_missing_' size=1000` over docs: `service.name`, `transaction.type`, range, environment, kuery. Per node: `latency = avg(transaction.duration.histogram)` (avg) or `percentiles` p95/p99 on the histogram (**always histogram field, never the summary**); `errorRate = count(event.outcome=failure) / doc_count` (denominator = ALL docs incl. unknown outcome; differs from DC-OVR-03); `throughput = doc_count / ((end-start)/60000)` tpm.
  2. System metrics (`processor.event=metric` filter skipped, OTel metrics indices too), filter `service.name`, range, environment, kuery, `service.node.name IN` the nodes from (1) (when (1) is non-empty), and at least one CPU/memory metric present. Per node avg of each candidate; chosen by preference (first candidate that is non-null; if none, the last one):
     - CPU: `system.cpu.utilization` > `process.runtime.jvm.system.cpu.utilization` > `process.runtime.jvm.cpu.utilization` > `jvm.cpu.recent_utilization` > `metrics.jvm.cpu.recent_utilization` > `system.process.cpu.total.norm.pct`. (Fixture uses `system.cpu.utilization`.) Values 0..1.
     - Memory: `system.memory.utilization` > JVM heap `process.runtime.jvm.memory.usage / .limit` (label `type=heap`; null if limit <= 0) > stable `jvm.memory.used / jvm.memory.limit` (`jvm.memory.type=heap`) > cgroup `usage.bytes / (limit unless 0 or 9223372036854771712 else system.memory.total)` > system `1 - actual.free / total`. (Fixture uses `system.memory.utilization`.)
  3. JS: `stats = tx.length ? tx.map(i => ({...i, ...sys[i.serviceNodeName]})) : sysStats`; `orderBy(stats, sortField, sortDirection).slice(0, 100)`. So: instances with metrics but no transactions are dropped when any tx stats exist; if no tx stats exist at all (e.g. KQL excludes everything) the table lists system-metric-only rows with no latency/throughput/errorRate. Top-N cap 100. lodash order: Unverified null placement (null/undefined are placed last for asc).
- **Comparison:** same function again with `offset` (range shifted, node set recomputed for that period); returned as `previousPeriod` list. UI matches by `serviceNodeName`.
- **Response shape:**
```ts
type InstanceMain = { serviceNodeName: string; latency?: number|null /*µs*/; throughput?: number /*tpm*/;
                      errorRate?: number|null /*0..1*/; cpuUsage?: number|null; memoryUsage?: number|null };
{ currentPeriod: InstanceMain[]; previousPeriod: InstanceMain[] }   // previousPeriod absent/[] without offset
```
- **ClickHouse:**
```sql
-- transactions
SELECT {nodeExpr} AS serviceNodeName,           -- ResourceAttributes['service.instance.id'] else ['host.name'], empty -> '_service_node_name_missing_'
       avg(dur_us) AS latency, count()/{range_minutes} AS throughput, countIf(is_fail)/count() AS errorRate
FROM otel_traces WHERE {tx} AND {svc} AND {type} AND {env} AND {kql} AND Timestamp BETWEEN {start} AND {end}
GROUP BY serviceNodeName LIMIT 1000;
-- system metrics (per node, first available metric wins)
SELECT {nodeExpr_metrics} AS serviceNodeName,
  avgIf(Value, MetricName='system.cpu.utilization') AS cpu_otel, avgIf(Value, MetricName='jvm.cpu.recent_utilization') AS cpu_jvm, ...,
  avgIf(Value, MetricName='system.memory.utilization') AS mem_sys, ...
FROM otel_metrics_gauge WHERE ServiceName={svc} AND TimeUnix BETWEEN {start} AND {end} AND {env_on_ResourceAttributes}
GROUP BY serviceNodeName;
-- join in app/SQL; ORDER BY {sortField} {dir} LIMIT 100
```
  Metrics rows need the same node expression from `ResourceAttributes` (`service.instance.id`, fallback `host.name`). KQL on metric docs is applied to metric attributes (Kibana applies the same kuery string to both indices; fields absent from one index simply do not match).
- **Edge cases:** empty -> `[]` ("No instances found", "Top 0 instances"). Node without id -> key `_service_node_name_missing_`. `kuery` here filters rollup docs, so only fields indexed on rollup docs filter (service.version, service.node.name, host.name, container.id, kubernetes.pod.name, cloud.*, transaction.name, transaction.type, service.environment ...); on ClickHouse any attribute works. Bubble chart plots `throughput` (x) vs `latency` (y), one dot per row.

---

### DC-OVR-07 Instances table sparklines
- **Feeds:** APM-OVR-11 sparklines (latency, throughput, failed rate, CPU, memory) with comparison.
- **Endpoint:** `GET /internal/apm/services/{svc}/service_overview_instances/detailed_statistics` params: `environment, kuery, latencyAggregationType, start, end, numBuckets=20, transactionType, serviceNodeIds` (JSON array of the visible rows' `serviceNodeName`), `offset?`.
- **Source:** as DC-OVR-06 (1m transaction docs; metrics docs).
- **Computation:** two parallel queries, joined by `serviceNodeName`:
  - Transactions: bucket = `getBucketSizeForAggregatedTransactions(numBuckets=20, minBucketSize=60 s when aggregated)`, i.e. `max(calculateAuto.near(20, rangeDuration), 60)` seconds (DC-SHARED bucket size algorithm; 24 h -> 3600 s observed). Per node and bucket: `latency` (avg/pXX of histogram), `throughput = doc_count / (bucketSeconds/60)` tpm, `errorRate = failures / doc_count` (`null` if doc_count = 0), each through `nullifyEmptyRedMetricPoints`. Filter includes `terms service.node.name IN serviceNodeIds`, `terms include=serviceNodeIds`.
  - Metrics: bucket = `getBucketSize(numBuckets=20)` without the 60 s floor; per node and bucket `avg` of the chosen candidate (same preference chain as DC-OVR-06, chosen on the series being non-all-null); `{x, y}` where `y` may be `null`.
  - Without a transaction row for a node the node still appears with only cpu/memory.
- **Comparison:** `offset` -> same function on shifted range; `offsetPreviousPeriodCoordinates` for each of the five series uses the **first current node's** series as the x reference (all nodes assumed same grid).
- **Response shape:**
```ts
type Pt = {x:number; y:number|null};
type InstanceDetail = { serviceNodeName:string; latency?:Pt[]; throughput?:Pt[]; errorRate?:Pt[]; cpuUsage?:Pt[]; memoryUsage?:Pt[] };
{ currentPeriod: Record<string, InstanceDetail>; previousPeriod: Record<string, InstanceDetail> }
```
- **ClickHouse:** DC-OVR-06 queries with `AND nodeExpr IN {ids}` and an extra `GROUP BY ..., bucket` + `WITH FILL`. Chart-sized `{bucket}` per above.
- **Edge cases:** missing node in `serviceNodeIds` -> absent. Not-visible rows do not trigger a call.

---

### DC-OVR-08 Instance row actions and expanded details
- **Feeds:** APM-OVR-11 (the ⋮ menu and the expand row: Service / Container / Cloud accordions).
- **Endpoint:** `GET /internal/apm/services/{svc}/service_overview_instances/details/{serviceNodeName}?start&end` (no environment, kuery, comparison).
- **Source:** document samples (first doc), no aggregation: three `size=1, terminate_after=1` queries in parallel then lodash `merge`, precedence (later wins) `transaction metric sample < transaction event sample < application metric sample (metricset.name=app)`. Filter for all: `service.name`, `service.node.name = node`, range.
- **Computation:** fields fetched: `@timestamp, service.name, agent.name`, `service.environment`, `service.node.name, service.version, service.runtime.name, service.runtime.version`, `cloud.availability_zone, cloud.instance.id, cloud.instance.name, cloud.machine.type, cloud.provider`, `container.id, host.name, kubernetes.pod.uid, kubernetes.pod.name`, `kubernetes.container.name, kubernetes.namespace, kubernetes.replicaset.name, kubernetes.deployment.name`. If `container.id` is present, a second query on the infra metrics indices (`metrics-*`/`logs-*` infra): `container.id = id`, range, should-exists on kubernetes/container image fields, `size 1`, merged on top: `kubernetes.{pod.name,pod.uid,deployment.name,replicaset.name,namespace,container.name,container.id}` (empty keys come back as `{}` or undefined).
  UI shows: Service (`service.node.name, service.version, service.runtime.name`), Container (`container.id, host.name, kubernetes.pod.name, kubernetes.namespace`), Cloud (`cloud.provider`, region/zone only if present). The row menu uses `container.id` to enable "Container logs/metrics" and links to Logs/Infra locators (not data).
- **Response shape (observed):**
```ts
{ '@timestamp': string; agent: {name:string}; service: {environment?:string; name:string; version?:string; runtime?:{name?:string;version?:string}; node:{name:string}};
  container?: {id?:string}; kubernetes?: {namespace?:string; pod?:{name?:string;uid?:string}; deployment?:{name?:string}; replicaset?:{name?:string}; container?:{name?:string;id?:string}};
  host?: {name?:string}; cloud?: {provider?:string; availability_zone?:string; instance?:{id?:string;name?:string}; machine?:{type?:string}} }
```
- **ClickHouse:**
```sql
SELECT Timestamp, ResourceAttributes FROM otel_traces
WHERE ServiceName={svc} AND {nodeExpr} = {node} AND Timestamp BETWEEN {start} AND {end}
ORDER BY Timestamp DESC LIMIT 1;           -- plus latest row from otel_metrics_gauge for the same node (higher precedence for non-null keys)
-- map: service.version=ResourceAttributes['service.version'], host.name, k8s.pod.name, k8s.namespace.name, container.id, cloud.provider ...
```
- **Edge cases:** an empty first attempt after page load was seen (toast "Error while fetching resource", popover empty): treat a 404/empty as "no details"; do not block the row. `agent.name` mapped per SPAN_SOURCE (`opentelemetry/<language>`).

---

### DC-OVR-09 Deployment annotations (Latency chart markers)
- **Feeds:** APM-ANN-01, APM-ANN-02 (read side).
- **Endpoint:** `GET /api/apm/services/{svc}/annotation/search?environment&start&end` (public API, no kuery).
- **Source:** Derived: **1m `transaction` metric docs** (`processor.event=metric`, `transaction.duration.histogram` exists, interval not 10m/60m, not `service_transaction`) if `searchAggregatedTransactions` (config auto: any such doc in range, no kuery) else raw transaction events. ClickHouse: raw tx rows. Stored: the Observability annotations index (`annotation.type = deployment`, `tags = apm`), only exists with gold/trial licence.
- **Computation:**
  1. Stored first: `search size 50` on the annotations index: `annotation.type=deployment AND tags=apm AND service.name={svc} AND @timestamp in [start,end] AND environment filter`. Each hit -> `{type:'version', id:_id, '@timestamp': epoch ms, text: hit.message}`. `index_not_found` / security exception -> `[]`. **If any stored annotation exists, ONLY stored ones are returned and derived ones are discarded** (live: 1 stored "spec- test annotation" at 2026-12-14T07:00Z masks the derived 2.1.0/2.2.0 markers). Stored annotation POST `{ '@timestamp', service:{version, environment?}, message?, tags? }` -> doc with `message = body.message ?? service.version`... precisely `{message: version, ...body}` so a body `message` overrides; requires apm + apm_write.
  2. Derived (only when no stored): `terms service.version` (default size 10) on docs with `service.name`, environment, range -> versions. If `versions.length <= 1` -> `[]`. For each version: one query for the **first doc ever** of that version: same filters (service, doc-type filter, environment) **without any time range** `sort @timestamp asc size 1`; `firstSeen = that timestamp`; keep only if `start <= firstSeen <= end` (so a version that existed before the window yields no marker, even if it appears in range). Marker `{type:'version', id: version, '@timestamp': firstSeen, text: version}`. Order = terms order (doc count desc), not time order.
- **Response shape:** `{ annotations: { type:'version'; id:string; '@timestamp':number; text:string }[] }`
- **ClickHouse:**
```sql
-- versions in range
SELECT DISTINCT ResourceAttributes['service.version'] AS v FROM otel_traces
WHERE {tx} AND {svc} AND {env} AND Timestamp BETWEEN {start} AND {end} AND v != '' LIMIT 10;   -- ES terms default size 10, doc_count desc
-- if count(v) <= 1 return []
-- first seen per version (no time bound), then keep those inside [start, end]
SELECT v, min(Timestamp) AS first_seen FROM otel_traces WHERE {tx} AND {svc} AND {env} AND v IN {versions} GROUP BY v HAVING first_seen BETWEEN {start} AND {end};
-- stored: SELECT id, ts, message FROM apm_annotations WHERE service=... LIMIT 50   (new table, not in OTel)
```
  Unverified: whether docs lacking `service.version` count (they are ignored by `terms`).
- **Edge cases:** one version in range -> `[]`; spec note that `first seen` follows the 1m rollups (fixture). Marker outside plot domain is not drawn (UI). Stored annotations carry the free-text `message` as tooltip; with env filter `Not defined` handling per DC-SHARED environment.

---

### DC-OVR-10 Service agent (header language)
- **Feeds:** APM-OVR-01 (agent name drives badge icon; runtime name drives "Runtime name" row).
- **Endpoint:** `GET /internal/apm/services/{svc}/agent?environment&start&end`
- **Source:** latest document across transactions, errors and metrics (`logs-apm*`, `traces-apm*`, `metrics-apm*`, otel indices). ClickHouse: latest `otel_traces` row.
- **Computation:** filter `service.name`, range, environment, and `exists(agent.name) OR exists(telemetry.sdk.name) OR exists(telemetry.sdk.language)`; `should` (score boost, not filter) on `service.runtime.name`, `cloud.provider`, `cloud.service.name`; `sort @timestamp desc, _score desc`, `size 1`. Plus `terms telemetry.sdk.name`, `terms telemetry.sdk.language` aggs (only used when the hit is not from a classic APM agent). `agentName = getAgentName(agent.name, telemetrySdkLanguage, telemetrySdkName)`: for OTel: `opentelemetry/<language>` (e.g. `opentelemetry/java`, `opentelemetry/nodejs`; SPAN_SOURCE). `runtimeVersion = service.runtime.version ?? process.runtime.version`. `serverlessType` from cloud provider/service (aws lambda etc.).
- **Response shape:** `{ agentName?: string; telemetrySdkName?: string; telemetrySdkLanguage?: string; runtimeName?: string; runtimeVersion?: string; serverlessType?: string }` (observed `{agentName:"opentelemetry/java", runtimeName:"OpenJDK Runtime Environment"}`).
- **ClickHouse:**
```sql
SELECT 'opentelemetry/' || ResourceAttributes['telemetry.sdk.language'] AS agentName,
       ResourceAttributes['telemetry.sdk.name'] AS telemetrySdkName, ResourceAttributes['telemetry.sdk.language'] AS telemetrySdkLanguage,
       ResourceAttributes['process.runtime.description'] /* or service runtime name */ AS runtimeName, ResourceAttributes['process.runtime.version'] AS runtimeVersion
FROM otel_traces WHERE ServiceName={svc} AND {env} AND Timestamp BETWEEN {start} AND {end}
  AND ResourceAttributes['telemetry.sdk.language'] != '' ORDER BY Timestamp DESC LIMIT 1;
```
  Unverified: the exact OTel resource attribute that produced `service.runtime.name = "OpenJDK Runtime Environment"` (OTel `process.runtime.description` or `process.runtime.name`); check in the transform.
- **Edge cases:** no docs -> `{}` (UI hides badges). Note: Overview page header also uses DC-OVR-11; this endpoint is used by tab visibility and the Metrics tab. Spec's "version" row comes from DC-OVR-12 `service.versions[0]`.

---

### DC-OVR-11 Service metadata icons (header badges)
- **Feeds:** APM-OVR-01 (badges: language, OpenTelemetry, container type, cloud provider, `+N` collapse).
- **Endpoint:** `GET /internal/apm/services/{svc}/metadata/icons?start&end&environment`
- **Source:** one sample doc from (transaction or 1m transaction metric per `searchAggregatedTransactions`) + error + metric events. ClickHouse: one recent `otel_traces` row (and optionally a metric row).
- **Computation:** filter `service.name`, range, environment; `should` exists on `container.id, kubernetes.pod.name, cloud.provider, host.os.platform, agent.name, agent.version, service.framework.name, labels.telemetry_auto_version` (relevance only, not required); `size 1` (order = relevance, i.e. a doc having the most of those fields). Fields read: `cloud.provider, container.id, agent.name, cloud.service.name, telemetry.sdk.name, telemetry.sdk.language, kubernetes.*`.
  - `agentName = getAgentName(agent.name, telemetry.sdk.language, telemetry.sdk.name)` (`opentelemetry/<lang>`).
  - `containerType = 'Kubernetes' if any kubernetes.* field exists; else 'Docker' if container.id exists; else undefined`.
  - `cloudProvider = cloud.provider`; `serverlessType` from provider + `cloud.service.name` (lambda/azure function).
- **Response shape:** `{ agentName?: string; containerType?: 'Kubernetes'|'Docker'; cloudProvider?: string; serverlessType?: string }`
- **ClickHouse:** pick the row with the most non-empty of these ResourceAttributes keys: `container.id`, `k8s.pod.name` (-> Kubernetes), `cloud.provider`, `telemetry.sdk.language`; if no docs, all undefined.
- **Edge cases:** no doc in range -> all undefined (no badges). With `environment` filter the badges may change.

---

### DC-OVR-12 Service metadata details (badge popovers)
- **Feeds:** APM-OVR-01 popovers (Service, OpenTelemetry, Kubernetes, cloud).
- **Endpoint:** `GET /internal/apm/services/{svc}/metadata/details?start&end&environment` (replayed; the page loads it on first popover open, not in the captured page loads).
- **Source:** transaction + error + metric events (one top hit + aggregations). ClickHouse: raw tx rows and (for the node count) the instance expression.
- **Computation:** filter `service.name`, environment, range; `size 1` sorted `_score desc, @timestamp desc` (same `should` as DC-OVR-11) with `fields: ['*']`; aggregations: `terms service.version size 10 order _key desc` (versions list: newest string key first, lexicographic), `terms cloud.availability_zone 10`, `terms container.id 10`, `terms cloud.region 10`, `terms cloud.service.name 1`, `terms cloud.machine.type 10`, `terms faas.trigger.type 10`, `terms faas.id 10`, `cardinality service.node.name`. From the hit: agent (name via `getAgentName`, version `agent.version ?? telemetry.sdk.version`), `service.runtime.{name,version}` (object only when either present), `service.framework.name` (OTel scope name, e.g. `shop-gen`), `host.os.platform`, `host.architecture`.
  - `opentelemetry` block only if agent is an OTel agent: `language = agentName.split('/')[1]`, `sdkVersion = agent.version`, `autoVersion = labels.telemetry_auto_version`.
  - `container` block when any of `host.os.platform`, kubernetes, `totalNumberInstances`, container exist: `{type: kubernetes ? 'Kubernetes':'Docker', os, totalNumberInstances = cardinality(service.node.name), ids = container ids}`.
  - `kubernetes` block (observed): `{deployments:[], replicasets:[], namespaces:['shop','shop-staging'], containerImages:[]}` from the infra metrics sample for the container ids.
  - `serverless` only when faas trigger types exist; `cloud` block only when `cloud.service.name` is present (so AWS without service name shows no cloud rows, matching spec "title only").
- **Response shape (observed):**
```ts
{ service?: { versions: string[]; runtime?: {name?:string; version?:string}; framework?: string; agent: {name?:string; version?:string} };
  opentelemetry?: { language?: string; sdkVersion?: string; autoVersion?: string };
  container?: { type: 'Kubernetes'|'Docker'; os?: string; totalNumberInstances?: number; ids?: string[] };
  kubernetes?: { deployments: string[]; replicasets: string[]; namespaces: string[]; containerImages: string[] };
  serverless?: {...}; cloud?: { provider?: string; serviceName: string; availabilityZones?: string[]; regions?: string[]; machineTypes?: string[] } }
```
- **ClickHouse:**
```sql
SELECT groupUniqArray(10)(ResourceAttributes['service.version']) AS versions,   -- ES order: key desc
       uniqExact({nodeExpr}) AS totalNumberInstances,
       groupUniqArray(10)(ResourceAttributes['container.id']) AS containerIds,
       groupUniqArray(10)(ResourceAttributes['cloud.availability_zone']) AS zones, groupUniqArray(10)(ResourceAttributes['cloud.region']) AS regions
FROM otel_traces WHERE ServiceName={svc} AND {env} AND Timestamp BETWEEN {start} AND {end};
-- plus one latest row for agent/runtime/framework (ScopeName = framework name)
```
- **Edge cases:** the popover "Service version" row displays `versions[0]` (newest by string desc sort, so "2.2.0" > "2.1.0" but "10.0.0" < "9.0.0": Kibana quirk to keep or fix). No docs -> `{service: undefined, container: undefined, cloud: undefined}`.

---

### DC-OVR-13 Transaction types select
- **Feeds:** APM-OVR-03 (Transaction type select), APM-OVR-13 (nothing renders before it returns).
- **Endpoint:** `GET /internal/apm/services/{svc}/transaction_types?start&end&documentType&rollupInterval` (observed `transactionMetric`, `10m`).
- **Source:** `transaction` rollup (interval by DC-SHARED); ClickHouse: raw tx rows.
- **Computation:** filter `service.name`, range only (no environment, no kuery). `terms transaction.type size 100`, order by doc count desc; remove `'page-exit'`. UI defaults to the first item (URL `transactionType` kept if still present).
- **Response shape:** `{ transactionTypes: string[] }`
- **ClickHouse:** `SELECT {typeExpr} AS t, count() c FROM otel_traces WHERE {tx} AND {svc} AND Timestamp BETWEEN {start} AND {end} GROUP BY t ORDER BY c DESC LIMIT 100` then drop `'page-exit'` (never produced by OTel mapping: types are `request|messaging|unknown`).
- **Edge cases:** empty -> select disabled "No transaction type available" and no panels. Note: ignoring environment means a type can be offered that has no data in the selected environment.

---

### DC-OVR-14 Alerts count (service header Alerts badge / tab)
- **Feeds:** APM-OVR-01 (Alerts menu), Alerts tab badge. Not a metrics query.
- **Endpoint:** `GET /internal/apm/services/{svc}/alerts_count?start&end&environment`
- **Source:** Kibana alerts index (`.alerts-observability.apm.alerts*`), not traces. ClickHouse design: depends on the alert store chosen (signals-alerts area); reference that contract.
- **Computation:** `kibana.alert.status = active`, `kibana.alert.time_range` overlaps `[start, max(end, now)]` (end in the past is extended to now: "currently active"), `service.name = svc`, environment filter that for a specific environment also includes SLO burn-rate alerts with `service.environment = '*'` or missing; **no kuery**. `terms service.name` with `cardinality(kibana.alert.uuid)` as `alertsCount`.
- **Response shape:** `{ serviceName: string; alertsCount: number }` (zero-filled when none).
- **ClickHouse:** n/a (alerts storage). Contract: count distinct active alert ids for the service/env.
- **Edge cases:** no alert -> `{serviceName, alertsCount: 0}`.

---

### DC-OVR-15 SLOs (note only)
- **Feeds:** APM-OVR-01 / APM-OVR-03 (`No SLOs` badge, SLO callout, SLO menu).
- **Endpoint:** `GET /internal/apm/services/{svc}/slos?environment&page=0&perPage=1&statusFilters?&kqlQuery?`
- **Computation:** proxies Kibana's SLO API (`findSlos`, sorted by status desc) with filters: `service.name = svc` OR `slo.groupings.service.name = svc`, `slo.indicator.type IN [APM latency, APM availability]`, and for a non-ALL environment `service.environment IN [env, '*', missing]`. Also grouped stats for `statusCounts` and active SLO burn-rate alerts. Without an SLO client returns an empty result.
- **Response shape (observed):** `{ results: []; total: 0; page: 0; perPage: 1; activeAlerts: {}; statusCounts: {violated:0, degrading:0, healthy:0, noData:0} }`.
- **ClickHouse:** out of scope for the data layer (SLO definitions live in Kibana saved objects). The replacement can return the constant empty shape and hide the badge/callout; the callout is shown when `total = 0`.

---

### DC-OVR-16 Dependencies table (Overview)
- **Feeds:** APM-OVR-10.
- **Endpoint:** `GET /internal/apm/services/{svc}/dependencies?start&end&environment&numBuckets=20&offset=1d` (**no kuery**; table is not filtered by the KQL bar).
- **Contract:** defined in the dependencies area (service dependencies overview, DC-SHARED impact formula for the Impact bar). Overview-specific facts only: the table shows all rows (page size 5), default sort impact desc, dependency sort alphabetical on name, `numBuckets=20` sparklines with the comparison series, link target is a service overview when the destination resolves to a service. Do not re-derive here.

---

### Shared helpers used (to merge into the shared section)
- Bucket size: `calculateAuto.near(numBuckets, duration)` with min 1 s; `getBucketSizeForAggregatedTransactions` adds a 60 s floor when aggregated; charts send `bucketSizeInSeconds` from the client (600 s for 24 h), instance sparklines use `numBuckets=20` (3600 s for 24 h) (DC-OVR-01/02/03/07).
- Rollup selection `documentType`/`rollupInterval` (serviceTransactionMetric 10m for charts, transactionMetric 60m for tables, 1m legacy for instances/annotations) and `searchAggregatedTransactions` auto rule.
- Environment filter (`ENVIRONMENT_ALL`, `Not defined`; matches both `service.environment` and `resource.attributes.deployment.environment.name`) and the kuery filter (applied to rollup docs).
- Comparison: `getOffsetInMs` (calendar-correct subtract), `offsetPreviousPeriodCoordinates` (position alignment to the first current series' first x), `previousPeriod` omitted without `offset`; `comparisonEnabled`/1d to 1w auto-switch is client-only.
- `nullifyEmptyRedMetricPoints` (empty bucket = null), `extended_bounds` bucket fill, inclusive `lte end` range.
- Latency aggregation: `avg` on `transaction.duration.summary` (count-weighted), percentiles on `transaction.duration.histogram`, client sends `useDurationSummary=false` for percentiles.
- Failed transaction rate (`calculateFailedTransactionRate`, success_count vs outcome filters) and the instances variant `failures/doc_count`.
- Throughput: `count / minutes` (range) vs `count / bucketMinutes` (bucket) vs raw count per bucket (txn detailed stats).
- Impact: `100 * group_total_duration / total_duration` (share, not min-max).
- Node name expression (`service.node.name` = `service.instance.id` else `host.name`, missing = `_service_node_name_missing_`) and the CPU/memory fallback chains.
- Alerts "badge end" rule (`max(end, now)`) and alerts environment rule.

### Unresolved
- Client-side conversion of transaction-detail `throughput` (count per bucket) to tpm (DC-OVR-05): not found in source read, Unverified.
- Exact OTel attribute behind `service.runtime.name` (DC-OVR-10) and null ordering of lodash `orderBy` (DC-OVR-06).
- The live ES has no 1m rollups any more, so instance latency/throughput/error and derived annotations could not be replayed; contracts come from source. A stored annotation now exists live (created after the capture), masking derived annotations on `checkout-service`.
- `metadata/details` is not in the captured page JSON (loaded on popover open); contract from source + live replay.
