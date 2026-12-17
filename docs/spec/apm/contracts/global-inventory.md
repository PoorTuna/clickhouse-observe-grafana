## Data contracts — Global chrome, service inventory, service groups, top-level Traces

Sources: Kibana 9.6.0 server code (`@kbn/apm-plugin/server`, `@kbn/apm-data-access-plugin`, `@kbn/apm-api-shared`, read from the container) plus `raw/service-inventory.json`, `raw/traces.json` and live replays. Fixture data is OTel-over-ES (`metrics-*.otel-*`), so ES field names in quotes are Kibana's; the ClickHouse sections use SPAN_SOURCE expressions.

ClickHouse macros used in every SQL sketch (from SPAN_SOURCE):

```sql
-- transaction event predicate (processor.event=transaction)
{is_txn}   := (ParentSpanId = '' OR SpanKind IN ('SPAN_KIND_SERVER','SPAN_KIND_CONSUMER'))
{root_txn} := ParentSpanId = ''                      -- transaction.root
{env}      := coalesce(nullIf(ResourceAttributes['deployment.environment.name'],''),
                       nullIf(ResourceAttributes['deployment.environment'],''), '')
{dur_us}   := intDiv(Duration, 1000)
{outcome}  := multiIf(StatusCode = 'STATUS_CODE_ERROR', 'failure',
                      StatusCode = 'STATUS_CODE_UNSET' AND SpanKind = 'SPAN_KIND_SERVER'
                         AND toUInt16OrZero(SpanAttributes['http.response.status_code']) >= 500, 'failure',
                      StatusCode = 'STATUS_CODE_UNSET' AND SpanKind = 'SPAN_KIND_CLIENT'
                         AND toUInt16OrZero(SpanAttributes['http.response.status_code']) >= 400, 'failure',
                      'success')
{txn_type} := multiIf(SpanKind = 'SPAN_KIND_CONSUMER', 'messaging',
                      mapContains(SpanAttributes,'http.request.method') OR mapContains(SpanAttributes,'rpc.system'), 'request',
                      'unknown')
{agent}    := concat('opentelemetry/', ResourceAttributes['telemetry.sdk.language'])
```

Time range everywhere: `Timestamp >= {start} AND Timestamp <= {end}` (Kibana range is `gte/lte` both inclusive, `format: epoch_millis`). Params `start`/`end` arrive as ISO strings and are converted to epoch ms.

---

### DC-SHARED-01 Bucket size rule (`getBucketSize`, `bucketSizeInSeconds`)

- **Feeds:** every time series in every area (sparklines, latency/throughput/error charts).
- **Source code:** `apm-data-access-plugin/common/utils/get_bucket_size` (`getBucketSize`, `calculateAuto.near`).
- **Computation:**

```
getBucketSize({start, end, numBuckets = 50, minBucketSize}):
  target   = (end - start) ms / numBuckets
  interval = calculateAuto.near(numBuckets, duration)        # see table below
  bucketSize (seconds) = max(interval.asSeconds(), minBucketSize || 1)
  intervalString = `${bucketSize}s`
```

`near` walks the rounding rules from the largest bound down and returns the interval of the SMALLEST rule whose `bound > target`. Rules `[bound -> interval]`:

| bound | interval | bound | interval |
|---|---|---|---|
| 500 ms | 100 ms | 45 min | 30 min |
| 5 s | 1 s | 2 h | 1 h |
| 7.5 s | 5 s | 6 h | 3 h |
| 15 s | 10 s | 24 h | 12 h |
| 45 s | 30 s | 1 week | 1 day |
| 3 min | 1 min | 3 weeks | 1 week |
| 9 min | 5 min | 1 year | 1 month |
| 20 min | 10 min | infinity | 1 year |

Fallback if nothing matches: `max(floor(target ms), 1) ms`.

- **Who computes it:** the browser, not the server. The client sends `bucketSizeInSeconds` and the server uses it verbatim as `date_histogram.fixed_interval = "{n}s"`. Observed in raw: service inventory (`detailed_statistics`, 24 h) = `3600`; service-level charts (latency, throughput, error_rate, 24 h) = `600`; service transaction group detailed stats (24 h) = `3600`. That matches `numBuckets = 20` for inventory/group tables and `numBuckets = 100` for service charts (Unverified: client bundle is not shipped in the container; the numbers are derived from raw observations: 24 h/20 -> 3600, 24 h/100 -> 600). Server-side callers of `getBucketSize` (errors distribution, mobile, storage explorer) use the default `numBuckets = 50` (via `getBucketSizeForAggregatedTransactions`, which sets `minBucketSize = 60` when rollup metrics are used).
- **Exact numbers** (`bucket` = `near`; `final` = after the rollup rule of DC-SHARED-02 with 1m/10m/60m all present; `points` = buckets in a `[start,end]` inclusive range with epoch-aligned keys, ~):

| range | n=20 bucket / final / points | n=50 bucket (min 60 -> final) | n=100 bucket / final / points |
|---|---|---|---|
| 15 min | 60 s / 60 s / 16 | 30 s (60 s) | 10 s / 60 s / 16 |
| 1 h | 300 s / 300 s / 13 | 60 s (60 s) | 30 s / 60 s / 61 |
| 24 h | 3600 s / 3600 s / 25 | 1800 s (1800 s) | 600 s / 600 s / 145 |
| 7 d | 43200 s / 43200 s / 15 | 10800 s | 3600 s / 3600 s / 169 |
| 30 d | 86400 s / 86400 s / 31 | 43200 s | 43200 s / 43200 s / 61 |

- **Bucket alignment:** ES `date_histogram` keys are `floor(ts / interval) * interval` (epoch aligned, NOT aligned to `start`). `extended_bounds {min: start, max: end}` + `min_doc_count: 0` fill empty buckets. A 24 h range with 3600 s buckets returns 25 points (raw: "25 items"), because `end` falls on a bucket boundary and that bucket is included. Empty bucket -> `y: null` (see `nullifyEmptyRedMetricPoints`: `docCount == 0` or `y == null/NaN` -> `null`).
- **ClickHouse:**

```sql
-- bucket key (epoch aligned, same as ES)
intDiv(toUnixTimestamp(Timestamp), {bucket}) * {bucket} AS bucket_ts      -- seconds; *1000 for x
-- fill the gaps the way extended_bounds does
ORDER BY bucket_ts WITH FILL
  FROM intDiv(toUnixTimestamp({start}), {bucket}) * {bucket}
  TO   intDiv(toUnixTimestamp({end}),   {bucket}) * {bucket} + {bucket}
  STEP {bucket}
```
- **Edge cases:** `minBucketSize` is 60 only for rollup-based paths; for raw events (`transactionEvent`) it is 1. Final bucket is `max(bucket, rollupIntervalSeconds)` (DC-SHARED-02), so a bucket can never be finer than the rollup.

---

### DC-SHARED-02 Rollup selection (`time_range_metadata`, `documentType`, `rollupInterval`)

- **Feeds:** every panel with `documentType` + `rollupInterval` query params (services list, detailed stats, service charts, transaction groups, service groups).
- **Endpoint:** `GET /internal/apm/time_range_metadata?start&end&kuery&useSpanName=false` -> `{ isUsingServiceDestinationMetrics: boolean, sources: Source[] }`.
- **Source (`getDocumentSources`):** 7 candidate sources, always returned in this order:

| documentType | rollupInterval | ES check (`terminate_after:1`, range + kuery) |
|---|---|---|
| serviceTransactionMetric | 1m, 10m, 60m | `metricset.name=service_transaction AND metricset.interval=<i>` |
| transactionMetric | 1m | legacy filter: `exists transaction.duration.histogram AND NOT metricset.interval IN (10m,60m) AND NOT metricset.name=service_transaction` |
| transactionMetric | 10m, 60m | `metricset.name=transaction AND metricset.interval=<i>` |
| transactionEvent | none | always `hasDocs = true`, `hasDurationSummaryField = false` |

  `hasDocs` for >= 8.7 rollups (everything except legacy transactionMetric 1m) = docs exist AND NOT `hasAnyLegacyDocuments`; `hasAnyLegacyDocuments` = any transactionMetric 1m doc without `transaction.duration.summary` in range. `hasDurationSummaryField` = same boolean (`canUseContinuousRollupDocs`).

- **Computation (`getPreferredBucketSizeAndDataSource({sources, bucketSizeInSeconds})`, runs in the browser for page requests and on the server for service groups):**

```
withDocs   = sources.filter(hasDocs)
ordered    = sort withDocs by (docTypePreference asc, rollupSeconds desc)
             docTypePreference: serviceTransactionMetric(0) < transactionMetric(1) < transactionEvent(2)
if ordered empty: source = {transactionEvent, none, hasDurationSummaryField:false}
else:
  type    = ordered[0].documentType                       # best doc type that has docs
  cands   = ordered.filter(documentType == type)          # biggest interval first
  source  = first cand with rollupSeconds <= bucketSizeInSeconds
            ?? last(cands)                                # i.e. the smallest interval (1m) when none fits
bucketSizeInSeconds' = max(bucketSizeInSeconds, rollupSeconds(source))      # none -> 0
```

  Callers that need transaction-level dimensions (transaction.name, groups) restrict `sources` to `[transactionMetric, transactionEvent]` before choosing (Unverified: client code not available; the raw shows `transactionMetric` for the service-overview group table and `serviceTransactionMetric` for service-level charts). Server-side `getDocumentTypeConfig({documentTypes, numBuckets})` does the same with `getBucketSize({start,end,numBuckets}).bucketSize`. Service-group routes use `bucketSizeInSeconds = (end - start)/1000` (whole range), so they pick the largest rollup (60m when present).
- **Fallback to raw transaction events:** `transactionEvent/none` is chosen when no rollup has docs in the range (or a legacy doc blocks the new ones). Fields then: duration = `transaction.duration.us` (CH `{dur_us}`), outcome via `event.outcome` (DC-SHARED-08), count = number of docs. Rollup fields: `transaction.duration.summary` (sum+count; used when `useDurationSummary=true` and doc type is serviceTransactionMetric/transactionMetric), else `transaction.duration.histogram`.
  Field choice (`getDurationFieldForTransactions(docType, useDurationSummary)`): docType in {serviceTransactionMetric, transactionMetric} -> `useDurationSummary ? transaction.duration.summary : transaction.duration.histogram`; otherwise `transaction.duration.us`.
- **Other flag: `/internal/apm/fallback_to_transactions`** and `searchAggregatedTransactions` (server config `xpack.apm.searchAggregatedTransactions`, default `auto`): see DC-INV-06. Routes that predate `documentType` (traces, environments) use this boolean instead of the source list.
- **Observed on fixture** (24 h `2026-12-13T09:00Z..2026-12-14T09:00Z`): `serviceTransactionMetric` 1m `hasDocs:false`, 10m and 60m `hasDocs:true, hasDurationSummaryField:true`; same for transactionMetric; transactionEvent always true. With bucket 3600 -> 60m. For 30 min on `2026-12-11T09:00Z` all rollups `hasDocs:false` -> raw `transactionEvent`.
- **ClickHouse:** there is no ES rollup indexing; choose one of two designs: (a) always read raw `otel_traces` (simple; `bucketSizeInSeconds` unchanged, no `min 60`); (b) read materialised views `otel_txn_{1m,10m,60m}` (AggregatingMergeTree: `count`, `sum_dur`, `quantileTDigestState(dur_us)`, `countIf` of outcomes, keyed by `ServiceName, env, txn_type, TransactionName`), picking the interval with the SAME rule `largest interval <= bucket, else 1m`. Implement `time_range_metadata` as `sources` = `[{documentType, rollupInterval, hasDocs: exists(...)}]` over those tables, or return a constant list with only the raw source if no MVs. Keep the response shape (`sources[].documentType|rollupInterval|hasDocs|hasDurationSummaryField`) so the UI code is unchanged.
- **Edge cases:** invalid `kuery` makes `time_range_metadata` fail (400) and the whole page spins (SPEC APM-GLOBAL-03). Range with no data -> all rollups false -> raw source.

---

### DC-SHARED-03 Environment filter (`environmentQuery`)

- **Param:** `environment` (string, required on most endpoints). Constants: `ENVIRONMENT_ALL` (`"ENVIRONMENT_ALL"`), `ENVIRONMENT_NOT_DEFINED` (`"ENVIRONMENT_NOT_DEFINED"`).
- **Computation (ES, `common/utils/environment_query.js`):**

| value | ES filter |
|---|---|
| `ENVIRONMENT_ALL` | none |
| `ENVIRONMENT_NOT_DEFINED` or empty/undefined | `should[ term service.environment = "ENVIRONMENT_NOT_DEFINED", bool.must_not[ exists service.environment, exists resource.attributes.deployment.environment.name ] ]`, `minimum_should_match 1` |
| any other `x` | `should[ term service.environment = x, term resource.attributes.deployment.environment.name = x ]`, `minimum_should_match 1` |

  Note an undefined `environment` is treated like NOT_DEFINED, not ALL.
- **ClickHouse:**

```sql
-- {env_filter}
ALL:          1
NOT_DEFINED:  {env} = ''
other:        {env} = {environment}      -- exact, case sensitive
```
- **Environment list** is DC-INV-04. `environments` per service row (DC-INV-01) = distinct non-empty `{env}`.
- **Edge cases:** the literal value `ENVIRONMENT_NOT_DEFINED` is shown as `Not defined` in the UI and is always the LAST entry in the options list; `All` is added by the UI.

---

### DC-SHARED-04 KQL (`kuery`) -> filter (`kqlQuery`)

- **Param:** `kuery` string; empty -> no filter. Implemented as `toElasticsearchQuery(fromKueryExpression(kuery))` without a data view: `field:value` -> `match`, `field:"phrase"` -> `match_phrase`, `field:val*` -> `query_string`/wildcard, `and`/`or`/`not` -> `bool filter/should/must_not`, `field > n` -> `range`, `field:*` -> `exists`. Syntax error -> HTTP 400 (UI shows a permanent loading state, SPEC 03).
- Live replay: `service.name:frontend and labels.foo:bar` -> `bool.filter[ bool.should[match service.name frontend], bool.should[match labels.foo bar] ]`; `not agent.name:"x*"` -> `must_not match_phrase`.
- **ClickHouse:** parse KQL in the backend (lexer + AST, subset below) and emit SQL over a field map (Kibana field -> expression from SPAN_SOURCE). Needed subset: `and`, `or`, `not`, parentheses, `field:value`, `field:"phrase"`, `field:val*` (-> `ILIKE 'val%'`), `field:*` (exists), `field >|>=|<|<= n`, list `field:(a or b)`, free text is not used by APM.

```sql
service.name:frontend   -> ServiceName = 'frontend'
transaction.type:request -> {txn_type} = 'request'
service.environment:x   -> {env} = 'x'
labels.k:v / <attr>:v   -> SpanAttributes['k'] = 'v'   (labels.* -> SpanAttributes; resource attrs -> ResourceAttributes)
transaction.name:x      -> SpanName = 'x'
event.outcome:failure   -> {outcome} = 'failure'
transaction.duration.us > n -> {dur_us} > n
```
  Field comparison for ES `match` on keyword fields is exact (case sensitive); text-analysed fields would be tokenised. Use exact match. Placeholder `{kql}` in sketches = this translated predicate.
- **Where applied:** services list, detailed stats, traces, time_range_metadata (also to decide `hasDocs`), fallback_to_transactions, service-group preview. The `serviceGroup`'s own kuery is AND-ed (DC-INV-08).
- **Service-group KQL fields are limited** to `agent.name`, `service.name`, `service.environment`, `service.language.name`, `labels.*` (`validateServiceGroupKuery`; others -> 400 `Query filter for service group does not support fields [..]`).
- **Edge cases:** the KQL bar field suggestions use the Kibana data view (`apm-*,...`, DC-INV-07); with ClickHouse provide a static field list endpoint instead.

---

### DC-SHARED-05 Comparison offset alignment (`offset`)

- **Param:** `offset` (string, optional, <= 1024 chars): `1d`, `1w`, or a custom `"<ms>ms"` (the "period before" option sends the range length in ms). Parsed with `parseInterval` (moment duration).
- **Computation (`getOffsetInMs`):**

```
calculatedOffset = start - moment(start).subtract(interval).valueOf()      # offsetInMs; '1d' = 86 400 000 in UTC
startWithOffset  = start - calculatedOffset
endWithOffset    = end   - calculatedOffset
```
  Previous-period query = identical query with the range replaced by `[startWithOffset, endWithOffset]` and `extended_bounds {min: startWithOffset, max: endWithOffset}`. Same filters, same bucket size, same rollup source. `moment` uses the server timezone for day/week arithmetic (DST ignored in UTC containers).
- **Alignment to current x:**
  - services `detailed_statistics`: `x = bucket.key + offsetInMs` per point inside the server. Response `previousPeriod[service].latency|throughput|transactionErrorRate = [{x: currentAxisTs, y}]`.
  - transaction/latency/throughput/error_rate charts (`offsetPreviousPeriodCoordinates`): `dateDiff = currentPeriod[0].x - previousPeriod[0].x; x' = x + dateDiff` for each previous point (shift by the difference of the first x values; bucket keys are epoch-aligned so with 1d/1w and bucket sizes dividing a day this equals `+offsetInMs`). `previousPeriod` is `[]` when the previous series is empty.
- **When requested:** only if `offset` is present (UI sends it when Comparison is on). `previousPeriod` is `{}` (detailed stats) or an empty timeseries otherwise.
- **ClickHouse:** run the same SELECT twice with `{start}-{offset_ms}`/`{end}-{offset_ms}` (or one query with `UNION ALL` and a `period` column); output `x = bucket_ts*1000 + offset_ms` for the previous rows.

```sql
-- previous: Timestamp BETWEEN {start} - toIntervalMillisecond({offset_ms}) AND {end} - toIntervalMillisecond({offset_ms})
-- x_prev = bucket_ts * 1000 + {offset_ms}
```
- **Edge cases:** unparsable offset -> 500 `Could not parse offset`. Default offset in UI: <= 24 h -> `1d`; >= 36 h -> `1w` (SPEC APM-GLOBAL-06). Bucket grid of previous period must be built from `startWithOffset` (extended bounds), otherwise points drift.

---

### DC-SHARED-06 Impact formula (traces list, transaction groups)

- **Feeds:** top-level Traces `Impact` column (DC-INV-03); the transaction group tables (other areas) use the same `calculateImpactBuilder`.
- **Computation (`calculate_impact_builder.js`):**

```
sums   = [sum(duration) of every group in the result set]   (nulls dropped)
min, max over sums
impact(sum) = ((sum - min) / (max - min)) * 100  ||  0        # NaN/Infinity (single group, or max==min) -> 0; null sum -> 0
```
  `sum` = sum of `transaction.duration.us` (or `transaction.duration.histogram` values on the rollup path) over the whole range for that group. Min and max are over ALL groups returned by the query (composite size 10000), before UI paging. So the smallest group is always 0 and the largest 100.
- **ClickHouse:**

```sql
SELECT ..., sum({dur_us}) AS s,
  if(max(s) OVER () = min(s) OVER (), 0, (s - min(s) OVER ()) / (max(s) OVER () - min(s) OVER ()) * 100) AS impact
```
- **Edge cases:** one group -> `impact = 0`; all sums equal -> 0.

---

### DC-SHARED-07 Latency aggregation: avg / p95 / p99 (`getLatencyAggregation`)

- **Param:** `latencyAggregationType` in `avg | p95 | p99`.
- **Computation:**

```
avg : { avg:         { field } }
p95 : { percentiles: { field, percents: [95] } }  -> value = values["95.0"]
p99 : { percentiles: { field, percents: [99] } }  -> value = values["99.0"]
```
  `field` per DC-SHARED-02: `transaction.duration.us` (raw), `transaction.duration.summary` (avg only, `sum/value_count`) or `transaction.duration.histogram` (HDR pre-aggregated histogram). The `percentiles` aggregation is ES default TDigest: NO `tdigest.compression` and NO `hdr` option is passed (ES default compression 100). On a `histogram` field ES computes the percentile from the histogram's `values`/`counts` (APM server builds the histogram with HDR 2 significant figures, so p95 is approximate by up to ~1 %). Verified live (`latencyAggregationType=p95` replay): `latency: {percentiles: {field: "transaction.duration.histogram", percents: [95]}}`, plus `overall_avg_duration: {avg: {field}}`.
  `avg` on the summary field is the true mean (sum of durations / count). Service inventory and services detailed stats use avg only (`Latency (avg.)`).
  Output unit: microseconds. Chart point = `{x, y}` where `y = nullifyEmpty(avg | p95 | p99)`; `overallAvgDuration = avg over the whole range || null`.
- **ClickHouse:**

```sql
avg:  avg({dur_us})                      -- or sum(sum_dur)/sum(cnt) on the rollup table
p95:  quantileTDigest(0.95)({dur_us})    -- rollup: quantileTDigestMerge(0.95)(dur_state)
p99:  quantileTDigest(0.99)({dur_us})
```
  `quantileTDigest` is the closest to ES's TDigest; raw events give exact-ish values (differences vs Kibana within the histogram error). Use `quantileExact` only for small ranges (not needed). Unverified: ClickHouse TDigest centroid cap (~compression 100) matches ES default well enough for parity checks.
- **Edge cases:** bucket with `doc_count = 0` -> `y: null`; percentile of an empty bucket is NaN/null -> null.

---

### DC-SHARED-08 Failure rate with `event.outcome` (`getOutcomeAggregation`, `calculateFailedTransactionRate`)

- **Computation:**

```
documentType = serviceTransactionMetric:
   successful_or_failed = value_count(event.success_count)     # docs that carry a success_count
   successful           = sum(event.success_count)
else (transactionMetric, transactionEvent):
   successful_or_failed = filter(event.outcome in [failure, success]).doc_count
   successful           = filter(event.outcome = success).doc_count
failed_rate = (successful_or_failed - successful) / successful_or_failed      # 0..1; x100 in UI
```
  `event.outcome = unknown` (and missing outcome) is excluded from numerator and denominator. Denominator 0 -> NaN -> `null` in series; in the services list `transactionErrorRate` is `NaN`/null if no outcomes (UI shows `N/A`-style empty).
- **ClickHouse:**

```sql
countIf({outcome} = 'failure') / nullIf(countIf({outcome} IN ('success','failure')), 0) AS failed_rate
```
  With the SPAN_SOURCE `{outcome}` macro `unknown` never occurs (everything is success or failure), so the denominator = count.

---

### DC-INV-01 Service inventory table

- **Feeds:** APM-GLOBAL-08, 09, 05, 12 (group inventory).
- **Endpoint:** `GET /internal/apm/services` params (all required unless noted): `environment`, `kuery`, `start`, `end`, `serviceGroup` (id or `""`), `useDurationSummary` (bool), `documentType` (`serviceTransactionMetric|transactionMetric|transactionEvent`), `rollupInterval` (`1m|10m|60m|none`), `searchQuery` (service name substring, `""`), `probability` (random sampler; `1` = off). Observed: `documentType=serviceTransactionMetric&rollupInterval=60m&useDurationSummary=true&probability=1`.
- **Source:** the source chosen by DC-SHARED-02 with the inventory bucket (`numBuckets = 20`, so 24 h -> 60m). Raw events fallback when no rollups.
- **Computation:**
  - Filter: `range(start,end)`, DC-SHARED-03 env, DC-SHARED-04 kuery, service group (below), `searchQuery`: `service.name` wildcard `*{q}*` case-insensitive (`ILIKE '%q%'`); empty q = `**` (matches all).
  - Service group (`serviceGroupWithOverflowQuery`): when `serviceGroup` id is set, load saved object, add `(kql(group.kuery)) OR service.name = '_other'`.
  - Agg: `terms service.name size = maxNumServices` (UI setting `observability:apmMaxNumberOfServices`, default 1000; terms order = doc_count desc) -> sub `terms transaction.type` -> `avg_duration`, outcomes (DC-SHARED-08), `environments = terms service.environment`, `sample = top_metrics(agent.name, sort @timestamp desc)`; plus `telemetryAgentName = terms telemetry.sdk.language`, `telemetrySdkName = terms telemetry.sdk.name`; `overflowCount = sum(service_transaction.aggregation.overflow_count)`; all wrapped in `random_sampler{probability, seed}`.
  - Per service JS post-processing: pick ONE transaction-type bucket: the first (highest doc_count) bucket whose key is in `[request, page-load, mobile]`, else the first bucket overall. All row metrics come only from that bucket:
    ```
    transactionType      = bucket.key
    environments         = distinct service.environment in that bucket
    agentName            = getAgentName(agent.name of latest doc, telemetry.sdk.language[0], telemetry.sdk.name[0])   # OTel: "opentelemetry/<language>"
    latency              = avg_duration (us); duration field per DC-SHARED-02 (summary when useDurationSummary)
    transactionErrorRate = DC-SHARED-08 on that bucket
    throughput           = doc_count / ((end - start) / 60000)       # tpm over the whole range (calculateThroughputWithRange)
    ```
  - `maxCountExceeded = sum_other_doc_count of services terms > 0`; `serviceOverflowCount = overflowCount.value || 0`.
  - Merge (`mergeServiceStats`, `joinByKey` on `serviceName`) with ML anomaly scores (`healthStatus`), active alert counts (`alertsCount`) and SLO stats (`sloStatus`, `sloCount`); each failing source degrades to `[]`. These need ML / Rules / SLO licences or are empty here (Unverified shape of those fields; not observed). Outer-joined services absent from APM data are dropped.
  - No ordering on the server (UI sorts client-side; default Throughput desc, `_other` pinned first).
- **Response shape:**

```ts
type ServicesResponse = {
  items: Array<{
    serviceName: string;               // "_other" = overflow bucket ("Remaining Services")
    transactionType?: string;
    environments: string[];
    agentName?: string;                // e.g. "opentelemetry/nodejs"
    latency?: number;                  // microseconds, mean
    transactionErrorRate?: number;     // 0..1
    throughput?: number;               // transactions per minute
    healthStatus?: 'healthy'|'warning'|'critical'|'unknown';  // ML, optional
    alertsCount?: number;              // optional
  }>;
  maxCountExceeded: boolean;
  serviceOverflowCount: number;
};
```
  Sample (24 h): `{serviceName:"frontend", transactionType:"request", environments:["production","staging"], agentName:"opentelemetry/nodejs", latency:149228.67, transactionErrorRate:0.0105, throughput:4.2979}`; overflow row `{serviceName:"_other", transactionType:"_other", environments:[], latency:134586.6, transactionErrorRate:0.01205, throughput:18.095}` (no `agentName`).
- **ClickHouse:**

```sql
WITH g AS (
  SELECT ServiceName AS service, {txn_type} AS ttype,
         count() AS cnt, avg({dur_us}) AS lat,
         countIf({outcome}='failure') AS failed, countIf({outcome} IN ('success','failure')) AS sf,
         groupUniqArray({env}) AS envs, argMax({agent}, Timestamp) AS agent
  FROM otel_traces
  WHERE {is_txn} AND Timestamp BETWEEN {start} AND {end}
    AND {env_filter} AND ({kql}) AND ({group_kql} OR ServiceName = '_other')
    AND positionCaseInsensitive(ServiceName, {searchQuery}) > 0
  GROUP BY service, ttype)
SELECT service AS serviceName,
       argMax(ttype, (toUInt8(ttype IN ('request','page-load','mobile')), cnt))      AS transactionType,
       argMax(arrayFilter(e -> e != '', envs), (toUInt8(ttype IN ('request','page-load','mobile')), cnt)) AS environments,
       argMax(agent, (toUInt8(ttype IN ('request','page-load','mobile')), cnt))      AS agentName,
       argMax(lat,   (toUInt8(ttype IN ('request','page-load','mobile')), cnt))      AS latency,
       argMax(failed / nullIf(sf,0), (toUInt8(ttype IN ('request','page-load','mobile')), cnt)) AS transactionErrorRate,
       argMax(cnt,   (toUInt8(ttype IN ('request','page-load','mobile')), cnt)) / (({end}-{start})/60000) AS throughput
FROM g GROUP BY service ORDER BY sum(cnt) DESC LIMIT 1001   -- >1000 rows => maxCountExceeded
```
  Rollup variant: read `otel_txn_{rollup}` summing `cnt`, `sum_dur`, `failed`, `sf` (latency = `sum(sum_dur)/sum(cnt)`).
- **Edge cases:** no services -> `items: []`; UI shows `No services found`. `_other` row exists only if the producer emits overflow (APM server aggregation limit); a plain OTel/ClickHouse pipeline has none, return `serviceOverflowCount: 0`. `environment` array empty when the service has no env. Services that only have errors/metrics but no transactions are not listed. `agentName` absent when no agent/telemetry fields. Default sort is client-side so the server may return any order.

---

### DC-INV-02 Service inventory sparklines (`detailed_statistics`)

- **Feeds:** APM-GLOBAL-08 Latency / Throughput / Failed-rate sparklines and comparison series.
- **Endpoint:** `POST /internal/apm/services/detailed_statistics`; query: `environment`, `kuery`, `start`, `end`, `offset` (optional), `documentType`, `rollupInterval`, `bucketSizeInSeconds`, `probability`; body: `{"serviceNames": "<JSON string of string[]>"}` (a stringified JSON array, e.g. `"[\"_other\",\"frontend\"]"`; empty list -> 400 `serviceNames cannot be empty`). `serviceNames` = the services on the current table page (<= 25; includes `_other` when shown).
- **Source:** same source as DC-INV-01 but with `bucketSizeInSeconds` from DC-SHARED-01 (24 h -> 3600, source 60m). Note: this call has no `useDurationSummary`, so it always averages `transaction.duration.histogram` on rollups (raw `transaction.duration.us` otherwise); the mean is identical, only the field differs.
- **Computation:** query = `terms service.name IN serviceNames`, range `[start,end]` (or the offset range), env, kuery; aggs: `terms service.name size = serviceNames.length` -> `terms transaction.type` -> (`avg_duration`, outcomes) + `timeseries = date_histogram(@timestamp, fixed_interval {n}s, min_doc_count 0, extended_bounds {start,end})` with the same metrics inside. Pick the transaction-type bucket exactly as in DC-INV-01 (default types first, else most docs). Per point:
  ```
  x = bucket.key + offsetInMs
  latency              y = avg_duration (us)
  transactionErrorRate y = DC-SHARED-08
  throughput           y = doc_count / (bucketSizeInSeconds / 60)        # per minute, calculateThroughputWithInterval
  every series: y = null when doc_count == 0 or NaN
  ```
- **Comparison:** `previousPeriod` computed by the same function with `offset` (DC-SHARED-05); `x` already shifted onto the current axis; `previousPeriod = {}` when no `offset`.
- **Response shape:**

```ts
type Point = { x: number /*epoch ms*/; y: number | null };
type Stats = Record<string /*serviceName*/, {
  serviceName: string; latency: Point[]; transactionErrorRate: Point[]; throughput: Point[];
}>;
type DetailedStats = { currentPeriod: Stats; previousPeriod: Stats | {} };
```
  Observed: 25 points for 24 h at 3600 s (`x` = 1797152400000 .. 1797238800000); `_other` series all `null` here.
- **ClickHouse:**

```sql
SELECT ServiceName, ttype, intDiv(toUnixTimestamp(Timestamp),{bucket})*{bucket} AS b,
       count() AS cnt, avg({dur_us}) AS lat,
       countIf({outcome}='failure') / nullIf(countIf({outcome} IN ('success','failure')),0) AS err,
       count() / ({bucket}/60) AS tpm
FROM otel_traces
WHERE {is_txn} AND ServiceName IN {serviceNames} AND Timestamp BETWEEN {start_o} AND {end_o}
  AND {env_filter} AND ({kql})
GROUP BY ServiceName, ttype, b ORDER BY b WITH FILL FROM {b_start} TO {b_end} STEP {bucket}
-- keep rows of the selected ttype per service (selected by whole-range count, as in DC-INV-01);
-- x = b*1000 + {offset_ms}; y NULL when cnt = 0
```
- **Edge cases:** a service with no data in range is absent or has all-null series; a service missing in the previous period yields empty arrays. Throughput uses the BUCKET size, whereas the table value (DC-INV-01) uses the RANGE (they agree on average). Latency for `_other` is `null` unless the overflow bucket exists.

---

### DC-INV-03 Traces list (top-level Traces page)

- **Feeds:** APM-GLOBAL-13.
- **Endpoint:** `GET /internal/apm/traces` params: `environment`, `kuery`, `start`, `end`, `probability`. No comparison, no sorting/paging on the server (UI sorts client-side by `transactionName | transactionsPerMinute | impact`; default `impact` desc).
- **Source:** boolean `searchAggregatedTransactions` (DC-INV-06 `getSearchTransactionsEvents`: config `auto` -> true when any `metric` doc with `transaction.duration.histogram` exists in range for the kuery). True: `transaction` metric rollup docs (ES: `processor.event:metric AND exists transaction.duration.histogram AND NOT metricset.interval IN (10m,60m) AND NOT metricset.name = service_transaction AND transaction.root = true`, i.e. the 1m `transaction` metricset), duration = `transaction.duration.histogram`. False: raw `transaction` events, root = `NOT exists parent.id`, duration = `transaction.duration.us`.
- **Computation:**
  - Filters: range, env (DC-SHARED-03), kuery (DC-SHARED-04), root-transaction predicate; optional `transactionName` term (not used by the page).
  - `composite` sources `[service.name, transaction.name]`, `size: 10000` (hard cap, no `after_key` paging), inside `random_sampler`. Per group: `transaction_type = top_metrics(sort @timestamp desc; transaction.type, agent.name)`, `avg(duration)`, `sum(duration)`.
  - JS: `averageResponseTime = avg`; `transactionsPerMinute = doc_count / ((end-start)/60000)`; `impact` = DC-SHARED-06 over the groups' sums; `transactionType`, `agentName` from the latest doc; `items = sortBy(items,'impact').reverse()`.
- **Response shape:**

```ts
type TracesResponse = { items: Array<{
  key: { 'service.name': string; 'transaction.name': string };
  serviceName: string; transactionName: string;      // "Originating service" + "Name"
  transactionType: string; agentName: string;
  averageResponseTime: number;                        // us
  transactionsPerMinute: number;
  impact: number;                                     // 0..100
}> };
```
- **ClickHouse:**

```sql
SELECT ServiceName AS serviceName, SpanName AS transactionName,
       argMax({txn_type}, Timestamp) AS transactionType, argMax({agent}, Timestamp) AS agentName,
       avg({dur_us}) AS averageResponseTime,
       count() / (({end}-{start})/60000) AS transactionsPerMinute,
       sum({dur_us}) AS s,
       if(max(s) OVER () = min(s) OVER (), 0, (s - min(s) OVER ()) / (max(s) OVER () - min(s) OVER ()) * 100) AS impact
FROM otel_traces
WHERE {root_txn} AND Timestamp BETWEEN {start} AND {end} AND {env_filter} AND ({kql})
GROUP BY ServiceName, SpanName ORDER BY impact DESC LIMIT 10000
```
  Rollup variant: sum `cnt`/`sum_dur` from `otel_txn_1m` rows flagged root. In SPAN_SOURCE terms the "root" predicate is `ParentSpanId = ''`; `{is_txn}` is not needed (a root span is a transaction by definition).
- **Edge cases:** empty -> `{items: []}` (UI `No traces found for this query`). On the fixture the result is empty because the OTel metric docs lack `transaction.root`: the CH implementation must not copy that (ParentSpanId=''). More than 10000 groups are silently truncated. A single group -> impact 0.

---

### DC-INV-04 Environments list

- **Feeds:** APM-GLOBAL-05 selector options.
- **Endpoint:** `GET /internal/apm/environments?start&end[&serviceName]` -> `{ environments: string[] }` (e.g. `["production","staging","ENVIRONMENT_NOT_DEFINED"]`). `serviceName` is optional (omitted on the inventory/traces pages; present on service pages). Unified variant for a service: `GET /internal/apm/services/{serviceName}/unified_environments?start&end` (terms over transaction + OTel server/consumer spans; same output).
- **Source:** `getSearchTransactionsEvents` boolean (DC-INV-06): events = `[transaction or metric, error, metric]`.
- **Computation:**
  - Two `terms` aggs (size = UI setting `observability:maxSuggestions`, default 100; order `_key asc`; ES timeout 1500 ms) over fields `service.environment` and `resource.attributes.deployment.environment.name`, filtered by range (+ `service.name` term when given; empty-value wildcard `**` otherwise).
  - `hasUnsetValue` = any doc (same event types/range/service) where NEITHER environment field exists (`terminate_after:1`).
  - JS: `environments = uniq(concat of both term lists).sort()`; if `hasUnset` push `"ENVIRONMENT_NOT_DEFINED"` at the end.
- **ClickHouse:**

```sql
SELECT DISTINCT {env} AS e FROM otel_traces
WHERE Timestamp BETWEEN {start} AND {end} AND {is_txn} [AND ServiceName = {serviceName}] AND {env} != ''
ORDER BY e LIMIT 100;
-- hasUnset: SELECT 1 FROM otel_traces WHERE ... AND {env} = '' LIMIT 1   (also check otel_logs / otel_metrics_* if environment must include error/metric sources)
```
- **Edge cases:** no docs -> `[]`; only-unset data -> `["ENVIRONMENT_NOT_DEFINED"]`; values are case-sensitive and not trimmed.

---

### DC-INV-05 time_range_metadata

- **Feeds:** all pages (source selection, DC-SHARED-02).
- **Endpoint:** `GET /internal/apm/time_range_metadata?start&end&kuery&useSpanName=false`. `useSpanName=true` is used by dependency pages to ask `getIsUsingServiceDestinationMetrics` (checks `service_destination` metricset docs for 1m/10m/60m; `isUsingServiceDestinationMetrics` true when they exist), otherwise `false`.
- **Response:**

```ts
type TimeRangeMetadata = {
  isUsingServiceDestinationMetrics: boolean;
  sources: Array<{
    documentType: 'serviceTransactionMetric'|'transactionMetric'|'transactionEvent';
    rollupInterval: '1m'|'10m'|'60m'|'none';
    hasDocs: boolean; hasDurationSummaryField: boolean;
  }>;
};
```
  Computation and ES checks: DC-SHARED-02. Fixture result: serviceTransactionMetric/transactionMetric 1m false, 10m true, 60m true; transactionEvent none true.
- **ClickHouse:** one `msearch`-style `SELECT 1 ... LIMIT 1` per rollup table (or fixed `[ {transactionEvent, none, hasDocs:true, hasDurationSummaryField:false} ]` when reading raw only).
- **Edge cases:** invalid kuery -> 400.

---

### DC-INV-06 fallback_to_transactions

- **Feeds:** service pages' "Using transaction events" notes and the data-source decision.
- **Endpoint:** `GET /internal/apm/fallback_to_transactions?kuery&start&end` -> `{ fallbackToTransactions: boolean }` (observed `false`).
- **Computation (`getIsUsingTransactionEvents`):**

```
searchAggregated = switch config.searchAggregatedTransactions:    # default 'auto'
   always -> kuery ? hasTransactionMetrics(kuery) : true
   auto   -> hasTransactionMetrics(kuery)       # ES: metric docs with exists transaction.duration.histogram in [start,end] + kql, terminate_after 1
   never  -> false
fallbackToTransactions = !searchAggregated AND config != 'never' AND hasTransactionEvents(range, kql)   # any raw transaction doc
else false
```
  `getSearchTransactionsEvents` (`searchAggregatedTransactions`) = `searchAggregated`; used by `/traces`, `/environments`, and older routes.
- **ClickHouse:** `SELECT count() > 0 FROM otel_txn_1m WHERE ... LIMIT 1` (aggregated); fallback = raw `otel_traces` has transactions but rollups have none. With raw-only reads return `{fallbackToTransactions: false}` and make `searchAggregatedTransactions = false` so traces use raw events.
- **Edge cases:** no data -> false.

---

### DC-INV-07 has_data, data views, onboarding probes

- **Feeds:** APM-GLOBAL-09 (onboarding vs inventory), KQL bar suggestions.
- **Endpoints and contracts:**
  - `GET /internal/apm/has_data` -> `{ hasData: boolean }`: ES `terminate_after:1` over transaction|error|metric, first `@timestamp >= now-24h/h AND NOT _tier IN (data_cold,data_frozen)`; if false, repeat without the range. CH: `SELECT 1 FROM otel_traces WHERE Timestamp >= toStartOfHour(now() - INTERVAL 24 HOUR) LIMIT 1`, then without the predicate (and `otel_logs`, `otel_metrics_*` as the other two event types).
  - `POST /internal/apm/data_view/static` (empty body) -> `{created: boolean, reason?: string, dataView?}`; creates the Kibana saved-object data view `apm_static_data_view_id_<space>` if APM data exists and it is outdated. Not needed with ClickHouse (Kibana-specific). Return `{created:false, reason:"..."}`.
  - `GET /internal/apm/data_view/index_pattern` -> `{ apmDataViewIndexPattern: string, apmIndices: {transaction, span, error, metric, onboarding, sourcemap} }`; static settings strings (fixture: `apm-*,logs-*.otel-*,logs-apm*,metrics-*.otel-*,metrics-apm*,traces-*.otel-*,traces-apm*`; `apmIndices.transaction = "traces-apm*,apm-*,traces-*.otel-*"`, `metric = "metrics-apm*,apm-*,metrics-*.otel-*"`, `error = "logs-apm*,apm-*,logs-*.otel-*"`, `onboarding/sourcemap = "apm-*"`). For CH return the table names configured for the new app.
  - `GET /internal/apm/fleet/has_apm_policies` -> `{ hasApmPolicies: boolean }` (observed false; Fleet-only, return false).
- **Edge cases:** `hasData` false -> onboarding screen instead of the table.

---

### DC-INV-08 Service groups

- **Feeds:** APM-GLOBAL-10, 11, 12.
- **Storage:** Kibana saved object type `apm-service-group` (`groupName`, `kuery`, `description?`, `color?`) with `id` and `updated_at`. Max 500 groups (`MAX_NUMBER_OF_SERVICE_GROUPS`). In the new app store as a small table `apm_service_groups(id, group_name, kuery, description, color, updated_at)`; no ClickHouse read involved except counts/preview.
- **Endpoints:**

| endpoint | request | response |
|---|---|---|
| `GET /internal/apm/service-groups` | none | `{ serviceGroups: Array<{id, groupName, kuery, description?, color?, updatedAt: number /*epoch ms*/}> }` (observed `{"serviceGroups":[]}`) |
| `GET /internal/apm/service-group?serviceGroup=<id>` | | `{ serviceGroup: {id, groupName, kuery, description, color, updatedAt} }` |
| `POST /internal/apm/service-group[?serviceGroupId=<id>]` | body `{groupName, kuery, description?, color?}` (create without `serviceGroupId`, update with it; needs `apm_write`) | saved group `{id, groupName, kuery, description, color, updatedAt}`; 400 on invalid kuery fields/syntax (DC-SHARED-04 allowed fields) |
| `DELETE /internal/apm/service-group?serviceGroupId=<id>` | | empty (needs `apm_write`) |
| `GET /internal/apm/service-group/services?kuery&start&end` | preview of matching services | `{ items: Array<{serviceName, environments: string[], agentName: string|null}> }` |
| `GET /internal/apm/service-group/counts` | none | `Record<groupId, { services: number; alerts: number }>` (observed `{}`) |

- **`service-group/services` computation (`lookupServices`):** source = `getPreferredBucketSizeAndDataSource({sources, bucketSizeInSeconds: (end-start)/1000})` (so the largest rollup, usually 60m; sources from `getDocumentSources` with the same kuery); filter `range + kql`; `terms service.name size = apmServiceGroupMaxNumberOfServices` (UI setting, default 500) -> `environments = terms service.environment`, `latest = top_metrics(agent.name, sort @timestamp desc)`. Observed: includes `_other` with `environments: []`, `agentName: null`. No env filter.
- **`counts` computation:** `start = now-24h`, `end = now` (fixed, regardless of page range); one request: `filters` agg keyed by group id with `kqlQuery(group.kuery)` -> `cardinality(service.name)`; source from DC-SHARED-02 with bucket = whole range; `alerts` from the alerts index (Unverified: licence/rules dependent; observed none).
- **ClickHouse:**

```sql
-- preview
SELECT ServiceName, groupUniqArray({env}) AS environments, argMax({agent}, Timestamp) AS agentName
FROM otel_traces WHERE {is_txn} AND Timestamp BETWEEN {start} AND {end} AND ({kql})
GROUP BY ServiceName ORDER BY ServiceName LIMIT 500;
-- counts (per group, run the group's predicate as countIf in one scan)
SELECT uniqExactIf(ServiceName, ({g1_kql})) AS g1, uniqExactIf(ServiceName, ({g2_kql})) AS g2
FROM otel_traces WHERE {is_txn} AND Timestamp >= now() - INTERVAL 24 HOUR;
```
- **Group inventory membership:** `serviceGroup` param on `/internal/apm/services` (DC-INV-01): `(group.kuery) OR ServiceName = '_other'`; combined (AND) with page kuery and environment.
- **Edge cases:** 0 groups -> empty state; group kuery fields limited (DC-SHARED-04); `description`/`color` optional; the UI shows counts for 24 h even when the page range differs; delete has no confirm step server-side.

---

### DC-INV-09 Custom links (Settings)

- **Feeds:** APM-GLOBAL-16.
- **Storage:** ES index `.apm-custom-link` (internal client), doc `{label, url, '@timestamp', service.name?: string[], service.environment?: string[], transaction.name?: string[], transaction.type?: string[]}`. Licence gate: Gold+ (403 on Basic; here a trial licence, `GET` returns `{"customLinks":[]}`). New app: own table; no ClickHouse query.
- **Endpoints:**

| endpoint | contract |
|---|---|
| `GET /internal/apm/settings/custom_links[?service.name&service.environment&transaction.name&transaction.type]` | `{ customLinks: Array<{id, '@timestamp', label, url, filters: Array<{key, value}>}> }`; up to 500, sorted `label.keyword asc`; each given filter matches docs with that value OR docs where the key is missing |
| `POST /internal/apm/settings/custom_links` | body `{label, url, filters?: [{key,value}]}`; stored as `key: value.split(',').map(trim).filter(Boolean)` for non-empty pairs |
| `PUT /internal/apm/settings/custom_links/{id}` / `DELETE .../{id}` | same body / empty |
| `GET /internal/apm/settings/custom_links/transaction?<transaction fields>` | returns the transaction document used to fill `{{field}}` URL variables (the Actions menu in the transaction detail) |

  `filters[].value` is the comma joined list (`value.join()`). Filter keys: `service.name`, `service.environment`, `transaction.name`, `transaction.type`.
- **Edge cases:** blank filter rows are dropped; `url` supports `{{service.name}}`-style placeholders (Unverified: substitution happens in the browser from the transaction doc).

---

## Shared helpers used (to merge into the global shared section)

| helper | defined in | used by |
|---|---|---|
| bucket size (`getBucketSize`, `numBuckets` 20/50/100, `minBucketSize` 60, epoch-aligned fixed interval, WITH FILL) | DC-SHARED-01 | INV-02, INV-04 charts, all areas' charts |
| rollup selection (`time_range_metadata`, `getPreferredBucketSizeAndDataSource`, `documentType/rollupInterval`, raw fallback, duration field choice) | DC-SHARED-02, DC-INV-05 | INV-01..03, service groups, all areas |
| environment filter (ALL / NOT_DEFINED / value, `{env}`) | DC-SHARED-03 | every endpoint |
| kuery -> SQL (`{kql}`) | DC-SHARED-04 | every endpoint |
| comparison offset alignment | DC-SHARED-05 | INV-02, all charts |
| impact formula | DC-SHARED-06 | INV-03, transaction groups |
| latency avg / p95 / p99 | DC-SHARED-07 | INV-01/02 (avg), service charts |
| failure rate (`event.outcome`) | DC-SHARED-08 | INV-01/02, error rate charts |
| top transaction type selection (`request`/`page-load`/`mobile` first, else most docs) | DC-INV-01 | INV-01, INV-02 |
| throughput (range: `count/minutes`; bucket: `count/(bucket/60)`) | DC-INV-01, DC-INV-02 | INV-01..03 |
| `nullifyEmptyRedMetricPoints` (empty bucket -> `y:null`) | DC-SHARED-01 | all time series |
| root transaction predicate `ParentSpanId = ''`, transaction predicate `{is_txn}` | header macros | INV-01..03 |
| `_other` overflow row + `serviceOverflowCount` | DC-INV-01 | INV-01, INV-02 |

Unresolved / Unverified: client-side `numBuckets` (20 inventory, 100 service charts) and per-page `documentTypes` restriction are inferred from raw observations because the browser bundle is not in the container; ML health / alerts / SLO fields on the services list (licence dependent, not observed); `/traces` was empty in the fixture (metric docs lack `transaction.root`), so the populated shape is from code only; custom links CRUD not exercised (empty list only).
