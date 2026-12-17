# Re-base: global chrome, service inventory, service groups, top-level Traces (DC-SHARED-01..08, DC-INV-01..09)

Dataset: `findings/SCHEMA.md` (RAW `otel_traces`, SM `otel_metrics_histogram` MetricName `traces.span.metrics.duration` (+ `otel_metrics_sum` `traces.span.metrics.calls`), SG `traces_service_graph_*`; 72 h TTL; no logs; no environment attribute). All SQL below was run against the lab (ClickHouse 26.7, db `otel`), read-only, `max_execution_time=30, max_memory_usage=500000000`. Files: `C:/Users/Ariel/otel-lab/rebase/sql/*.sql` (+ `run.sh`). The lab was young during the runs (RAW data 22:19..22:26 UTC 2026-12-15, 4 SM flushes), so windows are 3-5 minutes; fidelity numbers are for that window.

## Area summary

| DC | source | fidelity vs Kibana | gap |
|---|---|---|---|
| SHARED-01 bucket size | none (client math) | exact; SM floor = 60 s (flush) | RAW can go to 1 s, SM cannot |
| SHARED-02 source choice | rewritten: SM / RAW (+SG for edges) | rule only | no 10m/60m rollups (only the 60 s flush) |
| SHARED-03 environment | SM or RAW (ResourceAttributes) | exact mechanism | lab has NO env attribute: every row is "not defined" |
| SHARED-04 KQL | SM only for resource/service/span-name/kind/status fields, else RAW | exact (own parser) | span-attribute KQL forces RAW |
| SHARED-05 offset | same source as the panel | exact | `1w` impossible (72 h TTL); `1d` only for ranges <= 48 h |
| SHARED-06 impact | RAW | exact | none |
| SHARED-07 avg/p95/p99 | SM (interp.) or RAW | avg exact; p95 -1..+10 %, p99 -10..-9 %; sub-2 ms values collapse | coarse buckets (16 bounds, first bound 2 ms) |
| SHARED-08 failure rate | SM status or RAW status | 0.00088 vs 0.00089 | `http.status >= 500` rule only RAW (0 effect in lab) |
| INV-01 services table | SM (+RAW for client-only services) | lat -0.7..+0.4 % on request services; throughput +-1..3 %; 2 services missing on SM; flagd/cart type split differs | transaction.type is not on SM |
| INV-02 sparklines | SM at bucket >= 60 s (RAW < 60 s) | 300 s bucket: count -2 %, avg latency +1.3 %; 60 s bucket: count +-3 %, latency up to +-13 % | phase of 60 s flush |
| INV-03 traces | RAW only | exact | SM has no parent info |
| INV-04 environments | SM (cheap) or RAW | `[ENVIRONMENT_NOT_DEFINED]` | no env attribute |
| INV-05 time_range_metadata | synthesized from SM/RAW existence | shape kept | 10m/60m always `hasDocs:false` |
| INV-06 fallback_to_transactions | SM/RAW existence | exact rule | none |
| INV-07 has_data / data views | RAW existence | exact | no logs/error table (third event type absent) |
| INV-08 service groups | SM (any span kind) for preview/counts, RAW if `labels.*` | member list identical to RAW | `labels.*`/`agent.name` map to different columns |
| INV-09 custom links | none (app storage) | n/a | n/a |

## Lab observations

- RAW enums: `SpanKind` `Server/Client/Internal/Producer/Consumer`, `StatusCode` `Unset/Ok/Error`. SM enums: `SPAN_KIND_*`, `STATUS_CODE_*`. The contract macros (`SPAN_KIND_SERVER`, `STATUS_CODE_ERROR`) must be re-spelled for RAW.
- Transaction-type attributes differ per runtime: new HTTP `http.request.method` (nodejs frontend 1819, cart, email, quote, shipping), old `http.method` (frontend 703, frontend-proxy cpp 2471, image-provider, telemetry-docs), gRPC `rpc.system` (ad, checkout, flagd, payment, recommendation), newer gRPC `rpc.system.name` (currency cpp, product-catalog go), `messaging.system` (accounting, fraud-detection). `{txn_type}` from the contract (`http.request.method` or `rpc.system`) would label currency and product-catalog spans `unknown`; lab macro below adds `http.method` and `rpc.system.name`. flagd still has 1028 of 2069 SERVER spans with none of these attributes -> `unknown`.
- Server-side roots that are not SERVER/CONSUMER: `frontend-web` (browser, root Client `GET` and Internal `documentLoad`), `load-generator` (root Internal `user_*`), `accounting` (root Internal `order-consumed`, 5005 in 3 min, its Consumer span is a child). Services that exist only through such roots are invisible to SM kind filters.
- Resource: one ResourceAttributes set per service (146 distinct series, 146 distinct `cityHash64(Attributes, ResourceAttributes)`). `deployment.environment(.name)` absent; `service.namespace=opentelemetry-demo`, `service.version=3.2.0` only. `telemetry.sdk.language` missing for `image-provider` and `telemetry-docs` (agent name NULL; Kibana would also omit `agentName`).
- SM series carry `collector.instance.id` and the first flush of a series is `Value=0` (counted from `StartTimeUnix` on the next flush: first delta carries everything since start). SM flush phase here is :58.9 each minute; one flush row per series per flush (146 rows/min = 210 k rows/day, 630 k per 72 h). RAW ingests ~8.2 k spans/min (12 M/day), roots ~2.9 k/min.
- SM `Min/Max` are 0 (not recorded). SM `Sum` unit ms; `Count` is expected to equal the `calls` counter (spot check: frontend `GET /api/cart` Unset, histogram Count 151 at the 22:23:58 flush; the `calls` row was not re-queried, UNVERIFIED), so the `otel_metrics_sum` table is not used for inventory panels.
- SG ServiceName/ResourceAttributes are empty (no env/version/agent on edges).

## Shared macros (lab spellings)

```sql
-- RAW (otel.otel_traces)
{is_txn}   := (ParentSpanId = '' OR SpanKind IN ('Server','Consumer'))
{root_txn} := ParentSpanId = ''
{env}      := coalesce(nullIf(ResourceAttributes['deployment.environment.name'],''), nullIf(ResourceAttributes['deployment.environment'],''), '')
{dur_us}   := intDiv(Duration, 1000)
{outcome}  := if(StatusCode='Error' OR (SpanKind='Server' AND toUInt16OrZero(SpanAttributes['http.response.status_code']) >= 500)
                 OR (SpanKind='Client' AND toUInt16OrZero(SpanAttributes['http.response.status_code']) >= 400), 'failure', 'success')
{txn_type} := multiIf(SpanKind='Consumer','messaging',
                 mapContains(SpanAttributes,'http.request.method') OR mapContains(SpanAttributes,'http.method')
                 OR mapContains(SpanAttributes,'rpc.system') OR mapContains(SpanAttributes,'rpc.system.name'),'request',
                 mapContains(SpanAttributes,'messaging.system'),'messaging','unknown')
{agent}    := concat('opentelemetry/', ResourceAttributes['telemetry.sdk.language'])      -- NULL when the language is ''

-- SM (otel.otel_metrics_histogram, MetricName='traces.span.metrics.duration')
{sm_txn}   := Attributes['span.kind'] IN ('SPAN_KIND_SERVER','SPAN_KIND_CONSUMER')      -- NOT the same set as RAW {is_txn}: no root-only spans
{sm_type}  := if(Attributes['span.kind']='SPAN_KIND_CONSUMER','messaging','request')    -- approximation
{sm_fail}  := Attributes['status.code']='STATUS_CODE_ERROR'

-- SM_DELTA: cumulative -> per-flush deltas (series = ServiceName+Attributes+ResourceAttributes+StartTimeUnix)
-- needs 120 s of look-back before {from} so the first in-range flush has a predecessor; a new StartTimeUnix is a new partition
-- (collector restart / series first seen) so its first delta = Value - 0 (default of lagInFrame); greatest(...,0) guards resets.
SELECT ServiceName, Attributes, ResourceAttributes, TimeUnix,
       greatest(Count - lagInFrame(Count,1,0) OVER w, 0) AS dcnt,
       Sum - lagInFrame(Sum,1,0) OVER w AS dsum,                                   -- ms
       arrayMap((c,p)->toInt64(c)-toInt64(p), BucketCounts, lagInFrame(BucketCounts,1,arrayWithConstant(17,toUInt64(0))) OVER w) AS dbuckets
FROM otel.otel_metrics_histogram
WHERE MetricName='traces.span.metrics.duration' AND TimeUnix > {from} - INTERVAL 120 SECOND AND TimeUnix <= {to}
WINDOW w AS (PARTITION BY ServiceName, Attributes, cityHash64(ResourceAttributes), StartTimeUnix ORDER BY TimeUnix ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)
-- outer query then filters TimeUnix > {from}. A flush at T covers (T-60s, T]; assign it to bucket floor(T - 30 s) (midpoint rule, >= 50 % overlap with the true bucket).
```

---

### DC-SHARED-01 Bucket size rule

- **Source:** none for the formula (computed in the client; unchanged: `calculateAuto.near`, `numBuckets` 20/50/100, table of DC-SHARED-01 in the original contract stays valid). Source-dependent part: the floor. SM `minBucketSize = 60` always (flush grain; identical to Kibana's rollup floor, so the original `max(bucket, rollupSeconds)` rule applies with `rollupSeconds = 60`). RAW floor = 1 s.
- **SQL:** bucket key and gap fill are unchanged (RAW):

```sql
toUnixTimestamp(toStartOfInterval(Timestamp, INTERVAL {bucket:UInt32} SECOND)) AS b ... ORDER BY b WITH FILL STEP {bucket:UInt32}
-- SM: toUnixTimestamp(toStartOfInterval(TimeUnix - INTERVAL 30 SECOND, INTERVAL {bucket:UInt32} SECOND))
```
  Run (`inv02_raw.sql`, 6 min, bucket 60): 6 rows `b = 1797373260 .. 1797373560` (epoch-aligned, step 60). SM same window: 4 rows `1797373320 .. 1797373500`.
- **Fidelity:** keys identical to ES (epoch aligned). SM bucket = flush midpoint, so a 60 s SM bucket holds the right data to within one flush phase (see INV-02 numbers); with a 20-point inventory over 24 h (3600 s) the misattribution is <= 30 s/3600 s = 0.8 %.
- **Gap:** none. Option: if sub-minute precision is wanted on SM, set the spanmetrics `metrics_flush_interval` to 15 s (more rows: x4).

---

### DC-SHARED-02 Source choice rule (replaces rollup selection)

- **Source:** the choice itself. Candidates: SM (60 s flush, all span kinds, resource attrs), RAW, SG (edges, other areas). `time_range_metadata` response shape is kept (INV-05) so the UI code is unchanged.
- **Rule (replaces `getPreferredBucketSizeAndDataSource`):**

```
input: bucketSizeInSeconds b, kuery AST, panel kind, [start,end]
SG   : panel is a dependency / service-map edge panel -> SG (no env, no version, no kuery except client/server/connection_type).
SM   : b >= 60                                   (else RAW)
       AND start >= first SM flush in table       (else RAW)
       AND every kuery field is in SM_FIELDS      (else RAW)
       AND panel needs only count / sum / histogram / status / span-name / kind
RAW  : otherwise.  bucketSizeInSeconds' = max(b, 60) when SM else b.
SM_FIELDS = service.name, transaction.name (=span.name), span kind, status/event.outcome (STATUS_CODE_ERROR only),
            transaction.type (approx: kind), any ResourceAttributes key (service.version, service.instance.id, host.name,
            container.id, telemetry.sdk.language / agent.name / service.language.name, environment when set)
RAW-only    : http.*, rpc.*, db.*, url.*, labels.* (= span attributes), transaction.duration.us thresholds, root-only (ParentSpanId),
              errors/exceptions, trace ids, bucket < 60 s.
```
  Mapping to the unchanged response: `serviceTransactionMetric`/`transactionMetric` -> SM (rollupInterval `1m`, 10m/60m `hasDocs:false` so the original selector "largest interval <= bucket else 1m" always yields 1m), `transactionEvent` -> RAW.
- **Why (numbers):** SM 146 rows/min vs RAW 8.2 k spans/min: a 24 h inventory reads 210 k SM rows vs 12 M RAW rows; 72 h: 630 k vs 37 M. Both are correct to <= 3 % on counts (INV-01/02).
- **Hybrid:** services whose only transactions are root non-SERVER/CONSUMER spans (frontend-web, load-generator) are absent from `{sm_txn}`. Rule: query SM for SERVER/CONSUMER, then RAW (`ParentSpanId=''`, `ServiceName NOT IN {sm_services}`) for the rest and UNION (see INV-01, RAW+SM mix).
- **Duration field:** SM `Sum/Count` (avg) or bucket interpolation (percentiles); RAW `intDiv(Duration,1000)`. `useDurationSummary` is always true on SM.
- **Fidelity vs Kibana:** the 60 s flush adds up to 60 s lag: a window ending at `T` misses spans in `(last flush, T]` (here 3-4 s of data stays in the collector; measured n 2270 vs RAW 2243 for the 3 min window, +1.2 %).
- **Gap / option:** extra rollup tiers need MVs (not available). Option for a larger source: spanmetrics `dimensions` (http.request.method, http.response.status_code, rpc.system) would move transaction.type, http status and failure by status onto SM; `aggregation_cardinality_limit` default none.

---

### DC-SHARED-03 Environment filter

- **Source:** SM or RAW, via `ResourceAttributes['deployment.environment.name'|'deployment.environment']` (SM keeps the span resource, verified `service.name`, `service.version` etc. present). SG: not possible.
- **SQL:** unchanged `{env_filter}`; on SM use `ResourceAttributes[...]` in place of `{env}`.

```sql
SELECT distinct coalesce(nullIf(ResourceAttributes['deployment.environment.name'],''), nullIf(ResourceAttributes['deployment.environment'],''), '') e
FROM otel.otel_metrics_histogram WHERE MetricName='traces.span.metrics.duration' AND TimeUnix > now() - INTERVAL 30 MINUTE
```
  Result: 1 row `''` (727 of 727 SM rows in 30 min have no environment).
- **Fidelity:** mechanism exact. In this lab `ENVIRONMENT_ALL` and `ENVIRONMENT_NOT_DEFINED` return the same rows; any named environment returns nothing.
- **Gap / option:** set `deployment.environment.name` on the SDKs (`OTEL_RESOURCE_ATTRIBUTES`) or in the collector with a `resource` processor `{key: deployment.environment.name, value: production, action: upsert}` — it lands in RAW `ResourceAttributes` and in SM `ResourceAttributes`; no spanmetrics `dimensions` change needed. SG remains env-less (add `dimensions` is not possible for resource attrs there; a processor-set resource is not copied onto edges).

---

### DC-SHARED-04 KQL -> filter

- **Source:** per field (field map below); any RAW-only field forces RAW for the whole panel (rule in DC-SHARED-02). KQL parser/AST unchanged (backend).
- **Field map (Kibana field -> RAW / SM):**

| Kibana field | RAW | SM |
|---|---|---|
| `service.name` | `ServiceName` | `ServiceName` |
| `transaction.name` | `SpanName` | `Attributes['span.name']` |
| `transaction.type` | `{txn_type}` | approx `{sm_type}` (request/messaging); exact needs RAW |
| `service.environment` | `{env}` | `ResourceAttributes[...]` |
| `service.version`, `host.name`, `container.id`, `service.instance.id`, `service.namespace` | `ResourceAttributes[k]` | same |
| `agent.name` | `{agent}` | `concat('opentelemetry/', ResourceAttributes['telemetry.sdk.language'])` |
| `service.language.name` | `ResourceAttributes['telemetry.sdk.language']` | same |
| `event.outcome` | `{outcome}` | `{sm_fail}` (failure only) |
| `transaction.duration.us` > n | `{dur_us}` | RAW only |
| `labels.*`, `http.*`, `rpc.*`, `url.*`, `db.*` | `SpanAttributes[k]` | RAW only |
| `trace.id`, `transaction.id` | `TraceId`, `SpanId` | RAW only |

- **Fidelity:** exact case-sensitive match both ways. `service.name:frontend and transaction.type:request` on SM = `ServiceName='frontend' AND kind='SPAN_KIND_SERVER'`: same rows as RAW only for services where every SERVER span is typed `request` (flagd/currency/product-catalog differ, see INV-01).
- **Gap:** none to implement. Group KQL (`validateServiceGroupKuery`) limits fields to `agent.name`, `service.name`, `service.environment`, `service.language.name`, `labels.*`; here `labels.*` is a span attribute (RAW), the rest are resource-level (SM-safe).

---

### DC-SHARED-05 Comparison offset alignment

- **Source:** same source as the panel (SM or RAW); both periods must use the same source and bucket.
- **SQL (`offset.sql`, SM, 1 UNION):** current rows `x = bucket_ts*1000`; previous rows read `[from-off, to-off]` and output `x = bucket_ts*1000 + off`; the look-back for deltas also moves by `off`. 
- **Fidelity:** arithmetic identical to Kibana (`startWithOffset = start - offset`). Bucket grid built from the shifted range.
- **Gap:** retention. TTL 72 h: `offset=1d` works when `now - start + 1d <= 72 h` i.e. ranges up to ~48 h (inventory default 24 h -> fine); `offset=1w` and "period before" for ranges > 36 h return empty `previousPeriod`. The UI default (>= 36 h -> `1w`) must be changed to `1d` (or hide Comparison above 48 h). Option: raise the exporter TTL to 8 d (`ttl: 192h`) if week-over-week is needed.
- Run result: NOT RUN. The Docker daemon stopped answering during the session (all `docker exec` hang), so `sql/offset.sql` is written but unexecuted (UNVERIFIED); the same SM_DELTA/bucket code ran fine in INV-02 without the shift.

---

### DC-SHARED-06 Impact formula

- **Source:** RAW (traces list is root-only, DC-INV-03). Identical SQL to the original (`sum({dur_us})`, window min/max).
- **Run:** `inv03.sql` 3 min window: 25 groups, impact 100 (accounting `order-consumed`, sum 152,794,174 us), 62.74, 42.75, 31.04, 25.32 ... 0 for the smallest.
- **Fidelity:** exact formula. Differs from Kibana only in data: with RAW, `sum` is exact; Kibana used histogram values.
- **Gap:** none.

---

### DC-SHARED-07 Latency aggregation avg / p95 / p99

- **Source:** avg: SM exact (`sum(dsum)/sum(dcnt)`), p95/p99: SM bucket interpolation (`sumForEach(dbuckets)` + linear interpolation inside the bucket; open last bucket capped at 15000 ms) or RAW `quantileTDigest` / `quantileExact`.
- **SQL (SM, `pct.sql`):**

```sql
-- c = sumForEach(dbuckets) over the window (17 counts), bd = [2,4,6,8,10,50,100,200,400,800,1000,1400,2000,5000,10000,15000]
-- cum = arrayCumSum(c); i = arrayFirstIndex(x -> x >= q*arraySum(c), cum)
-- value_ms = if(i>16, bd[16], lo + (bd[i]-lo) * (q*n - prev_cum) / c[i])  with lo = if(i=1,0,bd[i-1]), prev_cum = if(i=1,0,cum[i-1])
```
  RAW: `quantileTDigest(0.95)(Duration/1e6)` (`pct_raw.sql`).
- **Result (3 min window, SERVER spans, SM interpolation vs RAW exact, ms):**

| service | n SM/RAW | p95 SM | p95 RAW | err | p99 SM | p99 RAW | err |
|---|---|---|---|---|---|---|---|
| frontend-proxy | 2356/2362 | 748.4 | 709.4 | +5.5 % | 3557.6 | 3895.8 | -8.7 % |
| frontend | 2270/2243 | 957.7 | 901.9 | +6.2 % | 1912.6 | 1882.4 | +1.6 % |
| product-catalog | 838/835 | 1235.7 | 1242.8 | -0.6 % | 1887.3 | 1719.4 | +9.8 % |
| recommendation | 134/133 | 778.5 | 709.9 | +9.7 % | 1332.0 | 1248.6 | +6.7 % |
| flagd | 1880/1883 | 1.95 | 0.289 | +1.7 ms abs | 3688.4 | 4114.8 | -10.4 % |
| image-provider, currency, quote | | 1.9 | 0.00-0.05 | <= 1.9 ms abs | 1.98 | 0..0.09 | <= 2 ms abs |

  RAW `quantileTDigest` vs `quantileExact`: p95 711.2 vs 709.4 (0.25 %), 902.9 vs 901.9; TDigest is effectively exact here. avg: SM vs RAW within 1 % (INV-01).
- **Fidelity vs Kibana:** Kibana p95 on the APM histogram ~1 % error; SM interpolation error here is -10 % .. +10 % for values > 2 ms, up to a full first bucket (2 ms) for sub-2 ms services. Values > 15 s are clamped to 15000 ms.
- **Gap / option:** finer bounds: spanmetrics `histogram.explicit.buckets: [1ms, 2ms, 5ms, 10ms, 25ms, 50ms, 100ms, 250ms, 500ms, 1s, 2.5s, 5s, 10s, 30s]` (or `exponential` histogram: `otel_metrics_exponential_histogram` table exists) cuts the error to a few %. Otherwise use RAW for p95/p99 when range <= 1 h (RAW cost ok) and SM above.

---

### DC-SHARED-08 Failure rate

- **Source:** SM: `sumIf(dcnt, status.code='STATUS_CODE_ERROR') / sum(dcnt)`. RAW: `{outcome}`. SM cannot see `http.response.status_code >= 500` on Unset spans.
- **SQL:** SM `sumIf(dcnt, Attributes['status.code']='STATUS_CODE_ERROR') / nullIf(sum(dcnt),0)`; RAW `countIf({outcome}='failure') / nullIf(count(),0)` (every span is success or failure; `Ok` and `Unset` both success).
- **Fidelity:** frontend 0.000881 (SM, 2270) vs 0.000892 (RAW, 2243); recommendation 0.007463 vs 0.007519; frontend-proxy 0.000424 vs 0.000423. The http>=500 rule is a no-op in the lab (SERVER spans with 5xx carry `StatusCode=Error`: 1 span `Server/Error/500`; 2 `Unset/422` are 4xx and correctly not failures).
- **Gap:** none in lab; for SDKs that leave 5xx Unset, add `http.response.status_code` as spanmetrics dimension, or use RAW.

---

### DC-INV-01 Service inventory table

- **Source:** RAW+SM mix. SM for services with SERVER/CONSUMER series when no span-level KQL and bucket-independent (table uses the whole range); RAW for (a) KQL needing span fields, (b) services without SERVER/CONSUMER spans (frontend-web, load-generator), (c) exact `transaction.type`.
- **SQL (SM, `inv01_sm.sql`):** SM_DELTA CTE, then

```sql
g AS (SELECT ServiceName service, {sm_type} ttype, sum(dcnt) cnt, sum(dsum)*1000/sum(dcnt) lat, sumIf(dcnt,{sm_fail}) failed
      FROM d WHERE TimeUnix > {from} AND {sm_txn} AND {env_filter_sm} AND ({kql_sm}) AND positionCaseInsensitive(ServiceName,{q})>0
      GROUP BY service, ttype HAVING cnt>0)
SELECT service serviceName, argMax(ttype,(toUInt8(ttype IN ('request','page-load','mobile')),cnt)) transactionType,
       argMax(lat,...) latency_us, argMax(failed/cnt,...) transactionErrorRate, argMax(cnt,...)/(dateDiff('second',{from},{to})/60) throughput
FROM g GROUP BY service ORDER BY sum(cnt) DESC LIMIT 1001
```
  Environments array: `arrayFilter(e->e!='', groupUniqArray({env}))` (empty here); `agentName` = `{agent}` (NULL -> omit). RAW query = `inv01_raw.sql` (original query re-spelled with the lab macros). Result SM: 17 rows; RAW: 19 rows (adds frontend-web, load-generator). Rows (SM window `(22:21:58.9, 22:24:58.9]`, RAW same window):

| service | type SM/RAW | latency us SM | RAW | tpm SM | RAW | err SM | err RAW |
|---|---|---|---|---|---|---|---|
| accounting | messaging/messaging | 100.04 | 99.59 | 1668.3 | 1668.3 | 0 | 0 |
| frontend-proxy | request | 142,915 | 143,563 | 785.3 | 787.3 | 0.000424 | 0.000423 |
| frontend | request | 156,264 | 157,341 | 756.7 | 747.7 | 0.000881 | 0.000892 |
| flagd | request | 86,315 | 163,966 | 626.7 | 323.3 | 0 | 0 |
| product-catalog | request | 382,455 | 382,397 | 279.3 | 278.3 | 0 | 0 |
| cart | request | 1,633 | 1,529 | 78.0 | 91.3 | 0 | 0 |
| recommendation | request | 258,379 | 259,000 | 44.7 | 44.3 | 0.00746 | 0.00752 |
| fraud-detection | messaging | 968,732 | 968,728 | 62.0 | 62.0 | 0 | 0 |
| frontend-web, load-generator | absent | | 44,534 / 3,190 | | 501.7 / 5.0 | | |

- **Fidelity vs Kibana:** services with a clean SERVER type: latency within 1 %, tpm within 1.3 %, error rate within 3 % relative. Differences: (1) flagd: RAW `request` bucket excludes 1028 SERVER spans without http/rpc attributes (typed `unknown`), SM cannot tell: 626.7 vs 323.3 tpm, latency 86 ms vs 164 ms; (2) cart: RAW `request` also counts root Client `GET` spans (`ParentSpanId=''` with http attrs): tpm 91.3 vs 78; (3) services with only client/internal roots missing on SM (2 of 19); (4) `_other` row never exists (no overflow). `maxCountExceeded` false.
- **Gap / option:** (1) is a typing artefact of the SDKs (flagd emits no semconv attrs on some spans), RAW has the same data but classifies it `unknown`; to make SM equal RAW, add spanmetrics `dimensions: [http.request.method, http.method, rpc.system, rpc.system.name]` (adds ~2-3 series per span name); then `{txn_type}` is available on SM. For (2)/(3) use the hybrid with RAW.

---

### DC-INV-02 Service inventory sparklines (`detailed_statistics`)

- **Source:** SM for `bucketSizeInSeconds >= 60` (always true for inventory: 24 h/20 = 3600 s); RAW for < 60 s or span-level KQL.
- **SQL:** `inv02_sm.sql`, `inv02_raw.sql` (SM_DELTA + `toStartOfInterval(TimeUnix - 30 s, bucket)` + `WITH FILL STEP {bucket}`; throughput `sum(dcnt)/({bucket}/60)`; latency `sum(dsum)*1000/sum(dcnt)`; error `sumIf(dcnt, fail)/sum(dcnt)`; empty bucket -> NULL via `nullIf`). Transaction-type pick as DC-INV-01.
- **Result:** frontend 60 s buckets, 4 complete SM buckets vs RAW: cnt 747/743 (+0.5 %), 758/781 (-2.9 %), 765/741 (+3.2 %), 706/732 (-3.6 %); avg latency us 143.1k/145.6k (-1.7 %), 138.6k/156.5k (-11.4 %), 186.5k/165.3k (+12.9 %), 161.8k/168.5k (-4.0 %). 300 s buckets (complete bucket): frontend cnt 2270/2318 (-2.1 %), lat 156.3k/154.3k (+1.3 %), err 0.00088/0.00086; cart cnt 234/236, lat 1633/1634 (-0.06 %).
- **Fidelity:** at the inventory's real bucket sizes (>= 300 s) error is <= ~2 % on count and latency; 60 s buckets (ranges <= 1 h) show up to 13 % latency noise because a flush covers `(T-60, T]` and the phase vs RAW minute boundaries is arbitrary. Partial current bucket understates tpm (same as Kibana).
- **Gap / option:** for ranges <= 1 h use RAW (cheap: 1 h = 0.5 M rows) or reduce spanmetrics `metrics_flush_interval` (e.g. 15 s).

---

### DC-INV-03 Traces list

- **Source:** RAW only. SM has no parent id, so the root predicate cannot be applied; the Kibana path (transaction metric docs with `transaction.root`) has no equivalent.
- **SQL:** `inv03.sql` (original with `ParentSpanId=''`, `{txn_type}` lab macro, window impact). `Timestamp` bounds are exclusive-left in the run; use `>= {start} AND <= {end}`.
- **Result:** 3 min window: 8,777 root spans, 25 groups. Top: accounting `order-consumed` (avg 30.5 ms, 1668 tpm, impact 100), load-generator `browser_add_to_cart` (3.42 s, 9.3 tpm, 62.7), frontend-web `GET` (45.7 ms, 476 tpm, 42.7), load-generator `user_ask_agent` (31.0), frontend-web `documentLoad` (25.3).
- **Fidelity:** root span semantics are the same as Kibana's `transaction.root=true`; unlike Kibana's fixture the list is non-empty. Roots include browser/loadgen spans (`transactionType unknown` for Internal roots).
- **Gap:** RAW cost scales with roots: ~2.9 k/min = 4.2 M/day; ordering key `(ServiceName, SpanName, toDateTime(Timestamp))` helps only with a service filter. Option: restrict page default to <= 24 h or add an MV (not allowed here).

---

### DC-INV-04 Environments list

- **Source:** SM (any span kind): `SELECT DISTINCT {env} ... FROM otel_metrics_histogram` (cheap, 146 rows/min); RAW alternative.
- **SQL:** see DC-SHARED-03; `hasUnset` = `SELECT 1 ... WHERE {env}='' LIMIT 1`.
- **Result:** `environments = []`, `hasUnset = true` -> `["ENVIRONMENT_NOT_DEFINED"]`.
- **Fidelity:** exact.
- **Gap / option:** DC-SHARED-03 (resource processor).

---

### DC-INV-05 time_range_metadata

- **Source:** SM / RAW existence checks, shape unchanged.
- **SQL:**

```sql
SELECT count()>0 FROM (SELECT 1 FROM otel.otel_metrics_histogram WHERE MetricName='traces.span.metrics.duration'
                       AND TimeUnix BETWEEN {from} AND {to} [AND {kql_sm}] LIMIT 1);      -- SM hasDocs (1m)
SELECT count()>0 FROM (SELECT 1 FROM otel.otel_traces WHERE Timestamp BETWEEN {from} AND {to} [AND {kql}] LIMIT 1);   -- RAW
```
  Returned: `[{serviceTransactionMetric,1m,hasDocs:SM,hasDurationSummaryField:true},{...,10m,false},{...,60m,false},{transactionMetric,1m,SM,true},{transactionMetric,10m,false},{transactionMetric,60m,false},{transactionEvent,none,RAW,false}]`.
- **Result:** 30 min window: SM `1`, RAW `1`, kql `service.name:frontend` on SM `1`; SG `traces_service_graph_request_total` exists in range.
- **Fidelity:** shape exact; `isUsingServiceDestinationMetrics` = SG existence for dependency pages (true here).
- **Gap:** none. A kuery with a RAW-only field makes the SM `hasDocs` false (go RAW), matching DC-SHARED-02.

---

### DC-INV-06 fallback_to_transactions

- **Source:** SM/RAW existence.
- **Rule:** `fallbackToTransactions = (no SM docs in range for the kuery) AND (RAW has transactions)`; `searchAggregatedTransactions = SM has docs`. In the lab: `false` for any range with data inside 72 h (SM exists since the collector started), `true` for ranges before the first SM flush that still have spans (only the first minutes of the collector's life).
- **Fidelity:** exact semantics; `auto` config only.
- **Gap:** none.

---

### DC-INV-07 has_data, data views, onboarding

- **Source:** RAW.
- **SQL:** `SELECT 1 FROM otel.otel_traces WHERE Timestamp >= toStartOfHour(now() - INTERVAL 24 HOUR) LIMIT 1` -> returned 1 row (`hasData: true`); fallback without the predicate. No `otel_logs` table (no logs pipeline): error/log event type contributes nothing; metrics event type = `otel_metrics_*` existence.
- **Static endpoints:** `data_view/static` -> `{created:false, reason:"not applicable"}`; `index_pattern` -> table names (`otel.otel_traces`, `otel.otel_metrics_histogram`, ...); `fleet/has_apm_policies` -> `false`.
- **Fidelity:** exact. **Gap / option:** logs pipeline (filelog/otlp logs -> clickhouse exporter) if "errors from logs" are wanted; spans carry exceptions in `Events.Name='exception'` instead.

---

### DC-INV-08 Service groups

- **Source:** SM (any span kind, so frontend-web and load-generator are included, 19 services) for preview/counts when the group KQL only uses `service.name`, `service.environment`, `agent.name`, `service.language.name` (all ResourceAttributes/ServiceName); RAW when `labels.*` is used (span attribute).
- **SQL (`prev.sql`):**

```sql
SELECT ServiceName, arrayFilter(e->e!='', groupUniqArray(env)) environments, any(agent) agentName FROM (
  SELECT ServiceName, {env} env, if(ResourceAttributes['telemetry.sdk.language']='',NULL,concat('opentelemetry/',ResourceAttributes['telemetry.sdk.language'])) agent
  FROM otel.otel_metrics_histogram WHERE MetricName='traces.span.metrics.duration' AND TimeUnix BETWEEN {from} AND {to} AND ({kql_sm}))
GROUP BY ServiceName ORDER BY ServiceName LIMIT 500
-- counts: SELECT uniqExactIf(ServiceName, {g1_kql_sm}) g1, ... FROM otel.otel_metrics_histogram WHERE MetricName=... AND TimeUnix >= now() - INTERVAL 24 HOUR
```
- **Result:** preview 19 rows (accounting dotnet, ad java, cart dotnet, checkout go, currency cpp, email ruby, flagd go, fraud-detection java, frontend nodejs, frontend-proxy cpp, frontend-web webjs, image-provider NULL, load-generator python, payment nodejs, product-catalog go, quote php, recommendation java, shipping rust, telemetry-docs NULL); counts query: `ILIKE 'front%'` 3, language `go` 3, language starting `j` 3 (java x3).
- **Fidelity:** member list equal to RAW service list; `environments: []` for all (no env). No `_other`.
- **Gap:** none. Group storage = app table (no CH).

---

### DC-INV-09 Custom links

- **Source:** n/a (app-owned storage; no telemetry source). Nothing to rebase.
- **Fidelity / gap:** n/a; URL variables `{{service.name}}` etc. come from the transaction document (RAW span row, map columns).

---

## Collector options (user decisions, not applied)

1. `resource` processor: `deployment.environment.name` (DC-SHARED-03, INV-04) — gives Environment filter on RAW+SM.
2. spanmetrics `dimensions: [http.request.method, http.method, rpc.system, rpc.system.name, http.response.status_code]` — moves transaction.type, http failure and most KQL onto SM.
3. spanmetrics histogram bounds finer than [2,4,...,15000] ms (or exponential histograms) — p95/p99 error from +-10 % to a few %; `metrics_flush_interval` 15 s for sub-minute sparklines.
4. exporter TTL > 72 h if `1w` comparison is required.
5. logs pipeline only if error/log panels are required.
