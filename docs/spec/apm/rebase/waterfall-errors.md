# Re-base: Trace waterfall and Errors (DC-WF-01..03, DC-ERR-01..07)

Dataset: `otel.otel_traces` (RAW), `otel.otel_traces_trace_id_ts` (+MV). No SM/SG source is useful here (waterfall and errors are per-span / per-event). No logs pipeline, so no `otel_logs`.
All queries below were run against the lab (ClickHouse 26.7, container clock 2026-12-15 22:2x, ~37.5k spans total at test time). Test trace: `cc3966e3d0d8912debbd99ef3327d65a` (153 spans, 10 services, 1 root, 0 orphans, 8 Error spans, 4 exception events; payment-failure checkout). SQL files: `rebase/q/wfe/*.sql`.

Enum spelling in RAW: `SpanKind` = `Server|Client|Internal|Producer|Consumer`, `StatusCode` = `Unset|Ok|Error` (NOT `SPAN_KIND_*`; the contracts' SQL must use RAW spelling).

## Area summary

| DC id | Source | Fidelity | Gap |
| --- | --- | --- | --- |
| DC-WF-01 items | RAW (via `otel_traces_trace_id_ts` window) | High. Item set exact; `result`, `composite`, `span.stacktrace`, `transaction.sampled` absent as in the OTel path | Browser spans arrive 3x (exact duplicate rows) -> `LIMIT 1 BY SpanId` is mandatory |
| DC-WF-02 tree/critical path | client side, no source | Exact (pure function). Lab data exercises orphans, multi-root, skew | Multi-root traces (frontend-web) and ~2% orphan traces are real |
| DC-WF-03 flyout, links | RAW | High. Outgoing/incoming links exist (Kafka `orders publish` -> `orders receive`) | `Links.*` has no skip index: incoming-link query scans the Links column of the whole window |
| DC-ERR-01 error view | RAW `ARRAY JOIN Events` | Exceptions from 6 of 18 services only. Key = own algorithm (not Kibana's) | Go emits no stacktrace; C++/Rust/PHP/webjs emit no exception events at all (Error status only) |
| DC-ERR-02 groups table | RAW | Exact given the view | none beyond ERR-01 |
| DC-ERR-03 sparklines | RAW | Exact | none |
| DC-ERR-04 distribution | RAW | Exact; `transactionName` filter needs 1 parent hop (works for all demo errors) | `transaction.name` not on the event |
| DC-ERR-05 samples | RAW | Exact (all treated as sampled) | none |
| DC-ERR-06 sample detail | RAW + span lookup | Frames only parseable for Java/.NET/Node (text); Go none | no `culprit`, no structured frames for non-Java |
| DC-ERR-07 unprocessed OTel errors | UNAVAILABLE | n/a | no `otel_logs`; needs a logs pipeline. Return `{[], false}` |

## Lab observations

- **Exceptions by runtime (60 min):** accounting dotnet 7000 (one retry loop: `Npgsql.PostgresException` 23505 duplicate key, 6000+ in bursts of 1000 at one instant), load-generator python 18, frontend nodejs 4, recommendation java 4, checkout go 4, payment nodejs 2. Everything else (cart dotnet, product-catalog go, flagd go, frontend-proxy cpp, currency cpp, shipping rust, quote php, frontend-web webjs, fraud-detection java) emits 0 `exception` events although some set StatusCode=Error.
- **Which carry `exception.stacktrace`:** dotnet (` at Ns.Type.Method(args)` lines, 1.4 KB), java (`\tat pkg.Class.method(File.java:123)`, 2.7 KB, no `Caused by` seen), nodejs (`    at fn (/path/file.js:64:15)` or bare `at /path:1:272`), python (multi-line `Traceback` with `File "x", line N, in f`, 5.9 KB, incl. `The above exception was the direct cause` chains), go: NONE (only `exception.type` + `exception.message`, e.g. `*status.Error`, `*fmt.wrapError`).
- **`exception.escaped`:** only python sets it (`False`). All others unset -> handled = true (matches APM Server: absent = handled).
- **`exception.type` values are not always class names:** frontend (node grpc-js) uses the numeric gRPC status as type (`13`, `4`); payment/node uses `Error`; go uses `*status.Error`. Type-only grouping merges unrelated errors under `Error`/`*status.Error`.
- **Exception spans are mostly NOT transactions:** accounting Client (Npgsql), payment Internal, frontend Internal, load-generator Client, recommendation Internal+Server, checkout Server+Client. Kibana semantics (child-span error has only `parent.id`) apply to most errors; for waterfall row badge you must key by `SpanId` regardless (see DC-WF-01).
- **Error spans without exception events (60 min):** frontend-proxy cpp 6, frontend nodejs 8 of 12, load-generator 2 of 20, payment Server 2, product-catalog go 1 (StatusMessage `context deadline exceeded`), recommendation Client 2, frontend-web 1. These are failed transactions/spans but never "errors" in the Kibana sense.
- **Duplicates:** `frontend-web` (browser, webjs) rows are exact triplicates (1392 rows, 491 distinct SpanId, 491 distinct (SpanId,Timestamp,Duration) in 10 min; the only service with dup (TraceId,SpanId)). Waterfall and `traceDocsTotal` must dedupe.
- **Roots / orphans (last 30 min, 10309 traces):** 871 no-root, 699 multi-root, 883 with orphans (897 orphan spans). Orphans are `frontend-proxy ingress` (382), `frontend GET` (106) and a few `flagd`/`image-provider` server spans whose parent (browser or load-generator client span) is never exported; multi-root traces are `frontend-web` `documentLoad`+`GET` pairs. (Window-edge truncation inflates the first number a little; the 2..30 min breakdown gives the same top orphan services.) So `partial`/orphan handling is exercised constantly.
- **Trace size:** p50 3, p90 6, p99 24, max 153 spans (15 min, 7080 traces). The 5000 cap is irrelevant here; accounting makes one tiny trace per message.
- **Clock skew is real:** Server-under-Client edges (9519 in 10 min): 21% (2010) start BEFORE their parent client span, avg 355 us early; 10% end after the parent. Skew correction in DC-WF-02 step 5 will fire.
- **Mixed semconv in the same data:** `http.status_code` + `http.response.status_code`, `http.method` + `http.request.method`, `db.system.name` (new, postgres/dotnet) + `db.system` (old, redis), `rpc.system` + `rpc.system.name`. Every expression below uses `coalesce` over both.
- **Links:** 6206 of 39825 spans (30 min) have `Links`. Pattern: checkout `orders publish` (Producer) <- accounting `orders receive` (Consumer, link to a different TraceId). One producer span had **1001 incoming links** (accounting reprocessing the same Kafka message) - sits right at the `LIMIT 1000` cap of the contract.

---

### DC-WF-01 Waterfall trace items
- **Source:** RAW. Trace lookup: `otel_traces_trace_id_ts` gives the time window (see below).
- **Trace fetch strategy (verified):** `otel_traces_trace_id_ts` has **several rows per trace** (MV writes one row per insert block: 10 rows for the 153-span trace, `Start`/`End` are `DateTime` = second precision, no ms). It must be aggregated: `min(Start)`, `max(End)+1 s` (the +1 s is needed because `End` is truncated). `LIMIT 1` on it returns a partial window (gave 74 of 153 spans in a test). The table has a `bloom_filter` on `TraceId` and `PARTITION BY toDate(Start)`, `ORDER BY (TraceId, Start)`, so the lookup itself is an index seek (3/6 marks read at test time).
  `otel_traces` has `INDEX idx_trace_id TraceId bloom_filter(0.001)`, but its ORDER BY is `(ServiceName, SpanName, toDateTime(Timestamp))`: a Timestamp bound alone does NOT prune by primary key (service is the leading column), it only prunes daily partitions (and parts via the partition minmax). Measured at 37k rows total (1 partition): trace fetch without time bound read 21,672 rows; with lookup window read 29,577 (!, subquery overhead + marks); bloom only with a 1 h bound read 19,627. All ~20 ms. I.e. at this size the lookup brings nothing measurable; at 72 h the benefit is partition pruning (3 days -> 1) and avoiding bloom false positives across all parts. Unverified at scale: needs the lab to hold 72 h.
  Recommended: always send `TraceId = X AND Timestamp BETWEEN win` (win from the lookup, or from the page's own `start/end` as Kibana does) - cheap and equivalent.
- **ClickHouse SQL** (run; 153 rows, 21 ms; `rebase/q/wfe/items.sql`):
```sql
WITH win AS (SELECT min(Start) AS s, max(End) + 1 AS e FROM otel.otel_traces_trace_id_ts WHERE TraceId = {traceId:String})
SELECT SpanId AS id, SpanName AS name, toUnixTimestamp64Micro(Timestamp) AS timestampUs, TraceId,
  intDiv(Duration, 1000) AS duration, ParentSpanId AS parentId, ServiceName,
  (ParentSpanId = '' OR SpanKind IN ('Server','Consumer')) AS isTransaction,
  multiIf(StatusCode = 'Error', 'failure',
    StatusCode = 'Unset' AND SpanKind = 'Server' AND toUInt32OrZero(coalesce(nullIf(SpanAttributes['http.response.status_code'], ''), SpanAttributes['http.status_code'])) >= 500, 'failure',
    StatusCode = 'Unset' AND SpanKind = 'Client' AND toUInt32OrZero(coalesce(nullIf(SpanAttributes['http.response.status_code'], ''), SpanAttributes['http.status_code'])) >= 400, 'failure', 'success') AS outcome,
  multiIf(coalesce(nullIf(SpanAttributes['db.system.name'], ''), SpanAttributes['db.system']) != '', 'db',
          SpanAttributes['messaging.system'] != '', 'messaging',
          SpanAttributes['http.request.method'] != '' OR SpanAttributes['http.method'] != '', 'external',
          SpanAttributes['rpc.system'] != '' OR SpanAttributes['rpc.system.name'] != '', 'external', '') AS spanType,
  coalesce(nullIf(SpanAttributes['db.system.name'], ''), nullIf(SpanAttributes['db.system'], ''), nullIf(SpanAttributes['messaging.system'], ''),
           nullIf(SpanAttributes['rpc.system'], ''), nullIf(SpanAttributes['rpc.system.name'], ''),
           if(SpanAttributes['http.request.method'] != '' OR SpanAttributes['http.method'] != '', 'http', '')) AS spanSubtype,
  ResourceAttributes['deployment.environment.name'] AS serviceEnvironment,
  'opentelemetry/' || ResourceAttributes['telemetry.sdk.language'] AS agentName,
  length(Links.TraceId) AS outgoingLinks,
  SpanAttributes['gen_ai.usage.input_tokens'] AS inputTokens
FROM otel.otel_traces
WHERE TraceId = {traceId:String} AND Timestamp BETWEEN (SELECT s FROM win) AND (SELECT e FROM win)
ORDER BY (ParentSpanId != '') ASC, Duration DESC, Timestamp ASC
LIMIT 1 BY SpanId
LIMIT 5000
SETTINGS max_execution_time=30, max_memory_usage=500000000
```
  Result sample: `4578d61d06490106 user_checkout_multi load-generator root 1881706us success` ; `c2d09ad0d51e91c9 POST (Client) 773188us failure http` ; `84a6d5f529d2a7d8 ingress frontend-proxy ... agent opentelemetry/cpp`. Outcome distribution in the trace: 5 failure / 148 success. Span types: grpc/rpc 41, http 43, redis 13, postgresql 6, none 50.
  `traceDocsTotal` = `SELECT uniqExact(SpanId) ...` (not `count()`, because of triplicates).
  Focus chain (when `traceDocsTotal > max` and entry id given): either the loop (`WHERE TraceId AND SpanId IN ({ids})`, <=50 rounds) or one recursive CTE (verified: entry `charge` -> root in one query, 12 rows, depth 11):
```sql
WITH RECURSIVE chain AS (
  SELECT SpanId, ParentSpanId, SpanName, 0 AS d FROM otel.otel_traces WHERE TraceId={traceId:String} AND Timestamp BETWEEN {s} AND {e} AND SpanId={entryId:String}
  UNION ALL
  SELECT t.SpanId, t.ParentSpanId, t.SpanName, c.d+1 FROM otel.otel_traces t INNER JOIN chain c ON t.SpanId=c.ParentSpanId
  WHERE t.TraceId={traceId:String} AND t.Timestamp BETWEEN {s} AND {e} AND c.d<50)
SELECT * FROM chain
```
  (needs `allow_experimental_analyzer=1`; verified on 26.7.)
- **Fidelity vs Kibana:** item set/ordering identical to the contract. Differences: (1) `LIMIT 1 BY SpanId` also drops browser triplicates (Kibana's `seenIds` does the same). (2) The ES order uses `_score` (parentless first) then duration; our `(ParentSpanId != '') ASC` is equivalent. (3) `outcome` is derived (status or http code), as SPAN_SOURCE. (4) `type = spanSubtype || spanType || kind`: here grpc spans get subtype `grpc` (rpc.system) not `external`. (5) `result` for transactions: `http.response.status_code` falls back to `http.status_code` (both exist, mixed). (6) `composite`, `coldstart` (`faas.coldstart` absent), `inputTokens` (no gen_ai attrs in the demo): empty. (7) `missingDestination`: needs `span.destination.service.resource` = `server.address[:port]` for Client spans (present on 15062/10 min spans).
- **Gap / collector option:** none needed. Optional: skip index `bloom_filter` on `Links.TraceId` helps DC-WF-03; none for items.

---

### DC-WF-02 Waterfall tree, ordering, skew, critical path
- **Source:** none (client function of the DC-WF-01 rows + errors). Spec unchanged.
- **ClickHouse SQL:** not applicable. Data-driven checks run on the lab (what the implementation must handle):
  - root choice "last parentless item": multi-root exists (699 of 10309 traces, always `frontend-web` `documentLoad` + `GET` pairs; ClickHouse order puts longest first, so "last parentless" = the shorter one - same as Kibana but arbitrary; prefer: the earliest-timestamp parentless item, document the deviation if parity is not wanted).
  - orphans: 883 traces with 897 orphan spans (parent never exported) -> `partial` state is common (about 8.5% of traces in a 30 min window incl. edge truncation).
  - skew: parent-child start deltas (verified): Server-under-Client 2010 of 9519 children start before the parent, mean 355 us early; `endsAfterParent` 990 (10%); Consumer-under-Consumer 300/300 start after the parent ended (Kafka async links through parent ids) - they render as bars right of the parent and are excluded from the critical path by the `ke > cursor` rule.
  - zero-length / equal timestamps: stable sort by `timestampUs` then input order; ties are common in nanosecond data but timestamps are microsecond here (`toUnixTimestamp64Micro`), so ties are rarer than with ms ES.
- **Fidelity vs Kibana:** identical algorithm; inputs differ only in (a) timestamp resolution (us vs ES us: same), (b) duplicates removed upstream. Numbers above show skew and orphan branches will be hit in daily use.
- **Gap:** none.

---

### DC-WF-03 Span / transaction flyout, trace errors, span links
- **Source:** RAW.
- **ClickHouse SQL** (run):
```sql
-- flyout + metadata (flatten maps for the table). Verified: 1 row; 8 resource + 2 span attrs for a load-generator span.
SELECT * FROM otel.otel_traces
WHERE TraceId = {traceId:String} AND SpanId = {spanId:String} AND Timestamp BETWEEN {start:DateTime64} AND {end:DateTime64} LIMIT 1;
-- incoming links count by span (+-4 days), run: 1 row, spanId 5752a12b764de7ec (checkout 'orders publish'), incoming=1001, read 54,371 rows, 28 ms
SELECT lSpan AS spanId, count() AS incoming
FROM otel.otel_traces ARRAY JOIN Links.TraceId AS lTrace, Links.SpanId AS lSpan
WHERE Timestamp BETWEEN {start:DateTime64} - INTERVAL 4 DAY AND {end:DateTime64} + INTERVAL 4 DAY AND lTrace = {traceId:String}
GROUP BY lSpan LIMIT 1000;
-- outgoing (parents) of a span: from its own row: Links.TraceId[i], Links.SpanId[i] (accounting 'orders receive' -> ['fcfbdc56...'],['5752a12b...'], Links.Attributes [{}])
-- trace errors for a flyout docId = errors view (DC-ERR-01) with TraceId = {traceId} AND (SpanId = {docId}) ORDER BY ts DESC LIMIT 1000
```
  Add `AND has(Links.TraceId, {traceId:String})` before the ARRAY JOIN to avoid exploding rows for spans without links (same result; the Links column is still read).
- **Fidelity vs Kibana:** exact for what OTel provides. Flyout field groups: no `kubernetes.*`/`cloud.*`/`deployment.environment` in the lab (resource attrs present: service.name/version/namespace, telemetry.sdk.*, host.name 12/18, container.id 10/18, service.instance.id 8/18, process.runtime.*, os.*); `labels` = the span attribute map. `span.stacktrace` (code stack) has no source. Link counts: a producer span with 1001 incoming links hits the 1000 cap (`LIMIT 1000` is on spans, not links; here there is 1 group, so the count is not capped - the contract's wording is for the number of distinct linked spans).
- **Gap / collector option:** reading `Links` has no index; at 72 h the incoming query scans ~all rows' Links arrays (cost grows linearly; ~54k rows = 28 ms now). Option: `ALTER TABLE ... ADD INDEX idx_link_trace Links.TraceId TYPE bloom_filter(0.001) GRANULARITY 1` in the exporter DDL (user decision).

---

### DC-ERR-01 Error event view and grouping key
- **Source:** RAW `ARRAY JOIN Events` with `EvName='exception'`; can be a view (not materialised: the lab dataset is read-only, no DDL). Query cost is a scan of spans with events in the window (CH filter on `Timestamp`; no skip index on `Events.Name`).
- **What each runtime delivers (events, last 60 min):**

| Runtime / service | exception events | type | message | stacktrace | frames Kibana would parse |
| --- | --- | --- | --- | --- | --- |
| java (recommendation) | 4 | `io.grpc.StatusRuntimeException` | yes | yes, `\tat C.m(File.java:N)`, 25 frames | yes (Java parser) |
| dotnet (accounting) | 7000 | `Npgsql.PostgresException` | yes (multi-line, `\n\nDE...`) | yes, ` at A.B(args)` (6 frames, two variants differing in the last frames) | NO (APM Server parses only `service.language.name=java`) |
| nodejs (frontend, payment) | 4 | `13`, `4`, `Error` | yes | yes, `at fn (/path:l:c)` 3-16 frames | NO |
| python (load-generator) | 18 | `requests.exceptions.ConnectionError` | yes | yes, `Traceback`/`File "x", line N, in f`, 5.9 KB; `escaped=False` | NO |
| go (checkout) | 4 | `*status.Error`, `*fmt.wrapError` | yes | NONE | none |
| cpp/rust/php/webjs | 0 | - | - | - | none |

- **Grouping key, what the hash could take (measured distinct keys per service, last 60 min):**

| Service / type | events | Kibana algorithm (type only for non-Java) | type + frame tokens (`our`) | type + raw stack | message |
| --- | --- | --- | --- | --- | --- |
| accounting `Npgsql.PostgresException` | 3852 | 1 group | 2 groups (async variants) | 2 | 1 |
| recommendation java `StatusRuntimeException` | 2 | 1 | 1 | 1 | 1 |
| frontend `13` / `4` / payment `Error` | 2/1/2 | 1 each | 1 each | 1 each | 1 each |
| checkout `*status.Error` | 4 | 1 | 1 (no frames) | 1 | 2 (two messages!) |
| load-generator python | 11 | 1 | 1 (python lines not tokenised) | 1 | 1 |

  Findings: (1) type alone merges `checkout *status.Error` "Internal ... failed to charge card" with "Unknown ... Payment request failed" (2 messages -> 1 group), and `Error` type groups any plain JS error of a service. That equals Kibana for non-Java languages. (2) Raw stack must NOT be hashed: dotnet gives 2 distinct stacks for one logical error, and line numbers change per deploy. (3) Messages are unstable (`HikariPool ... 3000ms`, `deadline exceeded after 1.999842399s`, node `13 INTERNAL: ... demo.user_context.loyalty_level=gold`), so never hash the message when a type exists (Kibana rule kept). (4) Recommendation: our algorithm = `md5(type || frame tokens)`, frame token = function name, or file for anonymous node frames, line numbers/arg lists stripped; applied to Java, .NET and Node (lines matching `^\s*at\s`). Python/Go: type only (+ message if type empty). This is a superset of Kibana (Kibana never tokenises .NET/Node). Option: use Kibana's strict rule (type only for non-Java) to get fewer groups (accounting: 1 instead of 2). Pick one; the SQL below has the frame token switchable by dropping `frameTokens`.
- **ClickHouse SQL** (run; as a CTE `errs`, `rebase/q/wfe/errs_cte.sql`; use `CREATE VIEW otel_errors` identically but with a parametrised window it must be a CTE or a materialised table):
```sql
WITH errs AS (
  SELECT Timestamp AS spanTs, EvTs AS ts, ServiceName, TraceId, SpanId, ParentSpanId, SpanKind, SpanName,
    (ParentSpanId = '' OR SpanKind IN ('Server','Consumer')) AS isTxn,
    ResourceAttributes, SpanAttributes,
    EvAttr['exception.type'] AS type,
    if(EvAttr['exception.message'] = '' AND EvAttr['exception.type'] != '', '[EMPTY]', EvAttr['exception.message']) AS message,
    NOT (EvAttr['exception.escaped'] = 'true') AS handled,
    EvAttr['exception.stacktrace'] AS stack,
    arrayStringConcat(arrayMap(l -> replaceRegexpOne(replaceRegexpOne(extract(l, '^\\s*at\\s+(.*)$'), '\\s*\\(.*$', ''), ':[0-9]+(:[0-9]+)?$', ''),
             arrayFilter(l -> match(l, '^\\s*at\\s'), splitByChar('\n', stack)))) AS frameTokens,
    lower(hex(MD5(concat(type, frameTokens, if(type = '' AND frameTokens = '', message, ''))))) AS grouping_key,
    lower(hex(MD5(concat(TraceId, SpanId, toString(idx), toString(EvTs))))) AS error_id
  FROM otel.otel_traces
  ARRAY JOIN Events.Timestamp AS EvTs, Events.Name AS EvName, Events.Attributes AS EvAttr, arrayEnumerate(Events.Name) AS idx
  WHERE Timestamp BETWEEN {from:DateTime64} AND {to:DateTime64}
    AND EvName = 'exception' AND (EvAttr['exception.type'] != '' OR EvAttr['exception.message'] != ''))
```
  Verified output (DC-ERR-02 below): groups 95d87903 (5852), 61ccc1a6 (1000) for accounting, plus 7 others. Timestamp window caveat: `Timestamp` (span start) is used for pruning, the event time `EvTs` for the error; a span that starts before `from` but throws inside the window is missed unless `from` is widened by max span duration (use `Timestamp >= from - INTERVAL 5 MINUTE` plus `EvTs BETWEEN` in the outer query).
- **Fidelity vs Kibana:** same filtering/handled/`[EMPTY]` semantics. Differences: keys are our own hash (never reproducible with Kibana's); `error.exception` frames structured only for Java (we keep `stack` text; Java frame parse deferred to ingest/UDF); `culprit` absent as in Kibana's OTel path. 100% of exception events in the lab land in a group (0 dropped: all 9 distinct (service,type) pairs have type set).
- **Gap / collector option:** (1) Go services emit no stacktrace: set `exception.stacktrace` via the Go SDK option (app change). (2) C++/Rust/PHP/webjs set Error status without exception events: they never appear as errors; option: a collector `transform` processor that synthesises an `exception` span event from `StatusMessage` when `StatusCode=Error` and no exception event exists (user decision; changes the data). (3) Compute `grouping_key` in the collector (transform processor can set a span-event attribute `error.grouping_key`) so it is stored once.

---

### DC-ERR-02 Service errors table (error groups)
- **Source:** RAW via the `errs` CTE.
- **ClickHouse SQL** (run, `rebase/q/wfe/err02.sql`; last 60 min, all services, 9 rows; add `WHERE ServiceName={svc}` for a service page):
```sql
SELECT grouping_key AS groupId, count() AS occurrences, toUnixTimestamp64Milli(max(ts)) AS lastSeen,
       argMax(message, ts) AS name, argMax(type, ts) AS type, argMax(handled, ts) AS handled, argMax(TraceId, ts) AS traceId
FROM errs
WHERE ServiceName = {svc:String} AND ts BETWEEN {from:DateTime64} AND {to:DateTime64}
  AND ({search:String} = '' OR positionCaseInsensitive(concat(message, ' ', type), {search:String}) > 0)
GROUP BY grouping_key ORDER BY {sortField} {dir}, grouping_key ASC LIMIT 501
SETTINGS max_execution_time=30, max_memory_usage=500000000
```
  Sample rows (60 min): `accounting 95d87903 5852 lastSeen 1797373508805 "23505: duplicate key value violates unique constraint "order_pkey"..." Npgsql.PostgresException handled=1`; `accounting 61ccc1a6 1000 ...`; `load-generator c3b6e447 17 requests.exceptions.ConnectionError`; `checkout bc6282e0 4 *status.Error`; `recommendation c30fa21c 4 io.grpc.StatusRuntimeException`; `frontend b7717753 2 type=4`; `payment bc0281e6 2 type=Error`.
  Note `argMax(message, ts)` of the dotnet error has a trailing `\n\nDE...` - trim/first-line for the title.
- **Fidelity vs Kibana:** exact for count, lastSeen, sample fields; sort tie-break by key ASC kept. Case sensitivity of `searchQuery` differs from ES wildcard (Unverified in Kibana).
- **Gap:** none beyond ERR-01. Service filter alone is enough; environment filter is `ResourceAttributes['deployment.environment.name']` which is empty in the lab (use "Not defined").

---

### DC-ERR-03 Error groups sparklines
- **Source:** RAW via `errs`.
- **ClickHouse SQL** (run: accounting, 60 min, B=180 s):
```sql
SELECT grouping_key AS groupId, intDiv(toUnixTimestamp64Milli(ts), {B:UInt32}*1000)*{B:UInt32}*1000 AS x, count() AS y
FROM errs WHERE ServiceName = {svc:String} AND grouping_key IN ({ids:Array(String)}) AND ts BETWEEN {from:DateTime64} AND {to:DateTime64}
GROUP BY groupId, x ORDER BY groupId, x   -- then zero-fill floor(from/B)..floor(to/B) inclusive per group (client or WITH FILL)
```
  Result: 3 rows: `61ccc1a6 1797373260000 1000`, `95d87903 1797373260000 5000`, `95d87903 1797373440000 1000`. The 7000 accounting errors arrive as ~3 bursts (a retry loop), so sparkline is 3 spikes over 20 buckets, not a smooth series.
- **Fidelity vs Kibana:** exact; epoch-aligned buckets. Previous-period offset math unchanged.
- **Gap:** none. `WITH FILL FROM .. TO .. STEP B*1000` can do the zero-fill in SQL for a single group.

---

### DC-ERR-04 Error occurrences distribution
- **Source:** RAW via `errs`.
- **ClickHouse SQL** (run: accounting, 60 min, B = 3600000/15 = 240000 ms):
```sql
SELECT intDiv(toUnixTimestamp64Milli(ts), {B:UInt64})*{B:UInt64} AS x, count() AS y
FROM errs e
WHERE ServiceName = {svc:String} AND ts BETWEEN {from:DateTime64} AND {to:DateTime64}
  AND ({groupId:String} = '' OR grouping_key = {groupId:String})
GROUP BY x ORDER BY x   -- zero-fill x from floor(from/B)*B to floor(to/B)*B step B
```
  Result: 2 rows (`1797373200000 6000`, `1797373440000 1000`) before zero-fill; with fill 16 buckets.
  `transactionName` filter: `error.transaction.name` does not exist on the event. Verified approach (`rebase/q/wfe/err06.sql`): one LEFT JOIN to the span's parent when the error span is not a transaction:
```sql
LEFT JOIN (SELECT TraceId, SpanId, SpanName, ParentSpanId, SpanKind FROM otel.otel_traces WHERE Timestamp BETWEEN {from:DateTime64} - INTERVAL 1 MINUTE AND {to:DateTime64} + INTERVAL 1 MINUTE) p
  ON p.TraceId = e.TraceId AND p.SpanId = e.ParentSpanId
-- txnName = if(e.isTxn, e.SpanName, p.SpanName)
```
  Run: all 8 (service,type) error rows get a name in one hop (e.g. accounting -> `order-consumed`, frontend -> `GET /api/recommendations`, payment -> `grpc.oteldemo.PaymentService/Charge`). Caveat: for a Client span whose parent is a Client (not seen here) one hop is wrong; general fix is a recursive walk (DC-WF-01 recursive CTE) or capture txn name at ingest.
- **Fidelity vs Kibana:** exact for the count; `transactionName` approximate (nearest-parent vs the transaction that owns the span; in the lab the 8 sampled rows are correct). `NOT type='crash'` no-op.
- **Gap:** collector option: `transform` processor cannot see the parent, so computing txn name at ingest needs a server-side stage; leave to query time.

---

### DC-ERR-05 Error group samples
- **Source:** RAW via `errs`.
- **ClickHouse SQL** (run: checkout 60 min; 4 rows, first `d021dd347dc2689a2feed52c0ef73d07 2026-12-15 22:21:22.707555220`):
```sql
SELECT error_id FROM errs WHERE ServiceName = {svc:String} AND grouping_key = {groupId:String} AND ts BETWEEN {from:DateTime64} AND {to:DateTime64}
ORDER BY ts DESC LIMIT 10000
-- occurrencesCount = min(count(), 10000)
```
- **Fidelity vs Kibana:** exact (all treated as sampled; ES score ordering does not apply). `error_id` is deterministic; two events on one span at the same nanosecond still differ by `idx`.
- **Gap:** none. Note: `error_id` is not stored; the detail lookup (ERR-06) recomputes ids by scanning the window - keep `start/end` narrow (the link from the list should carry the timestamp).

---

### DC-ERR-06 Error sample detail
- **Source:** RAW (error event row + its span/transaction row).
- **ClickHouse SQL:** `SELECT * FROM errs WHERE ServiceName={svc} AND error_id={errorId} AND ts BETWEEN {from} AND {to}` (columns: type, message, handled, stack, TraceId, SpanId, isTxn, SpanAttributes, ResourceAttributes) then `SELECT * FROM otel.otel_traces WHERE TraceId={t} AND SpanId={s} AND Timestamp BETWEEN {from} - INTERVAL 5 MINUTE AND {to}` for the transaction panel (verified as the DC-WF-03 flyout query). Verified that `url.full`/`http.request.method` exist only on HTTP spans (checkout/accounting errors have none: the request panel is empty for those).
- **Fidelity vs Kibana:** message/type/handled/trace link exact. Stacktrace: Java, .NET, Node: text lines (Kibana would show structured frames for Java only, text for the others - equal). Python: multi-line traceback (5.9 KB, grouped `File "...", line N`). Go: no stack at all; UI shows message only. `culprit`, `error.log`: absent. Error "transaction" link: for an error on a child span the transaction is the nearest txn ancestor (see ERR-04), Kibana uses `span.id` lookup, same data.
- **Gap:** structured frames for non-Java would need ingest-side parsing; `stack_trace` text is enough for display.

---

### DC-ERR-07 Unprocessed OTel errors
- **Source:** UNAVAILABLE. The collector has no logs pipeline and no `otel_logs` table (SCHEMA.md). All exception data in this dataset arrives as span events, which DC-ERR-01 already turns into errors.
- **ClickHouse SQL:** none. The endpoint returns `{ unprocessedOtelErrors: [], maxCountExceeded: false }`; the waterfall badge (DC-WF-01 `errors[].source='unprocessedOtel'`) never appears.
- **Fidelity vs Kibana:** equals Kibana's own fixture result (`[]`, false) for an APM-converted deployment.
- **Gap / collector option:** add a `logs` pipeline (otlp receiver -> clickhouse exporter) and let the apps' OTLP log export through; then the contract SQL (`otel_logs`, `LogAttributes['exception.type']`) applies verbatim. The demo SDKs already export logs (currently rejected), so enabling it would work without app changes. User decision; adds a table and TTL storage.

---

## Top findings (also in final message)
1. `otel_traces_trace_id_ts` has many rows per trace; use `min(Start)`/`max(End)+1 s` (second precision) - `LIMIT 1` loses spans. At lab size the lookup gives no measurable speed-up; main pruning is the TraceId bloom + daily partition.
2. Browser spans (`frontend-web`) are stored 3x as exact duplicates: `LIMIT 1 BY SpanId` and `uniqExact(SpanId)` are mandatory.
3. Exceptions exist for only 6 of 18 services; Go has no stacktrace; C++/Rust/PHP/webjs error spans have no exception event (never an "error group"). Accounting alone is 7000 of ~7030 exceptions (one retry loop).
4. Grouping: type alone merges unrelated errors (`Error`, `*status.Error`, numeric gRPC codes as type), raw stack/message are unstable; type + normalised frame tokens (Java/.NET/Node) is the practical key (accounting splits into 2 groups, Kibana-strict gives 1).
5. Waterfall edge cases are common: 8.5% traces have orphans, 699/10309 are multi-root, 21% of server-under-client edges start before their parent (mean 355 us) - skew correction and `partial` state are exercised constantly. DC-ERR-07 is UNAVAILABLE without a logs pipeline.
