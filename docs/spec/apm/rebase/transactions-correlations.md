# Re-base: AREA TXN (latency distribution, trace samples, correlations) on the OTel collector dataset

Contracts: `kibana-apm/probe/contracts/transactions-correlations.md` (DC-TXN-01..11). Dataset: `findings/SCHEMA.md`.
All queries run against `otel-lab-clickhouse` (CH 26.7), db `otel`. Lab was ~4 min old when run (data from ~22:19 lab clock),
so windows are 20-30 min and groups are small; sample group = `frontend` / `GET` / Server (1975-1984 docs, 3 status codes, ~12 routes).
Every query below carries `SETTINGS max_execution_time=30, max_memory_usage=500000000`.

## Area summary

| DC | Source | Fidelity | Gap |
|---|---|---|---|
| DC-TXN-01 distribution + p95 | RAW (SM only as a coarse fallback: 17 bins, p95 +5 %) | RAW exact | none for RAW; SM loses per-event data (see section) |
| DC-TXN-02 trace samples | RAW | exact except `sampled` | no `transaction.sampled`; no `TraceFlags` column. Treat all as sampled |
| DC-TXN-03 event metadata | RAW | exact | none (look up by TraceId+SpanId) |
| DC-TXN-04 custom links | app DB | n/a | not telemetry |
| DC-TXN-05 field candidates | RAW (map keys) | superset-free: 37 keys for the sample group vs 58 in Kibana (ES mapped fields) | OTel-name to ECS-name mapping is TS work |
| DC-TXN-06 value pairs | RAW | exact (top-20 per key) | none |
| DC-TXN-07 latency correlations | RAW (+TS) | maths identical; 0.77 s end to end | few distinct values in the young lab (1 version, 1 host) |
| DC-TXN-08 failed correlations | RAW (+TS) | maths identical | only 2-4 failed docs per group so far: `min_doc_count 3` filters everything |
| DC-TXN-09 value stats | RAW | exact | none |
| DC-TXN-10 orchestration | n/a | keep | collapse to one request (DC-TXN-11) |
| DC-TXN-11 unified endpoint | RAW (+TS) | exact | none |

SM and SG cannot serve any correlation DC (no span-level attributes, no per-event rows). SG has no role in this area.

## Shared base filter on the lab tables

`{base}` for transaction group (service, name, type):
```sql
ServiceName = {service:String} AND SpanName = {name:String}
AND SpanKind IN ('Server','Consumer')                       -- transaction = SERVER/CONSUMER span
AND Timestamp >= {from:DateTime64(9)} AND Timestamp <= {to:DateTime64(9)}
[AND <transaction.type expr>]                               -- e.g. http.request.method != '' => 'request'; messaging.system != '' => 'messaging'; forces RAW (not on SM)
[AND ResourceAttributes['service.version'] = {v}]           -- resource-level filters also exist on SM
```
Durations: `dur = intDiv(Duration, 1000)` (ns to us). `Timestamp` is the span START (ms precision for SDK spans), so `Timestamp+Duration` is the end.
Failure expression used in DC-TXN-08: `StatusCode = 'Error'` (Kibana's `event.outcome` is derived from http status/`event.outcome`; status-code based failure for HTTP 5xx without `Error` status would be missed, so `OR toUInt16OrZero(SpanAttributes['http.response.status_code']) >= 500` is the closer match).

---

### DC-TXN-01 Latency distribution histogram + 95th marker
- **Source:** RAW. The SM duration histogram can serve a degraded chart (below), not the Kibana one.
- **ClickHouse SQL** (log-spaced 100 steps computed in SQL; verified `r[0]=447 (< min 492)`, `r[99]=5 548 592` = just under 2x max):
```sql
WITH st AS (SELECT count() n, greatest(1,min(dur)) lo, greatest(1,max(dur)*2) hi, quantileExact(0.95)(dur) p95
            FROM (SELECT intDiv(Duration,1000) AS dur FROM otel.otel_traces WHERE {base})),
 (SELECT lo FROM st) AS lo, (SELECT hi FROM st) AS hi,
 arrayMap(i -> toUInt64(round(lo * pow(hi/lo, (i-1)/99))), range(0,100)) AS bounds        -- i = 0..99, r[i] as in the contract
SELECT idx, count() AS c
FROM (SELECT arrayCount(b -> b <= dur, bounds) AS idx
      FROM (SELECT intDiv(Duration,1000) AS dur FROM otel.otel_traces WHERE {base} [AND termFilters]))
GROUP BY idx ORDER BY idx
SETTINGS max_execution_time=30, max_memory_usage=500000000
-- key of bucket idx: idx=0 -> 0, idx=k -> bounds[k] (0-based array [k-1]); zero-fill to 101 keys in TS. p95 = (SELECT p95 FROM st).
```
  Result (frontend GET, 1984 docs): p95 = 753 666 us, min 492, bounds[0]=447, bounds[1]=492, bounds[99]=5 548 592; 81 of 101 bins non-empty, max bin 133 docs. 2 queries over `{base}`, ~0.1 s.
- **Fidelity vs Kibana:** exact (same bounds formula, same `from` inclusive / `to` exclusive semantics via `b <= dur`). `quantileExact(0.95)` vs ES HDR 3 digits: within 0.1 % per the contract.
- **Can SM histogram buckets serve the distribution? Measured.**
  SM = `otel_metrics_histogram` `traces.span.metrics.duration`, 17 buckets (16 bounds ms `[2,4,6,8,10,50,100,200,400,800,1000,1400,2000,5000,10000,15000]` + Inf), cumulative, per series (Attributes + StartTimeUnix).
  Window delta (per series: last point <= to minus last point < from, or minus zero when the series started inside the window; counter reset => take the new value; then `sumForEach` across series):
```sql
WITH {to:DateTime64(9)} AS t_to, {from:DateTime64(9)} AS t_from
SELECT sumForEach(delta) AS buckets, sum(dcount) AS total FROM (
  SELECT Attributes, StartTimeUnix,
    argMaxIf(BucketCounts, TimeUnix, TimeUnix<=t_to) AS last_b,
    argMaxIf(BucketCounts, TimeUnix, TimeUnix<t_from) AS prev_b_raw,
    maxIf(TimeUnix, TimeUnix<t_from) AS prev_t,
    if(prev_t = toDateTime64(0,9), arrayMap(x->toUInt64(0), last_b), prev_b_raw) AS prev_b,
    arrayMap((a,b)->if(a>=b, toUInt64(a-b), toUInt64(a)), last_b, prev_b) AS delta,   -- toUInt64 needed: a-b gives Variant(Int64,UInt64)
    arraySum(arrayMap(x->toUInt64(x), delta)) AS dcount
  FROM otel.otel_metrics_histogram
  WHERE MetricName='traces.span.metrics.duration' AND ServiceName={service}
    AND Attributes['span.name']={name} AND Attributes['span.kind'] IN ('SPAN_KIND_SERVER','SPAN_KIND_CONSUMER')
    AND TimeUnix >= t_from - INTERVAL 5 MINUTE AND TimeUnix <= t_to          -- lookback for the "previous" point
  GROUP BY Attributes, StartTimeUnix)
```
  Result: `[302,87,52,59,20,7,4,15,18,31,10,17,4,7,0,0,0]`, total 633. RAW over the same window (spans ended before the last SM flush) gives `[315,92,54,61,22,7,4,18,19,31,10,17,4,7]`, total 661: SM is 4 % low (28 spans in the 60 s flush lag), per-bucket within 2-17 spans.
  Percentile by linear interpolation inside the bucket vs RAW `quantilesExact` on the same window:

  | q | SM interpolated | RAW exact | error |
  |---|---|---|---|
  | p50 | 2.33 ms | 2.10 ms | +11 % |
  | p95 | 927 ms | 883 ms | +5.0 % |
  | p99 | 2287 ms | 2014 ms | +13.6 % |

  What is lost with SM:
  1. Resolution: 17 bins (7 of 14 populated bins sit below 10 ms for this service), not 101 log bins. The chart would be a coarse bar chart with non-uniform bin widths; Kibana's `durationMin/Max` adaptive log steps cannot be reproduced.
  2. No `durationMin/durationMax` (min/max of the set): SM has `Min`/`Max` columns only if the exporter stored them (not used here); the x range must be fixed to the bucket bounds.
  3. Group filters limited to `service.name`, `span.name`, `span.kind`, `status.code` and resource attributes: no `transaction.type`, no `termFilters`, no kuery on span attributes. Failed series is possible (`status.code=STATUS_CODE_ERROR`), outcome by HTTP status is not.
  4. 60 s flush lag and boundary effects: counts in the last minute missing.
  5. p95 marker error +5 % (this data) to +14 % (p99, last populated bucket 2000-5000 ms is 3 s wide).
  6. Everything else in the area (correlations, drag-selection to samples, per-pair histograms) needs events. SM is a candidate only for an optional "fast mode" for `transactionLatency` when no filter beyond service/name/resource is set.
- **Gap / collector option:** a finer SM histogram (spanmetrics `histogram.explicit.buckets` with ~40 log-spaced bounds, or `exponential` histogram with `max_size: 160`) would reduce the p95 error to a few percent; it still cannot give correlations. Not needed if RAW stays available inside the 72 h TTL.

---

### DC-TXN-02 Trace samples
- **Source:** RAW.
- **ClickHouse SQL:**
```sql
SELECT TraceId, SpanId AS transactionId, Timestamp,
       (TraceId = {traceId:String} OR SpanId = {transactionId:String}) AS boost
FROM otel.otel_traces
WHERE {base} [AND intDiv(Duration,1000) BETWEEN {from} AND {to}]
ORDER BY boost DESC, Timestamp DESC LIMIT 500
SETTINGS max_execution_time=30, max_memory_usage=500000000
```
  Result: 12 rows for range 900 000..1 100 000 us on frontend GET (first rows: `152a26...`/`686fb97a...` 22:23:57.723, `2aa0e0...` 22:23:37.556); pure newest-first when no pair given.
- **Fidelity vs Kibana:** identical ordering. `transaction.sampled`: no `TraceFlags` column in `otel_traces` (DDL has none) and `TraceState` is empty (1 distinct value, `''`). Collector has no sampler, every span is kept (SCHEMA: "no sampling"), so `sampled = true` for all.
- **Gap / collector option:** none needed; if head sampling is ever added upstream, an exporter schema with `TraceFlags` would be required to keep the filter.

---

### DC-TXN-03 Event metadata
- **Source:** RAW, point lookup on `TraceId` + `SpanId` (bloom index `idx_trace_id` makes it cheap).
- **ClickHouse SQL:** `SELECT * FROM otel.otel_traces WHERE TraceId={tid} AND SpanId={sid} LIMIT 1 SETTINGS max_execution_time=30, max_memory_usage=500000000`. Ran for `276338c3...`/`2cc61757...`: 1 row, columns Timestamp, ParentSpanId, SpanName, SpanKind, ServiceName, ResourceAttributes map (~25 keys), ScopeName `@opentelemetry/instrumentation-http`, ScopeVersion, SpanAttributes map, Duration, StatusCode, Events.*, Links.*.
- **Fidelity vs Kibana:** content is the OTel-native set (resource.* / attributes.*) instead of ECS-flattened `.text` duplicates; the Metadata tab groups by first dotted segment, so it needs the same flatten step in TS. Sample span has no events/links.
- **Gap:** none. Events (exceptions) come from `Events.*` arrays; no logs.

---

### DC-TXN-04 Custom links
- **Source:** app DB, not telemetry. No change vs contract.

---

### DC-TXN-05 Correlation field candidates
- **Source:** RAW map keys scoped to `{base}` (contract's recommended form).
- **ClickHouse SQL:**
```sql
SELECT DISTINCT k FROM (SELECT arrayJoin(arrayConcat(mapKeys(ResourceAttributes), mapKeys(SpanAttributes))) AS k
                        FROM otel.otel_traces WHERE {base})
SETTINGS max_execution_time=30, max_memory_usage=500000000
```
  Result: 37 distinct keys for frontend GET (30 min, 1984 docs), 0.4 s. Resource keys: container.id, host.arch, host.name, os.type, os.version, process.* (7), service.{name,namespace,version,criticality,instance.id when present}, telemetry.sdk.*; span keys: http.request.method, http.response.status_code, http.route, url.path, url.query, url.scheme, server.address, server.port, client.address, network.*, user_agent.original, session.id, enduser.id, error.type.
- **Fidelity vs Kibana:** Kibana lists 58 mapped ES fields (ECS names, `labels.*`, `span.*`, `data_stream.*`); here candidates are raw OTel names. Numeric fields (`http.response.status_code`, ports, pids) are strings in the map, so they appear (Kibana excluded numerics). Drop high-cardinality or identity keys in TS (`session.id`, `enduser.id`, `process.pid`, `process.command_args`, `url.query`, `network.peer.port`, ids) to avoid 20-value junk; keep `http.response.status_code` since it is the best failure explainer. Map OTel to ECS display names in TS (service.version, host.name, container.id, cloud.region, ...).
- **Gap / collector option:** `deployment.environment.name`, `k8s.*`, `cloud.*` are absent in the lab (SCHEMA); they will appear automatically in a k8s deployment with k8sattributes/resourcedetection. No collector change needed.

---

### DC-TXN-06 Field value pairs
- **Source:** RAW.
- **ClickHouse SQL (one query for all candidates):**
```sql
SELECT kv.1 AS fieldName, kv.2 AS fieldValue, count() AS c
FROM otel.otel_traces
ARRAY JOIN arrayConcat(CAST(ResourceAttributes AS Array(Tuple(String,String))),
                       CAST(SpanAttributes AS Array(Tuple(String,String)))) AS kv
WHERE {base} AND kv.2 != '' AND kv.1 IN {candidates:Array(String)}
GROUP BY kv.1, kv.2
ORDER BY kv.1, c DESC, kv.2
LIMIT 20 BY kv.1
SETTINGS max_execution_time=30, max_memory_usage=500000000
```
  Result: 56 pairs for frontend GET (with the junk-key exclusions), 0.38 s wall including docker exec. Example: `http.response.status_code` 200 (1897), 308 (14), 500 (2); `http.route` `/api/cart` 170, `/api/recommendations` 163, ...; `user_agent.original` HeadlessChrome 1801 vs python-requests 112.
- **Fidelity vs Kibana:** same top-20 per field with tie-break by value asc. Map values are strings, so `fieldValue` is always String (booleans/numbers come back as text, no `key_as_string` distinction). Multi-valued array attributes (`process.command_args`) are stored as one JSON-string value in the map, not split per element: not comparable to ES `tags`.
- **Gap:** none.

---

### DC-TXN-07 Latency correlations
- **Source:** RAW (3 SQL queries) + TS (expectations, correlation, KS, thresholds).
- **ClickHouse SQL:** (a) 49 percentiles `SELECT quantilesExact(0.02,0.04,...,0.98)(intDiv(Duration,1000)) FROM otel.otel_traces WHERE {base}`; (b) overall and per-pair bucket counts, shape exactly as in the contract with `edges` from (a) after TS dedupe:
```sql
SELECT kv.1, kv.2, arrayCount(e -> e <= intDiv(Duration,1000), {edges:Array(UInt64)}) AS idx, count() c
FROM otel.otel_traces ARRAY JOIN arrayConcat(CAST(ResourceAttributes AS Array(Tuple(String,String))), CAST(SpanAttributes AS Array(Tuple(String,String)))) AS kv
WHERE {base} AND kv.2 != '' AND kv.1 NOT IN {excluded}
  AND (kv.1, kv.2) IN (SELECT kv.1, kv.2 FROM (...DC-TXN-06 subquery...) )     -- or the pair list from DC-TXN-06
GROUP BY kv.1, kv.2, idx
SETTINGS max_execution_time=30, max_memory_usage=500000000
```
  overall counts: same `idx` expression without ARRAY JOIN. TS port of the contract's reference code ran on the output (python transliteration of `expectationsAndRanges`, `correlation`, `ksLess`).
  Result, frontend GET (D=1984, 49 edges after dedupe, 54 pairs): total 0.77 s (3 SQL calls + TS):

  | corr | ks | pair | docs |
  |---|---|---|---|
  | 0.8286 | 2.3e-16 | url.path=/api/recommendations | 172 SIG |
  | 0.8171 | 2.3e-16 | http.route=/api/recommendations | 170 SIG |
  | 0.1800 | 4.8e-13 | http.route=/api/products/[productId]/index | 90 (below 0.3) |
  | 0.1167 | 3.9e-07 | user_agent.original=python-requests/2.34.2 | 116 |
  | -0.0196 | 0.96 | http.response.status_code=200 | 1968 |

  Significant iff corr > 0.3 and ks < 0.1: 2 pairs (one root cause, two aliases of the same 170 docs, as in Kibana's eu-west-1 block).
- **Fidelity vs Kibana:** same algorithm and constants; numeric parity with ES only proven through the contract's verified port. Differences: (1) pairs from `http.route` vs `url.path` appear twice (same docs); (2) KS port hits `cdf[i]-cdf[i-1] = 0` when a subset has empty buckets (small subsets, e.g. `error.type=500`, 2 docs): the reference code divides by zero. ES yields NaN/Infinity and drops the pair; the port must guard (here: fall back to the lower x). Pairs with < 23 docs are dropped anyway; (3) KS random subsetting for 23-54 docs: use a fixed subset.
- **Gap / collector option:** with one `service.version` and one host per service the common signals (version, host, region) are constant (p = 1, NaN, dropped), so correlations will mostly find `http.route`/`rpc.method`/user-agent. Resource diversity needs real multi-instance data or flags; no config change required. If `deployment.environment.name` is wanted as a filter/candidate it comes with the resource detector, not spanmetrics.

---

### DC-TXN-08 Failed transaction correlations
- **Source:** RAW + TS.
- **ClickHouse SQL:**
```sql
SELECT kv.1 AS fieldName, kv.2 AS fieldValue, countIf(StatusCode='Error') AS a, count() AS K
FROM otel.otel_traces ARRAY JOIN arrayConcat(CAST(ResourceAttributes AS Array(Tuple(String,String))), CAST(SpanAttributes AS Array(Tuple(String,String)))) AS kv
WHERE {base} AND kv.2 != '' AND kv.1 NOT IN {excluded}
GROUP BY kv.1, kv.2 HAVING a >= 3          -- ES min_doc_count 3 (lab test used a >= 1 to show the maths)
SETTINGS max_execution_time=30, max_memory_usage=500000000
-- n, N: SELECT countIf(StatusCode='Error'), count() FROM otel.otel_traces WHERE {base}
```
  Result, frontend GET: n = 2 failed of N = 1984; 30 pairs with a >= 1, 0.27 s. With `PValueScore` from the reference code: `http.response.status_code=500` and `error.type=500` score 10.67 (p 2.3e-05), `http.route=/api/recommendations` 7.54 (p 5.3e-4), `user_agent...` 0.2. All have a = 2 < 3, so ES semantics (`min_doc_count 3`) return nothing and the UI shows "No significant correlations" with no fallback. The failing flags (paymentFailure 10 %) produce failures on `payment`/`checkout`, which had only 8 transactions (2 errors) so far.
- **Fidelity vs Kibana:** identical statistic; SQL is a single pass for every field. Difference: failure definition (`StatusCode='Error'` vs Kibana `event.outcome=failure`); 5xx server spans without Error status would count as success. Top-10-per-field cap and `a >= 3` applied in TS.
- **Gap / collector option:** none; needs more traffic (groups with >= 3 failures) to be meaningful. Re-run once the load generator has made payment/checkout failures accumulate.

---

### DC-TXN-09 Field value stats
- **Source:** RAW.
```sql
SELECT countIf(SpanAttributes[{field}] = {value}) AS c, count() AS sample_size
FROM (SELECT SpanAttributes, ResourceAttributes FROM otel.otel_traces WHERE {base} ORDER BY cityHash64(SpanId) LIMIT 5000)
SETTINGS max_execution_time=30, max_memory_usage=500000000
```
  Result: `c=170, sample_size=1984` for `http.route=/api/recommendations`. Top values: `SELECT topK(10)(SpanAttributes['http.route'])` returns `['','/api/cart','/api/recommendations',...]` (note the empty string for spans without the key; filter `!= ''`). Resource-level field: use `ResourceAttributes[...]`.
- **Fidelity:** exact (sample ceiling 5000 not hit). Gap: none.

---

### DC-TXN-10 Client orchestration
No data source. With RAW queries taking 0.1-0.8 s each, the 28-call chunked flow (47 s in Kibana) collapses to the single call in DC-TXN-11.

---

### DC-TXN-11 Unified correlations endpoint
- **Source:** RAW + TS: sequence = DC-TXN-01 stats (1 query), DC-TXN-05 candidates (1), DC-TXN-06 pairs (1), DC-TXN-07 (2-3), DC-TXN-08 (1-2). Measured: latency part 0.77 s on 1984 docs.
- **Fidelity:** same maths. Throughput and infra_metrics variants: infra_metrics candidates are resource keys, present here (host.name, container.id); `kubernetes.*`, `cloud.*` absent in the lab.
- **Scaling note:** cost is O(rows x attribute keys) because of `ARRAY JOIN`; ~40 keys per span means 40x row amplification. At 30 min this is fine; for 72 h groups cap with `ORDER BY cityHash64(SpanId) LIMIT 100000` sampling (DC-TXN-05 note).

---

## Lab observations
- `otel_traces` has no `TraceFlags` column and `TraceState` is always empty: no `transaction.sampled`, and no sampler in the collector.
- Server-side transaction groups are dominated by `frontend-proxy ingress`, `frontend GET` (Next.js; route in `http.route`, SpanName is only `GET` for pages and `GET /api/...` for API routes), `accounting orders receive` (Consumer, 6006 in a few minutes), flagd (two spans per call, `resolveBoolean` and the gRPC method), `image-provider` (duration 0 ms). Instrumented runtimes: nodejs (frontend) emits `http.*`/`url.*`, gRPC services `rpc.*`.
- Resource attributes: single `service.version` (3.2.0), single instance and host per service, no `deployment.environment`, no `k8s.*`, no `cloud.*` (as SCHEMA says). Correlation signals other than route/status/user agent will be constant in this compose lab.
- Failure volume is very low (frontend GET 2 errors in 1984; payment 2/8, checkout 2/8). Failed-correlation tab needs longer runtime or more load.
- SM histogram bounds 2-10 ms are populated by fast gRPC calls but the 2000/5000 ms bucket is 3 s wide and holds p99 for frontend: the main loss for percentile fidelity.
- SM series: one `StartTimeUnix` per attribute combination (status code), so `STATUS_CODE_UNSET` and `STATUS_CODE_ERROR` are separate series that must both be summed.
- Raw `Timestamp` of SDK spans has ms precision; `Duration` is ns (UInt64). CH `ARRAY JOIN` over `CAST(map AS Array(Tuple(String,String)))` works and is the practical `kv_expr`.
- Clock: the CH server clock (`now()`) and the lab data are ~2026-12-15 22:2x; use CH `now()` for windows, not the host clock.
