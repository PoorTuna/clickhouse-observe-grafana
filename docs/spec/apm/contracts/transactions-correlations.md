## Data contracts — Transactions: latency distribution, trace samples, correlations (AREA TXN)

Verified against Kibana 9.6.0 source (`@kbn/apm-plugin/server/routes/correlations`, `latency_distribution`, `transactions/trace_samples`,
`event_metadata`; browser hooks in `target/public/bundles/chunks/shared-plugins.*.js`) and against the Elasticsearch 9.6.0 aggregation
bytecode (`x-pack-ml`: `PValueScore`, `CountCorrelationFunction`, `BucketCountKSTestAggregator`). The two score/test ports in
"Reference code" reproduce the live ES numbers exactly (corr 0.3042614679575578, ks 2.8630119336156387e-06, score 33.21495681884145,
normalizedScore 0.797868401254618). Replays: checkout-service `POST /api/checkout`, payment-service `POST /api/charge`, 2026-12-13T09:00Z..2026-12-14T09:00Z.

Conventions: durations are `transaction.duration.us = intDiv(Duration, 1000)` (CH `dur`). `{base}` = the transaction filter set
described in "Common base filter". "Doc" = one transaction (server/consumer span). Shared rules referenced, not repeated:
DC-SHARED (Global & inventory contracts) (environment filter), DC-SHARED (Global & inventory contracts) (kuery filter), DC-SHARED (Global & inventory contracts) (time range inclusive bounds), DC-SHARED (Global & inventory contracts) (processor.event=transaction expression).

### Common base filter (all endpoints below)
```
processor.event = transaction                      (SPAN_SOURCE expression)
AND service.name = {serviceName} AND transaction.type = {transactionType} AND transaction.name = {transactionName}   -- each only if param given
AND @timestamp BETWEEN {start} AND {end}           (gte/lte epoch_millis, both inclusive)
AND environment filter (ENVIRONMENT_ALL = none)    AND kuery
```
Correlation calls never receive `sampleRangeFrom/To` (the drag-selection only filters trace samples). `termFilters` (only on overall_distribution) add `field = value` terms.

---

### DC-TXN-01 Latency distribution histogram + 95th marker
- **Feeds:** APM-TXN-07 (detail page "Latency distribution"), APM-CORR-01 (the same chart on both correlation tabs).
- **Endpoint:** `POST /internal/apm/latency/overall_distribution/transactions`
  body `{serviceName, transactionName, transactionType, kuery, environment, start, end, percentileThreshold: 95, chartType, durationMin?, durationMax?, termFilters?: [{fieldName, fieldValue}]}`.
  `chartType`: `transactionLatency` (detail tab chart), `latencyCorrelations`, `failedTransactionsCorrelations`. The UI always sends `percentileThreshold: 95`.
- **Source:**
  - `latencyCorrelations` / `failedTransactionsCorrelations`: always raw transaction events.
  - `transactionLatency`: `searchMetrics = getSearchTransactionsEvents(auto)`. Probe: any `processor.event=metric` doc in range with `transaction.duration.histogram` (any rollup interval, any metricset) -> use metrics. Metrics path adds filter `exists(transaction.duration.histogram)`, `NOT metricset.interval IN (10m,60m)`, `NOT metricset.name = service_transaction`, duration field = `transaction.duration.histogram`, percentiles omit the HDR option only if the field has an exponential-histogram mapping.
  - Fixture quirk (verified): `service_transaction.10m` docs have the histogram, so the probe says "aggregated", but the 1m rollups are empty, so the metrics query matches 0 docs and the response is `{}` (empty body, no chart). In ClickHouse always read raw `otel_traces` (or a 1m duration-sketch rollup if one exists); there is no need to reproduce the probe.
- **Computation:** three sequential queries (same `{base}`):
  1. Percentile: `percentiles(transaction.duration.us)` HDR 3 significant digits, default percents (1,5,25,50,75,95,99). `percentileThresholdValue = values["95.0"]` (verified 913856 for checkout; CH `quantileExact(0.95)(dur)` is within 0.1 %). `track_total_hits` true. If 0 hits -> `{}` returned (no chart; `percentileThresholdValue` undefined short-circuits everything).
  2. Range steps: `durationMin = max(1, min(dur))`, `durationMax = max(1, max(dur) * 2)` (the x2 is applied here; when `durationMin` and `durationMax` are passed in the request both truthy, they are used as is with `max(1, .)`, no second doubling). 100 log-spaced steps:
     `r[i] = round( durationMin * (durationMax/durationMin) ^ ((i-1)/99) )`, i = 0..99 (d3 `scaleLog().domain([min,max]).range([1,100]).invert(i)`; r[0] is below min, r[1] = min, r[99] = just under max). NaN -> 0. If 0 hits: steps for domain (0,1) (irrelevant, chart empty).
  3. Histogram: `range` agg on duration with ranges `[{to:0},{from:0,to:r0},{from:r0,to:r1},...,{from:r98,to:r99},{from:r99}]` (`from` inclusive, `to` exclusive). The `{to:0}` bucket has no `from` and is dropped. Result = 101 points `{key: from, doc_count}` with keys `[0, r0, r1, ..., r99]`. `totalDocCount = sum(doc_count)`.
  - Failed series (failed-correlation tab only): second call with `termFilters:[{event.outcome, failure}]`, `durationMin/durationMax` copied from the first response, so both series share bucket keys.
- **Comparison:** none.
- **Response shape:**
```ts
type OverallDistribution = {            // {} when no docs
  percentileThresholdValue?: number;    // µs, 95th
  durationMin?: number; durationMax?: number;   // durationMax already doubled
  totalDocCount?: number;
  overallHistogram?: { key: number; doc_count: number }[];   // 101 entries
};
```
  UI: x log scale (`ScaleType.Log`), y log scale, y domain `[0.5, 10^ceil(log10(maxCount))]`, zero counts drawn as `1e-4`, step-after curve, one dashed vertical `95p` line at `percentileThresholdValue`, optional "Current sample" line at the shown sample's duration. Drag selection returns x0/x1 in µs (`sampleRangeFrom/To`).
- **ClickHouse:**
```sql
-- 1. stats (one pass)
SELECT count() n, min(dur) mn, max(dur) mx, quantileExact(0.95)(dur) p95
FROM (SELECT intDiv(Duration,1000) AS dur FROM otel_traces WHERE {base});
-- TS: lo=max(1,mn); hi=max(1,mx*2); bounds[i]=round(lo*(hi/lo)**((i-1)/99)) for i in 0..99
-- 2. histogram; idx = number of bounds <= dur  (0 => key 0, k => key bounds[k-1])
SELECT arrayCount(b -> b <= dur, {bounds:Array(UInt64)}) AS idx, count() AS c
FROM (SELECT intDiv(Duration,1000) AS dur FROM otel_traces WHERE {base} [AND SpanAttributes[k]=v ...termFilters])
GROUP BY idx;
-- TS zero-fills 101 keys: [0, ...bounds]
```
  A rollup table is not required; with a duration-histogram rollup, step 2 could sum the 100 log bins only if the rollup uses the same bounds (it cannot: bounds depend on min/max of the filtered set), so read raw events.
- **Edge cases:** no docs -> `{}`; single distinct duration -> min = max, bounds degenerate (all equal) and everything lands in the last bucket; `durationMin` request value 0 is falsy so the min/max query runs.

---

### DC-TXN-02 Trace samples
- **Feeds:** APM-TXN-08 (pager `1 of 500`), selection from APM-TXN-07 (drag range).
- **Endpoint:** `GET /internal/apm/services/{serviceName}/transactions/traces/samples?environment&kuery&start&end&transactionType&transactionName&transactionId?&traceId?&sampleRangeFrom?&sampleRangeTo?`
- **Source:** raw transaction events.
- **Computation:**
```
filter: {base} AND transaction.sampled = true
        AND (sampleRangeFrom, sampleRangeTo both defined) -> transaction.duration.us BETWEEN from AND to (inclusive)
should: trace.id = {traceId} OR transaction.id = {transactionId}     (score boost only, not a filter)
sort:   _score desc, @timestamp desc
size:   500   (TRACE_SAMPLES_SIZE)  -- no total
```
  Effect: the currently selected sample (matching transactionId/traceId, if it also passes the range filter) sorts first (score 2 vs 0), everything else newest first. When the pair is absent, all scores are 0 -> pure newest-first. `sampled=true` excludes unsampled docs. The first element is the displayed sample unless the URL already holds `transactionId`+`traceId`.
- **Response shape:** `{ traceSamples: { score: number; timestamp: string; transactionId: string; traceId: string }[] }` (verified: 500 items unfiltered; 24 with range 900000..1100000).
- **ClickHouse:**
```sql
SELECT TraceId, SpanId AS transactionId, Timestamp,
       (TraceId = {traceId} OR SpanId = {transactionId}) AS boost
FROM otel_traces WHERE {base} AND {sampled_expr}
  [AND intDiv(Duration,1000) BETWEEN {from} AND {to}]
ORDER BY boost DESC, Timestamp DESC LIMIT 500
```
  `transaction.sampled`: OTel has no flag; SPAN_SOURCE has no mapping. Unverified: use `bitAnd(TraceFlags,1)=1` if `TraceFlags` exists in the exporter schema, else treat all as sampled.
- **Edge cases:** only one of from/to given -> no range filter; empty selection -> empty list (UI shows no sample).

---

### DC-TXN-03 Event metadata (sample Metadata tab / actions)
- **Feeds:** APM-TXN-10 `Metadata` tab.
- **Endpoint:** `GET /internal/apm/event_metadata/{processorEvent: transaction|span|error}/{id}?start&end` (UI passes start = end = the sample's `@timestamp`).
- **Source:** raw event, `size: 1`, `terminate_after: 1`.
- **Computation:** filter `@timestamp BETWEEN start AND end` (a point range, ms precision) AND (`transaction.id = id` | `span.id = id` | `error.id = id OR id = id`); `fields: [{field:"*", include_unmapped:true}]` (every field flattened, each value an array). Then genAI long-text fields (`attributes.gen_ai.input.messages`, `...prompt`, `...output.messages`, `...completion`, `...system_instructions`, `...tool.definitions`, `...tool.call.arguments`, `...tool.call.result`) are back-filled from `_source` when missing/ignored (long strings beyond `ignore_above`). The UI groups keys by first dotted segment.
- **Response:** `{ metadata: Record<string, (string|number|boolean)[]> }` (68 keys for the checkout sample, includes `.text` multi-field duplicates such as `host.name.text`).
- **ClickHouse:** `SELECT * FROM otel_traces WHERE Timestamp = {ts} AND SpanId = {id} LIMIT 1`, then TS flattens `ResourceAttributes`/`SpanAttributes` maps and column values into ECS-like keys per SPAN_SOURCE. The `.text` duplicates are an ES mapping artefact and need not be reproduced. Cap: none.
- **Edge cases:** no hit -> `{metadata: {}}`; timestamp must be passed at full ms precision or the point range misses (in CH match on `TraceId`+`SpanId`, no timestamp, to avoid this).

---

### DC-TXN-04 Custom links (actions menu, reference only)
- **Feeds:** APM-TXN-09 Investigate/actions menu (custom links section, empty here).
- **Endpoint:** `GET /internal/apm/settings/custom_links?service.name&service.environment&transaction.name&transaction.type` (any subset) -> `{customLinks: {id,label,url,filters:[{key,value}]}[]}`.
- **Source:** saved config index `.apm-custom-link` (not telemetry). Query: for each given filter key `bool.should [ term key=value , must_not exists key ]` (a link with no value for that key applies to all), `size 500`, sort `label.keyword asc`. Empty in this fixture. In the rebuild this is a plain config table (`custom_links`) with the same match rule: a link applies when, for every filter key it defines, the value equals the transaction's; unset filter = wildcard. URL templating `{{key}}` is client-side.
- **ClickHouse:** not telemetry, keep in the app DB.

---

### DC-TXN-05 Correlation field candidates
- **Feeds:** APM-CORR-01 both tabs (step 2 of both flows).
- **Endpoint:** `GET /internal/apm/correlations/field_candidates/transactions?serviceName&transactionName&transactionType&kuery&environment&start&end` -> `{ fieldCandidates: string[] }`. Platinum licence check on this route (not on significant_correlations / p_values).
- **Source:** Elasticsearch `_field_caps` on the traces data stream, not a data query.
- **Computation:** `fields:*`, `filters: -metadata,-parent`, `include_empty_fields:false`, `types: keyword, ip, boolean`, `index_filter` = **time range only** (the service/transaction/env/kuery are ignored for candidate discovery, so span-only fields appear too; 58 candidates for checkout, incl. `span.*`, `data_stream.*`, `observer`-free). Then drop names in `FIELDS_TO_EXCLUDE_AS_CANDIDATE` or starting with `observer.`:
```
parent.id trace.id transaction.id @timestamp timestamp.us agent.ephemeral_id ecs.version event.ingested http.response.finished
transaction.duration.us process.pid process.ppid process.parent.pid processor.event processor.name transaction.sampled
transaction.span_count.dropped trace_id span_id parent_span_id name kind status.code status.message trace_state links.trace_id links.span_id
attributes.transaction.{id,name,type,sampled} attributes.processor.event attributes.event.outcome resource.attributes.service.name resource.attributes.agent.name
agent.name http.request.method service.framework.name service.language.name service.name service.runtime.name transaction.name transaction.type
prefix observer.
```
  (`FIELDS_TO_ADD_AS_CANDIDATE` / `cloud.` `labels.` `user_agent.` prefixes do NOT add fields; they only raise sort priority in DC-TXN-07.) Numeric fields never appear (types limited to keyword/ip/boolean), so `http.response.status_code` (numeric) is not a candidate; `transaction.result` is.
  Verified candidate list (checkout): host.hostname, labels.job_name, transaction.result, user_agent.os.version, container.id, labels.job_trigger, kubernetes.namespace, destination.address, user_agent.version, host.name, event.outcome, user_agent.original, cloud.region, span.id, user_agent.name, data_stream.type, tags, span.type, labels.db_operation, ..., service.node.name, service.version, service.environment, url.*, ... (order = ES response order, not sorted).
- **ClickHouse:** there is no schema: candidates are map keys. Recommended (scoped to `{base}`, a strict improvement because fields absent from the group yield no value pairs anyway):
```sql
SELECT DISTINCT k FROM (
  SELECT arrayJoin(arrayConcat(mapKeys(ResourceAttributes), mapKeys(SpanAttributes))) AS k
  FROM otel_traces WHERE {base}) 
-- TS: map OTel key -> ECS name via SPAN_SOURCE table (service.version, cloud.region, ...),
--     add derived columns (event.outcome, transaction.result, labels.*, user_agent.*, url.*, http.*),
--     keep only string/bool/ip-valued keys, apply the exclusion list above, cap at a configurable number (e.g. 200).
```
  Cheaper: run the key discovery on a 100k-row sample (`SAMPLE`/`LIMIT` by `cityHash64(SpanId)`), cache per (service,txn,range) for the session.
- **Edge cases:** field missing in the range -> not listed; `include_empty_fields:false` is the only "has data" check.

---

### DC-TXN-06 Field value pairs (latency flow)
- **Feeds:** APM-CORR-01 latency tab (progress 0.10 -> 0.40).
- **Endpoint:** `POST /internal/apm/correlations/field_value_pairs/transactions` body `{serviceName, transactionName, transactionType, kuery, environment, start, end, fieldCandidates: string[]}` -> `{ fieldValuePairs: {fieldName, fieldValue: string|number}[], errors: any[] }`. Platinum check.
- **Computation:** the UI sends **10 candidates per request**, sequentially; per candidate one ES request (fan-out via `Promise.allSettled`): `terms(field, size = 20)` on `{base}` (ordered doc_count desc, ties by key asc), `track_total_hits:false`. `fieldValue = key_as_string ?? key` (booleans become `"true"/"false"`). Failed candidate requests are collected in `errors` and ignored. Result for checkout: 58 candidates -> 137 pairs (per-field cap 20: `span.id`, `source.domain`, `client.domain` hit 20).
  After all chunks the UI sorts pairs by priority (stable): pairs whose field is in `FIELDS_TO_ADD_AS_CANDIDATE` (`service.version service.node.name service.framework.version service.language.version service.runtime.version kubernetes.pod.name kubernetes.pod.uid container.id source.ip client.ip host.ip service.environment process.args http.response.status_code`) or starts with `cloud.` / `labels.` / `user_agent.` come first; everything else keeps order. Only changes chunking order (and the fallback tie-breaks in DC-TXN-07).
- **ClickHouse:**
```sql
SELECT k AS fieldName, v AS fieldValue, count() AS c
FROM otel_traces ARRAY JOIN {kv_expr} AS kv    -- kv_expr = arrayConcat(arrayZip(mapKeys(ResourceAttributes),mapValues(ResourceAttributes)), arrayZip(mapKeys(SpanAttributes),...), derived pairs)
WHERE {base} AND kv.1 IN {candidates}
GROUP BY kv.1, kv.2
ORDER BY kv.1, c DESC, kv.2
LIMIT 20 BY kv.1;
```
  One query for all candidates replaces the 6 chunked rounds (chunking was only an ES/HTTP load measure).
- **Edge cases:** multi-valued keyword fields (`tags`, `process.args`) -> each element is its own value (ARRAY JOIN over array attributes); empty string values excluded by ES (no doc value) -> filter `v != ''`.

---

### DC-TXN-07 Latency correlations (significant_correlations)
- **Feeds:** APM-CORR-01 "Latency correlations" tab (progress 0.40 -> 1.0), Impact labels.
- **Endpoint:** `POST /internal/apm/correlations/significant_correlations/transactions` body `{serviceName, transactionName, transactionType, kuery, environment, start, end, durationMin, durationMax, fieldValuePairs: {fieldName, fieldValue}[]}` -> `{latencyCorrelations, ccsWarning, totalDocCount, fallbackResult?}`. The UI sends **10 pairs per request**, sequentially, `durationMin/Max` from DC-TXN-01. Server-side includeHistogram defaults to true.
- **Source:** raw transaction events only.
- **Computation (per request; the first three steps are recomputed identically in every chunk, compute once in the port):**
  1. Percentiles `p_k` of duration for k = 2,4,...,98 (49 values, HDR 3 digits), each rounded `Math.round`.
  2. `computeExpectationsAndRanges(p)`: collapse equal neighbours; with step = 0.02:
     ```
     tp = distinct consecutive p values (tp[0] = p[0]);  tf[0]=0.02; for each i>=1: if p[i] != p[i-1] { tp.push(p[i]); tf.push(0.02) } else { tf[last] += 0.02 };  tf.push(0.02)
     edges  = round(tp)                                       // m values
     ranges = [{to:e0},{from:e0,to:e1},...,{from:e_{m-1}}]    // m+1 buckets, [from,to)
     x[0] = tp[0];  x[i] = (tf[i-1]*tp[i-1] + tf[i]*tp[i]) / (tf[i-1]+tf[i]) for i=1..m-1;  x[m] = tp[m-1]     // "expectations", m+1 values
     ```
     (code quirk: when duplicates collapse, `tf.push` of later new values still uses 0.02, not the accumulated mass).
  3. `fractions[i] = count(range_i) / D` over the unfiltered `{base}` group, `D = totalDocCount` = sum of the counts.
  4. For each pair `(field,value)`: counts `c[i]` = docs in `{base} AND field = value` per range. Then
     ```
     mu    = sum_i f_i * x_i
     varX  = sum_i f_i * (x_i - mu)^2
     p     = sum_i c_i / D                      (share of the group that has this value; must be <= 1)
     corr  = [ sum_i (x_i - mu) * c_i / D ] / sqrt( varX * p * (1 - p) )        -- point-biserial Pearson between duration expectation and "doc has value"
     ```
     (ES expression `sum (x_i-mu)(c_i - D f_i p) / D` equals this because sum f_i (x_i-mu) = 0; NaN if varX*p*(1-p) = 0.) A negative value means the value is faster than average.
  5. `ksTest` = `ks_test.less` (bucket_count_ks_test, default `sampling_method = upper_tail`), see "Reference code" for the exact procedure: H1 = the subset's duration CDF lies below the overall CDF (subset stochastically slower); small p = significant. Sampling: 55 fixed CDF probe points `P(i,j) = 0.1(i-1) + 0.05/i + 0.1 j/i, i = 1..10, j = 0..i-1`. `n = min(subsetDocs, 55)`; `n < 23` -> NaN (pair dropped). `n >= 55`: deterministic. `23 <= subsetDocs < 55`: ES draws a **random** subset of `n` of the 55 points 20 times and returns `min(1, exp(mean(ln p_r)))` (a p_r of 0 adds 0, not -inf), so p-values for small groups are non-deterministic run to run (observed 4.8e-11 vs 5.8e-11 for the same pair). A CH port should use a fixed deterministic subset (e.g. the n points nearest evenly spaced) to be reproducible.
  6. A pair is **significant** iff `corr > 0.3 AND ksTest < 0.1` (`CORRELATION_THRESHOLD`, `KS_TEST_THRESHOLD`), checked on non-NaN finite values. For significant pairs only, the pair's histogram over the same 101 log keys as DC-TXN-01 is fetched (`rangeSteps` from `durationMin/durationMax`, raw doc counts, not scaled).
  7. `fallbackResult` (only when the chunk had zero significant pairs): scanning non-significant results in order, `best = first with corr > 0`; replace `best` by `current` only if `current.corr > 0 AND current.ks > best.ks AND current.corr > best.corr` (so it prefers larger corr with *worse* p; effectively noise). Histogram added for it.
- **Client orchestration (chunk results merged):** `latencyCorrelations = concat(all chunk significant)`, sorted by `correlation` desc as they arrive. Chunk fallbacks are collected only from chunks with no significant result; at the end, if the merged list is empty: `fallback = fallbacks.filter(corr > 0).sortDesc(corr)[0]`, shown as one row with `isFallbackResult = true`. Table default sort `correlation desc`; no cap (paginated 5/10/20/50).
- **Impact label (client only):**
  ```
  corr null or < 0     -> none
  isFallbackResult     -> "Very low" (default colour)
  corr <  0.4          -> "Low"      (default)
  corr <  0.6          -> "Medium"   (warning)
  corr <  1            -> "High"     (danger)
  ```
  Displayed `Correlation` = `corr` to 2 decimals. Field value column truncated to 50 chars. Row hover/selection overlays that pair's `histogram` as a third area series (raw counts) over "All transactions".
- **Response shape:**
```ts
type LatencyCorrelation = { fieldName: string; fieldValue: string | number; correlation: number; ksTest: number; histogram?: {key:number; doc_count:number}[]; isFallbackResult?: boolean };
type SignificantResponse = { latencyCorrelations: LatencyCorrelation[]; ccsWarning: boolean; totalDocCount: number; fallbackResult?: LatencyCorrelation };
```
- **Verified results:**
  - checkout-service `POST /api/checkout` (1562 docs, 137 pairs): 11 significant: `transaction.result=HTTP 5xx` 0.8586 (ks 2.1e-18), `event.outcome=failure` 0.8586, then a block at 0.3043 (ks 2.86e-06): `cloud.region=eu-west-1`, `service.node.name=checkout-7d9f4-x5v7w`, `kubernetes.pod.name=...x5v7w`, `container.id`, `host.name=node-eu-1`, `host.hostname`, `kubernetes.node.name`, `url.full`, `url.domain` (all the same 470 docs). `service.version=2.2.0`: corr 0.0959, ks 0.5796 -> NOT significant (it is 70 % of the docs; `2.1.0` has corr -0.0959). So the brief's expected `service.version 2.2.0` signal does not appear for latency; the eu-west-1 / pod x5v7w group does.
  - payment-service `POST /api/charge` (1546 docs, 129 pairs): only `transaction.result=HTTP 5xx` 0.4476 (ks 4.76e-11). `cloud.region=eu-west-1` corr 0.057 (fallback-level).
  - 2026-12-11T09:00Z..2026-12-14T09:05Z window: same sets (checkout block corr 0.337).
- **ClickHouse / TS split:**
  - SQL (3 queries per analysis, independent of pair count): (a) `quantilesExact(0.02,0.04,...,0.98)(dur)` over `{base}`; (b) overall bucket counts + per-pair bucket counts in one pass with `idx = arrayCount(e -> e <= dur, {edges})`:
```sql
SELECT kv.1 AS fieldName, kv.2 AS fieldValue,
       arrayCount(e -> e <= intDiv(Duration,1000), {edges:Array(UInt64)}) AS idx, count() AS c
FROM otel_traces ARRAY JOIN {kv_expr} AS kv
WHERE {base} AND (kv.1, kv.2) IN {pairs:Array(Tuple(String,String))}
GROUP BY fieldName, fieldValue, idx;
-- overall fractions: same without ARRAY JOIN/pairs filter (or SUM over a single field).
```
    (c) significant pairs' 101-bin histograms: same shape with `bounds` from DC-TXN-01, grouped by pair.
  - TS: `computeExpectationsAndRanges`, correlation, KS (reference code below), thresholds, fallback, sort, impact label. All O(pairs x 50).
- **Edge cases:** pair with 0 docs never occurs (pairs come from the same data); `p = 1` (field constant, e.g. `url.path`) -> `p(1-p) = 0` -> NaN -> dropped; a value covering the whole group is therefore never significant. Fewer than 23 docs in the value -> dropped. Fewer than ~50 docs in the group: percentile edges collapse (many duplicates), `m` shrinks; no explicit minimum-docs guard exists (zero docs -> overall distribution is `{}` and the UI shows an empty chart and no table).

---

### DC-TXN-08 Failed transaction correlations (p_values)
- **Feeds:** APM-CORR-01 "Failed transaction correlations" tab (progress 0.15 -> 1.0).
- **Endpoint:** `POST /internal/apm/correlations/p_values/transactions` body `{serviceName, transactionName, transactionType, kuery, environment, start, end, durationMin, durationMax, fieldCandidates: string[]}` -> `{failedTransactionsCorrelations, ccsWarning, fallbackResult?}`. The UI first removes `event.outcome` from the candidates and sends **10 field names per request** sequentially (server runs them with `p-limit(10)`). `fieldCandidates` come from DC-TXN-05 (no value-pairs step; ES finds the values).
- **Source:** raw transaction events.
- **Computation (per candidate field):**
  - foreground = `{base} AND event.outcome = failure`; background = `{base}` (+`processor.event = transaction`). ES `significant_terms(field, p_value:{background_is_superset:true})` with defaults **size 10** and **min_doc_count 3** (both verified: singleton values never returned, cap = 10 values per field). Only terms with score > 0 are returned.
  - For each returned term with `a` = failed docs having the term, `K` = all docs having the term, `n` = all failed docs, `N` = all docs in the group (ES: `doc_count`, `bg_count`, parent `doc_count`, parent `bg_count`): `score = PValueScore(a, n, K, N)` (log-likelihood-ratio test, formula below) and
    ```
    pValue          = exp(-score)
    normalizedScore = 0.5 * clamp((score - 3.912)/2.995, 0, 1) + 0.25 * clamp((score - 6.908)/6.908, 0, 1) + 0.25 * clamp((score - 13.816)/101.314, 0, 1)
    failurePercentage = a / n                    (share of failed docs with the term)
    successPercentage = (K - a) / (N - n)        (share of successful docs with the term)
    doc_count = a ; bg_count = a                 (code bug: bg_count is set to doc_count, K is only used in successPercentage)
    ```
    Anchors: score 3.912 (p 0.02) -> 0; 6.908 (p 0.001) -> 0.5; 13.816 (p 1e-6) -> 0.75; 115.13 (p 1e-50) -> 1.
  - Significant iff `pValue < 0.02` (`ERROR_CORRELATION_THRESHOLD`; score > 3.912). Per request, `fallbackResult` = the non-significant term with the lowest pValue (the first non-significant term seen becomes the fallback and is replaced only by a lower pValue; `normalizedScore` is 0 for all of them).
  - For each significant term a 101-bin histogram (DC-TXN-01 bins from `durationMin/Max`) of docs having `field = term` (all outcomes) is fetched.
- **Client orchestration:** 1) overall_distribution (chartType `failedTransactionsCorrelations`) (progress .05); 2) overall_distribution with `termFilters event.outcome=failure` and the first call's durationMin/Max -> `errorHistogram` (.10); 3) field_candidates (.15); 4) chunks of 10 fields, progress `0.15 + k/chunks*0.75`. Merged significant list sorted by `score` desc; table default sort `normalizedScore desc` (sorting by the `p-value` column sorts by normalizedScore). Only chunks with no significant term contribute a fallback; the best fallback by `normalizedScore` wins (strict `>`, all 0, so the first fallback sticks). If the merged list is empty when loaded = 1 and a fallback exists -> one row with `isFallbackResult = true`.
- **Impact label (client only, by pValue):**
  ```
  isFallbackResult        -> "Very low"
  0 <= p < 1e-6           -> "High"    (danger)
  1e-6 <= p < 0.001       -> "Medium"  (warning)
  0.001 <= p < 0.02       -> "Low"
  otherwise               -> none
  ```
  Columns: Score = `normalizedScore` 2 decimals; Advanced statistics switch adds p-value (`toPrecision(3)`), Failure % and Success % (`(x*100).toFixed(1)%`).
- **Response shape:**
```ts
type FailedCorrelation = { fieldName: string; fieldValue: string|number; doc_count: number; bg_count: number; score: number; pValue: number; normalizedScore: number; failurePercentage: number; successPercentage: number; histogram?: {key:number;doc_count:number}[]; isFallbackResult?: boolean };
type PValuesResponse = { failedTransactionsCorrelations: FailedCorrelation[]; ccsWarning: boolean; fallbackResult?: FailedCorrelation };
```
- **Verified results:** checkout (49 failures of 1562): `transaction.result=HTTP 5xx` score 142.68, p 1.08e-62, normalized 1, failure 100 %, success 0 %. Fallback (no other significant): `host.hostname=node-c` score 0.565, p 0.568, 18/49 failed vs 30.3 % success. payment (93 of 1546): `HTTP 4xx` score 139.21 (67 docs, 72.0 %), `HTTP 5xx` score 33.21 (26 docs, 28.0 %, normalized 0.798). `cloud.region=eu-west-1`: a=48, K=701 -> score 0.854, p 0.426: not significant, so the brief's expected payment eu-west-1 signal does not appear (failure rate 6.8 % vs 5.3 % for us-east-1). `service.version` gives nothing for checkout either.
- **ClickHouse / TS split:**
```sql
-- one pass: n, N and per (field,value) a, K
SELECT kv.1 AS fieldName, kv.2 AS fieldValue, countIf({failure_expr}) AS a, count() AS K
FROM otel_traces ARRAY JOIN {kv_expr} AS kv
WHERE {base} AND kv.1 IN {candidates} AND kv.1 != 'event.outcome'
GROUP BY fieldName, fieldValue
HAVING a >= 3;
-- n, N:  SELECT countIf({failure_expr}), count() FROM otel_traces WHERE {base}
-- {failure_expr} = event.outcome expression from SPAN_SOURCE
```
  TS: `pValueScore(a,n,K,N)` (reference code), drop `a < 3` or `score <= 0`, keep the top 10 terms per field by score (ES `significant_terms` ranks by score), filter `pValue < 0.02`, `normalizedScore`, percentages, sort, impact, fallback. Then SQL for the 101-bin histograms of significant terms only (same shape as DC-TXN-07 (c)).
- **Edge cases:** zero failures -> `n = 0` -> all scores 0 -> no terms, empty list, no fallback (table shows "No significant correlations"); `N - n = 0` (all docs failed) -> score 0 and `successPercentage` divides by 0 (NaN/Infinity). `event.outcome` candidate excluded in the failed flow only; `transaction.result` is a candidate and trivially explains status-code failures (that is the observed top result).

---

### DC-TXN-09 Field value stats (popover "selected term not in top 10")
- **Feeds:** APM-CORR-01 field popover (inspect icon next to a field name).
- **Endpoint:** `GET /internal/apm/correlations/field_value_stats/transactions?serviceName&transactionName&transactionType&kuery&environment&start&end&fieldName&fieldValue&samplerShardSize=5000`. Called only when the popover is open and the selected value is absent from the top-10 list shown by the generic unified-field-list top-values widget (that widget queries the data view directly, not an APM API). Platinum check.
- **Computation:** `{base}` + `filter agg term(fieldName = fieldValue)` -> `doc_count`; with `samplerShardSize > 0` it runs inside `sampler(shard_size = samplerShardSize)` so `topValuesSampleSize = sample.doc_count`, else 0. The UI shows `doc_count / topValuesSampleSize` as a percentage.
- **Response:** `{ fieldName: string; topValues: {key: string|number; doc_count: number}[] /* exactly one */; topValuesSampleSize: number }`.
- **ClickHouse:** `SELECT countIf(kv_matches) AS c, count() AS sample FROM (SELECT ... FROM otel_traces WHERE {base} LIMIT 5000)` (the sampler takes the 5000 best-scoring docs per shard = effectively arbitrary; use `LIMIT` ordered by `cityHash64(SpanId)` for stability). Top-10 values for the field: `topK(10)`.

---

### DC-TXN-10 Client orchestration summary (what the port must keep)
| Item | Latency tab | Failed tab |
|---|---|---|
| Calls (in order) | overall_distribution(latencyCorrelations) -> field_candidates -> field_value_pairs xN -> significant_correlations xM | overall_distribution(failed...) -> overall_distribution(failure termFilter) -> field_candidates -> p_values xK |
| Chunk size | 10 fields per pairs request; 10 pairs per significant request (`lodash.chunk`) | 10 fields per request |
| Progress `loaded` | .05 after overall, .10 after candidates, .10 + k/N*.30 pairs, .40 + k/M*.60 significant | .05, .10, .15, .15 + k/K*.75 |
| Update cadence | state updates debounced 100 ms; `flush()` at stage boundaries; each chunk re-sorts and re-renders the table | same |
| Cancel | `AbortController`; restart on any filter/range change or Refresh | same |
| Fallback shown | only if merged list empty, loaded = 1 | same |
| Empty text | `No significant correlations` ("Correlations are only identified if they have significant impact.") | same |
| Licence | Platinum prompt otherwise (field_candidates, pairs, stats routes enforce it; the scoring routes do not) | same |
Sequential chunks mean wall time grows with candidates/pairs (checkout latency flow: 47 s, ~28 HTTP calls, ~700 ES requests). For the rebuild expose the single-request design below.

### DC-TXN-11 Unified correlations endpoint (existing, same maths, one request)
- `POST /internal/apm/correlations` body `{entityType: transaction|exit_span, metric: latency|failure_rate|throughput|infra_metrics, serviceName, transactionName, transactionType, start, end, environment, kuery, fieldCandidates?, durationMin?, durationMax?, percentileThreshold (95), includeHistogram (false)}`. Not used by the 9.6 UI tabs, but it is the right shape for a CH port: it runs the same pipeline server-side with internal `CHUNK_SIZE = 10`, and returns `{totalDocCount, durationMin, durationMax, fieldCandidates, correlations, fallbackResult, ccsWarning, [overallHistogram, percentileThresholdValue, errorHistogram]}` (0.3-0.7 s for payment).
- latency: dedupe by `fieldName:fieldValue`, sort `correlation desc, fieldName, String(fieldValue)`; failure_rate: sort `normalizedScore desc, pValue asc, fieldName, fieldValue`; excludes `event.outcome`. throughput (not on any UI tab): 20 buckets, `bucketMs = max(60s, ceil(range/20/60s)*60s)`, rate per minute per bucket, Pearson over RPM series of the pair vs the group, `|r| >= 0.3`, top 10 values per field; infra_metrics: candidate set host.name, container.id, kubernetes.{pod.name,namespace,deployment.name,node.name}, cloud.{availability_zone,region,provider,account.id}.

---

### Reference code (TypeScript, verified against live ES output)
```ts
// ---- latency: ranges / expectations (DC-TXN-07 step 2) ----
export function expectationsAndRanges(p: number[], step = 0.02) {
  const tp = [p[0]], tf = [step];
  for (let i = 1; i < p.length; i++) {
    if (p[i] !== p[i - 1]) { tp.push(p[i]); tf.push(step); } else tf[tf.length - 1] += step;
  }
  tf.push(step);
  const edges = tp.map(Math.round);                       // JS Math.round: half up
  const x = [tp[0]];
  for (let i = 1; i < tp.length; i++) x.push((tf[i-1]*tp[i-1] + tf[i]*tp[i]) / (tf[i-1] + tf[i]));
  x.push(tp[tp.length - 1]);
  return { edges, x };                                    // bucket i = [edges[i-1], edges[i]), x.length = edges.length+1
}
// ---- correlation (ES count_correlation) ----
export function correlation(x: number[], f: number[], D: number, c: number[]) {
  const mu = sum(x.map((xi, i) => xi * f[i]));
  const varX = sum(x.map((xi, i) => (xi - mu) ** 2 * f[i]));
  const p = sum(c) / D;
  const cov = sum(x.map((xi, i) => (xi - mu) * (c[i] - D * f[i] * p))) / D;
  const den = varX * p * (1 - p);
  return den === 0 ? NaN : cov / Math.sqrt(den);
}
// ---- KS "less" (ES bucket_count_ks_test, upper_tail sampling) ----
const CDF = [] as number[]; for (let i = 1; i <= 10; i++) for (let j = 0; j < i; j++) CDF.push(0.1*(i-1) + 0.05/i + 0.1*j/i); // 55 pts
export function ksLess(counts: number[], fractions: number[], pts = CDF) {
  const nDocs = sum(counts); if (Math.min(nDocs, 55) < 23) return NaN;
  const cum = (a: number[]) => { const t = sum(a); let s = 0; return a.map(v => (s += v) / t); };
  const Fs = cum(counts), Fr = cum(fractions), xs = counts.map((_, i) => i + 1);
  const interp = (cdf: number[], p: number) => {          // bisectRight clamped to [1, len-1]
    let i = upperBound(cdf, p); i = Math.min(Math.max(i, 1), cdf.length - 1);
    return ((p - cdf[i-1]) * xs[i] + (cdf[i] - p) * xs[i-1]) / (cdf[i] - cdf[i-1]);
  };
  const a = pts.map(p => interp(Fs, p)).sort((u, v) => u - v);   // subset sample
  const b = pts.map(p => interp(Fr, p)).sort((u, v) => u - v);   // overall sample
  const n1 = a.length, n2 = b.length;
  let i = a[0] < b[0] ? 1 : 0, j = a[0] < b[0] ? 0 : 1, D = 0;
  while (i < n1 && j < n2) {
    D = Math.max(D, Math.max(j / n2 - i / n1, 0));         // "less": overall ECDF above subset ECDF
    if (a[i] < b[j]) i++; else if (b[j] < a[i]) j++; else { i++; j++; }
  }
  D = Math.min(Math.max(Math.max(D, Math.max(j / n2 - i / n1, 0)), 0), 1);
  const m = (n1 * n2) / (n1 + n2), c = (n1 + 2*n2) / Math.sqrt(n1 * n2 * (n1 + n2)), t = Math.sqrt(m) * D;
  return Math.min(1, Math.max(Math.exp(-2*t*t - 2*t*c/3), 0));   // exact for subsetDocs >= 55; <55 averages ln p over 20 random point subsets in ES
}
// ---- failed: ES p_value heuristic (x-pack-ml PValueScore, normalize_above unset) ----
export function pValueScore(a: number, n: number, K: number, N: number) {   // a=fg term, n=fg size, K=bg term, N=bg size
  let n11 = a, n1_ = n, n10 = K - a, n0_ = N - n;
  if (n11 * n0_ <= n1_ * n10 || n0_ === 0 || n1_ === 0) return 0;          // not over-represented
  const eps = (v: number) => Math.trunc(Math.max(0.05 * v + 0.5, 1));
  const e1 = eps(n1_), e0 = eps(n0_);
  n11 += e1; n10 += e0; n1_ += e1; n0_ += e0;
  n10 = Math.trunc(Math.min(1.05 * n10, (n11 / n1_) * n0_) + 0.5);
  const lb = (m: number, p: number, k: number) => lgamma(m+1) - lgamma(k+1) - lgamma(m-k+1) + k*Math.log(p) + (m-k)*Math.log1p(-p); // binomial log pmf
  const pool = (n11 + n10) / (n1_ + n0_);
  const llr = lb(n1_, n11/n1_, n11) + lb(n0_, n10/n0_, n10) - lb(n1_, pool, n11) - lb(n0_, pool, n10);
  const pv = chiSq1Survival(2 * llr);                                       // = erfc(sqrt(llr))
  return Math.max(0, -Math.log(Math.max(pv, 2.2250738585072014e-308)));
}
export const normalizedScore = (s: number) =>
  0.5*clamp((s-3.912)/2.995) + 0.25*clamp((s-6.908)/6.908) + 0.25*clamp((s-13.816)/101.314);
```
Notes: `chiSq1Survival(x) = erfc(sqrt(x/2))`; edge `n10` when `n11/n1_*n0_` is the min makes the background "no more than the foreground rate". Binomial edge values p = 0 or 1 give `0*log(0)` = treat as 0.

### ClickHouse mapping notes
- All endpoints read `otel_traces` raw; there is no rollup alternative for correlations (value-level counts over arbitrary attributes). For the DC-TXN-01 chart a rollup is only usable when the log bins are fixed globally, which would change bucket boundaries versus Kibana.
- ECS-name <-> OTel attribute translation (SPAN_SOURCE) is needed in three places: candidate names shown in the table (`cloud.region`, `service.version`, `kubernetes.pod.name`, `host.name`, `container.id`, `service.node.name`, `transaction.result`, `event.outcome`, `labels.*`, `user_agent.*`), the exclusion list, and the kuery filter written by the include/exclude buttons (`field:"value"` / `not field:"value"` appended to `kuery`, URL only; correlations are recomputed).
- The correlation results are insensitive to ES-specific percentile precision; use `quantilesExact` for `edges` and `quantileExact(0.95)` for the marker; histogram bounds are rounded ints.

### Shared helpers used
- bucket-size / interval rules: none (histograms use value bins, not time bins).
- environment filter (ENVIRONMENT_ALL / "Not defined"), kuery filter, time-range bounds (inclusive, epoch_millis), processor.event=transaction expression, event.outcome expression, transaction.sampled, transaction.duration.us = intDiv(Duration,1000), transaction.type expression (SPAN_SOURCE), ECS<->OTel field mapping, license gate (drop in rebuild).
- `termQuery(field, value)` semantics: skip the clause when value is undefined/empty.

### Unresolved / unverified
- Brief's expected signals (checkout `service.version=2.2.0` for latency, payment `cloud.region=eu-west-1`) are NOT produced by the algorithm in this fixture over either window: checkout shows `cloud.region=eu-west-1`/pod `x5v7w` (corr 0.304, 470 docs) instead; payment shows only `transaction.result` 4xx/5xx. Statistical results are exact replays, not a UI screenshot (correlation tabs were never rendered).
- `transaction.sampled` has no OTel source mapping (DC-TXN-02).
- Random KS sampling for 23..54 matching docs makes ES results non-deterministic; port should fix the sample.
- `LongBinomialDistribution.logProbability` internals (large-n handling) not decompiled; the scipy log-pmf port matched ES to ~1e-12 on four cases, including n = 1562.
- Custom links request shape and URL templating were not exercised (no links in fixture).
