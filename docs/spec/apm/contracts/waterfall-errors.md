## Data contracts — Trace waterfall and Errors

Sources: Kibana 9.6.0 bundle (`@kbn/apm-plugin/server/routes/{traces,errors,span_links,event_metadata,transactions}`, client waterfall code in `target/public/bundles/chunks/shared-packages.*.js`, package `apmUiShared.traceWaterfall`), raw pages `txn-detail`, `svc-errors`, `error-group`, and elastic/apm-data (`model/modelprocessor/groupingkey.go`, `input/otlp/{traces,exceptions}.go`) for grouping.
Fixture: trace `8c4217aa30ca2f62e955ddb3da2498a4` (11 items, 3 errors), trace `b113b365369db29976097d6377bc9f59` (18 items).
Shared rules are DC-SHARED (Global & inventory contracts) (to be merged): time range filter, environment filter, kuery filter, bucket size (`calculateAuto.near`), offset/comparison math.

Version note: this Kibana has NO `GET /internal/apm/traces/{traceId}` (legacy waterfall). Only `unified_traces/{traceId}` (+ `/summary`, `/errors`, `/root_span`, `/spans/{spanId}`). Legacy `traces/{traceId}/...` exists only as `root_transaction`, `transactions/{id}`, `spans/{id}`, `span_links/*`.

Common OTel assumptions (SPAN_SOURCE.md): transaction = `ParentSpanId='' OR SpanKind IN (SERVER, CONSUMER)`, else span. An "item" = one `otel_traces` row. `id = SpanId` for both (transaction.id == span.id).

---

### DC-WF-01 Waterfall trace items
- **Feeds:** txn-detail waterfall (and the same component in service flyouts / error-group trace); grep `Waterfall` in probe/*/SPEC.md.
- **Endpoint:** `GET /internal/apm/unified_traces/{traceId}?start&end&entryTransactionId?&serviceName?&ecsOnly?` (UI sent `ecsOnly=true`, `entryTransactionId=<selected txn>`; `start/end` = page range).
  Server config `xpack.apm.ui.maxTraceItems` default **5000** (`MAX_ITEMS_PER_PAGE` 10000 is the ES page size).
- **Source:** raw spans, never rollups. One query for items, one for errors, one for incoming span-link counts, one `getTransaction` for `entryTransaction`. Time filter is `@timestamp BETWEEN start AND end` on every query (items outside the page range are silently missing -> `partial`).
- **Computation (items):**
  - filter `TraceId = {traceId}` AND range AND (`serviceName` if given). `track_total_hits=true` -> `traceDocsTotal`.
  - order (decides what survives the cap): `_score asc` (docs WITHOUT `parent.id` first = root first; docs with parent have score>0 from `should exists parent.id`), then `max(transaction.duration, span.duration)` DESC, then `@timestamp` ASC, then `_doc`. Take first `maxTraceItems`; dedupe by id (`seenIds`). So when the trace is too big the shortest spans are dropped.
  - Focus guarantee: if `traceDocsTotal > maxTraceItems` and `entryTransactionId` set, `ensureFocusedTraceHits` fetches the entry doc and walks up to 50 ancestors (by `parent.id`, each fetched by id), pins that chain (entry + ancestors) first, then fills the remaining slots from the ranked list (`chain.slice(0,max)` + `rankedRemainder.slice(0, max-chain)`).
  - "Trace is too big" rule: UI shows callout when `traceDocsTotal > maxTraceItems`: `The number of items in this trace is {traceDocsTotal} which is higher than the current limit of {maxTraceItems}. Please increase the limit via apmCommon.ui.maxTraceItems to see the full trace` (+ "view the full trace in Discover" link when available). Nothing else is blocked.
  - Item mapping (per hit): skip if no `id` or no `name` (`span.name ?? transaction.name`).
    - `id = span.id ?? transaction.id`; `name = span.name ?? transaction.name`; `timestampUs = timestamp.us ?? @timestamp*1000`; `duration(us) = span.duration.us ?? transaction.duration.us ?? parseOtelDuration(duration)`; `parentId = parent.id`.
    - `result`: transaction -> `transaction.result` ("HTTP 2xx"); span -> only in non-ecsOnly mode `UPPER(http.scheme)+' '+http.status_code`; with `ecsOnly=true` undefined for spans.
    - `status = event.outcome ? {fieldName:'event.outcome', value} : status_code ? {fieldName:'status.code', value} : undefined`.
    - `type = span.subtype || span.type || kind`; `sync = span.sync`; `agentName`; `serviceName`; `serviceEnvironment`.
    - `spanLinksCount.outgoing = len(span.links.trace.id || links.trace_id)`; `.incoming = incomingSpanLinksCountById[id] ?? 0` (see DC-WF-03 links query).
    - `icon`: `span.type startsWith 'db'` -> `database`; else if not transaction and kind != Server -> none; else RUM agent (`js-base`, `rum-js`, `opentelemetry/webjs`...) -> `globe`, else `merge`.
    - `coldstart = faas.coldstart`; `composite = {count,sum,compressionStrategy}` only if count, sum and strategy in (`exact_match`,`same_kind`) (OTel: never); `inputTokens/outputTokens = gen_ai.usage.*` (OTel attrs `gen_ai.usage.input_tokens/output_tokens`).
    - `docType = processor.event == transaction ? 'transaction' : 'span'`.
    - `errors = errorsByDocId[id] ?? []` (see below). `missingDestination = true` on an OTel-agent *span* whose `span.destination.service.resource` is empty AND that has a child transaction (cross-service hop with no destination).
    - `agentMarks`: merged `transaction.marks.agent` of transaction docs (OTel: `{}`).
  - `entryTransaction`: transaction doc (`fields:*`) for `transaction.id=entryTransactionId AND trace.id` in range (nested raw doc incl. host, url, user_agent, kubernetes, cloud, service.*, http.*, event.outcome). Same as DC-WF-03 transaction lookup.
  - Errors on items: `getErrorsByDocId`: key `error.span.id ?? error.transaction.id`; value `{errorDocId, source:'apm'|'unprocessedOtel', errorDocIndex}`. Errors whose doc has neither (child-span errors in this fixture: only `parent.id`) get NO row badge but DO appear in `errors` (markers). Both apm errors (DC-ERR-01 view, `error.log.level NOT IN (debug,info,warning)`, size 1000, requires `error.id`) and unprocessed OTel log errors (DC-ERR-07, span.id exists) feed the badge; only apm errors are returned in top-level `errors` (markers).
- **Comparison:** none.
- **Response shape:**
```ts
type TraceItem = { id; name; timestampUs:number; traceId; duration:number /*us*/; result?:string;
  status?:{fieldName:'event.outcome'|'status.code'; value:string}; errors:{errorDocId;source:'apm'|'unprocessedOtel';errorDocIndex?}[];
  parentId?; serviceName; serviceEnvironment?; type?; sync?:boolean; agentName?; icon?:'database'|'merge'|'globe';
  spanLinksCount:{incoming:number;outgoing:number}; coldstart?:boolean; composite?; docType:'transaction'|'span';
  inputTokens?:number; outputTokens?:number; missingDestination?:boolean };
type TraceError = { id; source:'apm'; parent:{id?}; trace:{id}; span?:{id}; transaction?:{id}; timestamp:{us};
  service:{name}; error:{ id; grouping_key; culprit?; exception?:{type,message,handled}; log? }; index };
type Resp = { traceItems:TraceItem[]; errors:TraceError[]; agentMarks:Record<string,number>;
  entryTransaction?:object; traceDocsTotal:number; maxTraceItems:number };
```
- **ClickHouse:**
```sql
-- items (ecsOnly semantics). {max}=5000
SELECT SpanId AS id, SpanName AS name, toUnixTimestamp64Micro(Timestamp) AS timestampUs,
       TraceId, intDiv(Duration,1000) AS duration, ParentSpanId AS parentId, ServiceName,
       (ParentSpanId='' OR SpanKind IN ('SPAN_KIND_SERVER','SPAN_KIND_CONSUMER')) AS isTransaction,
       /* event.outcome per SPAN_SOURCE */ outcome, /* span.type/subtype per SPAN_SOURCE */ spanType, spanSubtype,
       ResourceAttributes['deployment.environment.name'] AS serviceEnvironment,
       'opentelemetry/' || ResourceAttributes['telemetry.sdk.language'] AS agentName,
       length(Links.TraceId) AS outgoingLinks,
       SpanAttributes['gen_ai.usage.input_tokens'] AS inputTokens, SpanAttributes['gen_ai.usage.output_tokens'] AS outputTokens
FROM otel_traces
WHERE TraceId = {traceId} AND Timestamp BETWEEN {start} AND {end}
ORDER BY (ParentSpanId != '') ASC, Duration DESC, Timestamp ASC
LIMIT 1 BY SpanId
LIMIT {max};
SELECT count() FROM otel_traces WHERE TraceId={traceId} AND Timestamp BETWEEN {start} AND {end};  -- traceDocsTotal (uniqExact(SpanId) if dups)
```
  Use a trace-id keyed lookup (bloom/skip index or `otel_traces_trace_id_ts` helper) - Unverified which one the deployed schema has. Focus chain: loop (<=50) `SELECT ... WHERE TraceId AND SpanId IN ({ids})`.
- **Edge cases:** trace not found -> `traceItems=[]` -> UI `traceState=empty`. Items with empty name are dropped (OTel: empty SpanName). `ParentSpanId=''` root check must treat empty string as no parent (ES `exists parent.id`).

---

### DC-WF-02 Waterfall tree, ordering, skew, critical path (client-side post-processing)
- **Feeds:** waterfall rows, bars, critical-path toggle, error markers. Implemented in the browser from DC-WF-01 JSON; port to whatever renders the page (must be reproduced, not queried).
- **Endpoint:** none (pure function of `traceItems`, `errors`, `entryTransactionId?`).
- **Computation:**
  1. `parentChildMap`: `root = last item with no parentId` (overwrites; with server ordering it is the last parentless doc, normally the single root); `map[parentId].push(item)`. If `isFiltered` (service-scoped view) and no root, root = earliest-timestamp item (skipping items whose parent is the current candidate).
  2. Root choice `ac`: no items -> `empty`. If `entryTransactionId` passed and an item with that id exists -> root = that item; if passed but missing -> `missingEntry`, root = `map.root[0]` (else first orphan). Otherwise root = `map.root[0]`.
     `orphans = items where id != root.id AND parentId set AND parentId not in the id set` (parent missing from the doc set, e.g. dropped by cap, outside time range or other-service when filtered).
     `traceState = full` (root and 0 orphans) | `partial` (orphans, or no root; then root=first orphan) | `missingEntry` | `empty` | `invalid`.
     Messages: partial/empty -> "The trace document is incomplete and not all spans have arrived yet. Try refreshing the page or adjusting the time range."; missingEntry -> "The selected transaction is missing from this waterfall. A different transaction from the same trace is shown instead."; invalid -> "A duplicated span was detected...".
     NOTE: with `entryTransactionId` set, the tree is only entry subtree + orphans; the entry's ancestors are not rendered (they are neither descendants nor orphans). Whether the txn-detail page passes it to the component: Unverified (the API call carried it).
  3. Orphans are re-parented under root (`parentId=root.id`, `isOrphan=true`) unless the orphan's own subtree contains root (cycle check, DFS over the map).
  4. Row order = DFS preorder from root; children sorted by `timestampUs` ASC (stable; ties keep input order); `depth` = tree depth (indent `8px*min(depth,200)`). Duplicate id while walking -> throw -> `traceState=invalid`, empty waterfall.
  5. Offset/skew (all us): `offset = item.ts - root.ts`; `skew = (parent.ts + parent.skew - item.ts) > 0 ? that + max(parent.duration - item.duration, 0)/2 : 0` (clock-skew correction, child centred in parent). Bar `left% = (offset+skew)/duration*100`, `width% = item.duration/duration*100` where `duration (axis) = max(offset+skew+item.duration over all items, 0)` (NOT root.duration).
  6. Colour: legend entries per distinct `serviceName` then per distinct `type`; `colorBy = serviceName` if >1 services or any empty type, else `type`.
  7. Initial open state: rows with `depth < G` open (`G = rows>500 ? 2 : rows`) plus every ancestor of `contextSpanIds`.
  8. Error markers (only apm `errors`, only when root exists): per error `offset = error.timestamp.us - root.ts`, `skew = skew-of(parent item = items[error.parent.id])` computed as item with duration 0; colour from that item; link via `error.grouping_key` (+ `service.name`, trace, transaction/span id).
  9. Duration / self-time: there is NO self-time column. "Self" only exists as critical-path segments (below). `Duration` shown = `item.duration`.
  10. **Critical path** (toggle "Show critical path"; port of `getCriticalPath`), units us, `children[id]` = rows grouped by parentId in waterfall order:
```
segments = []
visit(item, start, end):                       # root: start=root.skew+root.offset, end=start+root.duration
  segments += {item, offset:start, duration:end-start, self:false}
  kids = children[item.id]
  if kids empty: segments += {item, offset:start, duration:end-start, self:true}; return
  sort kids by (offset+skew+duration) DESC                  # latest-ending first
  cursor = end
  for k in kids:
     ks = max(k.offset+k.skew, start); ke = k.offset+k.skew+k.duration; kEnd = min(ke, cursor)
     if ks >= cursor or kEnd < start or ke > cursor: continue          # overlapped / outside / ends after the cursor -> not critical
     if kEnd < cursor - 1000: segments += {item, offset:kEnd, duration:cursor-kEnd, self:true}   # parent self gap > 1 ms
     visit(k, ks, ke)
     cursor = ks
  if cursor > start: segments += {item, offset:start, duration:cursor-start, self:true}
criticalPathSegmentsById = groupBy(segments, s => s.item.id)
```
     Items absent from `criticalPathSegmentsById` are not on the path; with the toggle on the child map is filtered to on-path children (rows are hidden/dimmed accordingly). Self segments (`self:true`) draw the highlighted bar part; item self-time on the path = sum of its `self` segment durations.
- **Comparison:** none.
- **Response shape:** `Row = TraceItem & {depth:number; offset:number; skew:number; color:string; isOrphan?:boolean}`; `Segment = {item:Row; offset:number; duration:number; self:boolean}`; `ErrorMark = {id; offset; skew; serviceColor; error}`.
- **ClickHouse:** not applicable (JS/TS). If rendered server-side, same algorithm on the row array from DC-WF-01.
- **Edge cases:** orphan cycle; duplicate SpanId; zero-duration spans (width 0); `duration axis` 0 when only root with duration 0; items after cap truncation become orphans (parent dropped) and are attached to root -> `partial` warning.

---

### DC-WF-03 Span / transaction flyout and trace errors, span links
- **Feeds:** waterfall item flyout (span/transaction detail, metadata tabs, errors tab, span links tab).
- **Endpoints:**
  - `GET /internal/apm/unified_traces/{traceId}/spans/{spanId}?start&end` -> one doc (span OR transaction).
  - `GET /internal/apm/event_metadata/{processorEvent}/{id}?start&end` (UI sent `transaction/<id>` with start=end=item `@timestamp` ms) -> metadata table.
  - `GET /internal/apm/unified_traces/{traceId}/errors?start&end&docId?` -> `{traceErrors}`.
  - `GET /internal/apm/traces/{traceId}/span_links/{spanId}/{parents|children}` (+ `?processorEvent`) -> links.
  - older: `GET /internal/apm/traces/{traceId}/spans/{spanId}?parentTransactionId` (span + parent transaction), `.../transactions/{id}`, `GET /internal/apm/transactions/{id}`; `/unified_traces/{traceId}/root_span` -> `{duration}` of the root.
  Which of these the 9.6 flyout calls: Unverified (only `event_metadata` was captured on txn-detail).
- **Source:** raw spans.
- **Computation:**
  - unified span: `bool.filter [span.id=spanId, trace.id, range]`, `should processor.event IN (span, transaction) OR not exists`, size 1, `fields:*`, `_source` long-fields fallback. If `spanId` empty -> the doc without `parent.id`. Returns unflattened doc + `_id`,`_index`.
  - event_metadata: field per event type: error -> `error.id` or `_id`; transaction -> `transaction.id`; span -> `span.id`; size 1, range filter. Returns flat `{field: [values]}` map (all fields incl. unmapped) -> UI groups by prefix (service, agent, host, kubernetes, cloud, labels, http, user_agent, url...). Long gen_ai fields come from `_source`.
  - trace errors: same query as DC-WF-01 errors with `docId` filter `span.id = docId OR (transaction.id = docId AND NOT exists span.id)`; plus unprocessed OTel (`span.id = docId`, else exists); sorted by `timestamp.us` DESC; apm errors < 1000.
  - span links: children = docs (span or transaction) in `[start-4d, end+4d]` whose `span.links.trace.id` (or OTel `links.trace_id`) = traceId and (for a given span) `span.links.span.id`/`links.span_id` = spanId, size 1000; result `{trace:{id}, span:{id: span.id ?? transaction.id}}[]`. Count-by-id = same query without spanId, count per `link.span.id` where `link.trace.id == traceId` (feeds `spanLinksCount.incoming`). Parents = the span's own `span.links` (or zipped `links.trace_id[i]/links.span_id[i]`, pairs with both set).
- **Comparison:** none.
- **Response shape:**
```ts
type SpanDoc = { transaction?:{id,name,duration:{us},result,type,sampled}; span?:{id,name,duration:{us},type,subtype,destination?:{service:{resource}},db?,stacktrace?};
  service:{name,environment,version,node,language,runtime,framework}; host; kubernetes; container; cloud; agent:{name,version}; http; url; user_agent;
  labels; event:{outcome}; parent:{id}; trace:{id}; timestamp:{us}; '@timestamp'; _id; _index };
type EventMetadata = { metadata: Record<string,(string|number|boolean)[]> };
type Links = { spanLinks: {trace:{id}; span:{id}; details?:{serviceName;spanName;duration;transactionId...}}[] };
```
- **ClickHouse:**
```sql
SELECT * FROM otel_traces WHERE TraceId={traceId} AND SpanId={spanId} AND Timestamp BETWEEN {start} AND {end} LIMIT 1;   -- flyout + metadata (flatten maps for the table)
-- incoming links to trace (+-4 days)
SELECT lSpan AS spanId, count() AS incoming
FROM otel_traces ARRAY JOIN Links.TraceId AS lTrace, Links.SpanId AS lSpan
WHERE Timestamp BETWEEN {start}-INTERVAL 4 DAY AND {end}+INTERVAL 4 DAY AND lTrace={traceId}
GROUP BY lSpan LIMIT 1000;
```
- **Edge cases:** span not found -> undefined/404 (UI shows empty flyout); transaction `result`/`type` derived per SPAN_SOURCE; span stacktrace (`span.stacktrace` in `_source`) has no OTel source (empty).

---

### DC-ERR-01 Error event view and grouping key (shared by all ERR endpoints)
- **Feeds:** every errors panel; trace waterfall errors.
- **Endpoint:** n/a (a view / materialised table feeding DC-ERR-02..07).
- **Source:** ES `logs-apm.error-*` docs (`processor.event=error`), produced by APM Server from OTel span-event `exception`. ClickHouse: `otel_traces` `ARRAY JOIN Events` where `Events.Name='exception'` (optionally materialised into `otel_errors`).
- **Computation (what APM Server does to one OTel exception event; `input/otlp/traces.go`, `exceptions.go`):**
  - Only event name `exception`, and only if `exception.message != '' OR exception.type != ''` (else it is a plain log event, no error).
  - `error.exception[0] = {type: exception.type, message: exception.message or '[EMPTY]', handled: NOT exception.escaped}` (escaped attr absent -> `handled=true`). `error.id` = random 128-bit hex (32 chars). `@timestamp` = event time. No `error.culprit` is set for OTel (Kibana shows none); no `error.log`.
  - `exception.stacktrace`: parsed ONLY when the span's `service.language.name = 'java'` (`telemetry.sdk.language`). Java parser: skip first line; strip leading tabs; lines `at <fn>(<file>[:<line>])` -> frame; `... N more` -> copy last N frames of the enclosing exception; `Caused by: <msg>` -> new `cause` exception (its `message` = rest of line, `type` EMPTY, handled inherited); `Suppressed:` ignored; any other line -> parse error. Regex `at (.*)\(([^:]*)(?::([0-9]+))?\)`. Frame: `fn = group1`; if it contains `/` strip `[loader/]module/` -> `module`; then split at last `.` (index>0) -> `classname`, `function`; `filename = group2`; `lineno = group3`. On any parse error: frames/causes dropped, raw string stored as `error.stack_trace`. Non-Java: always `error.stack_trace` string only (no frames).
  - Context (`setErrorContext`): `trace.id`, `http`, `url` copied from the span. If the span is a transaction: `transaction.id = span.id = parent.id = SpanId`, `transaction.sampled/type`. If it is a (child) span: only `parent.id = SpanId` (NO `span.id`/`transaction.id` -> not keyed by row in waterfall, see DC-WF-01). Fixture matches (1 of 3 errors in trace 8c4217... has only `parent.id`).
  - **`error.grouping_key`** (`SetGroupingKey`, hash is MD5 in apm-server; hex = 32 chars). Write into one hasher, in this order, skipping empty strings:
    1. for the exception tree (top exception then each `cause`, depth-first): `exception.type` (OTel: only the top has a type; Java causes have none);
    2. `log.param_message` (never for OTel);
    3. for the exception tree: frames of each exception: per frame, if `exclude_from_grouping` skip (always false for OTel); write the FIRST non-empty of `module`, `filename`, `classname`; then write `function` (if non-empty);
    4. if NO exception had frames and there is `log.stacktrace`: frames of it (n/a);
    5. only if nothing at all was written (empty type, no frames): the exception messages of the tree (then `log.message`).
    `key = hex(md5(concat))`. Consequences: message is NOT part of the key when a type exists; non-Java exceptions (no frames) group by `type` alone; Java groups by type + `file|class + function` per frame (line numbers ignored); error with neither type nor frames groups by message; an exception with empty type and message `[EMPTY]` groups under `[EMPTY]`.
  - **Our implementation**: compute in the ingest/MV: `grouping_key = lower(hex(MD5(concat(types, frameTokens, fallbackMessage))))`; include `ServiceName` only if we want per-service groups (APM Server does not; Kibana always filters by `service.name`, so equal keys in two services are separate rows there). Fixture keys are 16 hex chars from the generator and are NOT reproducible by this algorithm (verified: md5 of type+frames = `a345a8de...` vs fixture `5d9848da5a920c83`), so test against the algorithm, not the fixture keys; OTel/ES parity of the *value* is not needed, only stability.
  - `error.id`: deterministic substitute `lower(hex(MD5(TraceId||SpanId||toString(eventIndex)||toString(EventTimestamp))))`. `_id`: same value (Kibana matches `error.id OR _id`).
- **Comparison:** none.
- **Response shape:**
```ts
type ErrorEvent = { id:string; ts:DateTime64; traceId; spanId; isTxn:boolean; service; env; groupingKey; type; message; handled:boolean; stackFrames?; stackTrace?:string };
```
- **ClickHouse:**
```sql
CREATE VIEW otel_errors AS
SELECT Timestamp AS spanTs, EvTs AS ts, ServiceName, TraceId, SpanId, ParentSpanId, SpanKind,
       (ParentSpanId='' OR SpanKind IN ('SPAN_KIND_SERVER','SPAN_KIND_CONSUMER')) AS isTxn,
       ResourceAttributes, SpanAttributes,
       EvAttr['exception.type'] AS type,
       if(EvAttr['exception.message']='' AND EvAttr['exception.type']!='','[EMPTY]',EvAttr['exception.message']) AS message,
       NOT (EvAttr['exception.escaped']='true') AS handled,
       EvAttr['exception.stacktrace'] AS stack,
       lower(hex(MD5(concat(type, frameTokens, if(type='' AND frameTokens='', message, ''))))) AS grouping_key,
       lower(hex(MD5(concat(TraceId, SpanId, toString(idx), toString(EvTs))))) AS error_id
FROM otel_traces
ARRAY JOIN Events.Timestamp AS EvTs, Events.Name AS EvName, Events.Attributes AS EvAttr, arrayEnumerate(Events.Name) AS idx
WHERE EvName='exception' AND (EvAttr['exception.type']!='' OR EvAttr['exception.message']!='');
-- frameTokens (java only): for each line of stack after the first, trimmed, matching ^at (.*)\(([^:]*)(?::[0-9]+)?\)$ :
--   token = coalesce(nullIf(module,''), nullIf(file,''), nullIf(class,'')) || function   (module/class/function split as above)
--   cause/"... N more" handling needs the full parser; do this in the collector (Go/Lua) or a UDF; simple approximation =
--   arrayStringConcat(arrayMap(l -> ..., arrayFilter(l -> match(trimLeft(l),'^at '), splitByChar('\n', stack))))  -- Unverified: "... N more" frames omitted
```
  Prefer computing `grouping_key` in the collector/ingest so it is stored once. Environment/kuery apply to the span/resource attributes of the row.
- **Edge cases:** error timestamp is the event's timestamp, not the span's; a span with 2 exceptions = 2 errors; events with empty type and message are not errors; `exception.stacktrace` very large (keep full text); ES `error.exception` is an array (cause chain is not exposed as separate items here, only index 0 used by Kibana).

---

### DC-ERR-02 Service errors table (error groups)
- **Feeds:** svc-errors "Errors" table (columns: name, occurrences + sparkline, last seen, type/handled, culprit).
- **Endpoint:** `GET /internal/apm/services/{svc}/errors/groups/main_statistics?environment&kuery&start&end&sortField(occurrences|lastSeen)&sortDirection(desc)&searchQuery`.
- **Source:** raw error events (`rollupInterval none`), never rolled up.
- **Computation:**
  - filter: `service.name`, range `[start,end]` inclusive, environment (DC-SHARED), kuery, and if `searchQuery`: wildcard OR over `error.log.message, error.exception.message, error.grouping_name, error.exception.type, error.culprit` (min_should 1).
  - `terms(error.grouping_key, size=500, order = sortField=='lastSeen' ? max(@timestamp) <dir> : _count <dir>)`; ES tie-break on equal count: key ASC. `sample = top_hits(1, sort @timestamp desc)` (latest event of the group).
  - per group: `occurrences = doc_count`; `lastSeen = ms(sample.@timestamp)` (= max timestamp, also for count sort); `name = sample.error.log.message || exception.message || error.message || 'N/A'` (message of the LATEST sample, so the title can change as new samples arrive); `culprit = sample.error.culprit` (undefined for OTel); `handled = exception.handled`; `type = exception.type || error.type`; `traceId = sample.trace.id`.
  - `maxCountExceeded = sum_other_doc_count > 0` (more than 500 groups). No `Other` bucket returned.
  - Client then may re-sort the (<=500) rows locally by column (Unverified).
- **Comparison:** none here (sparklines/offset in DC-ERR-03).
- **Response shape:**
```ts
{ errorGroups: { groupId:string; name:string; lastSeen:number /*ms*/; occurrences:number; culprit?:string; handled?:boolean; type?:string; traceId?:string }[]; maxCountExceeded:boolean }
```
  Fixture: `[{groupId:'5d9848da5a920c83', name:'HikariPool-1 - Connection is not available, request timed out after 3000ms.', lastSeen:1797235611886, occurrences:15, handled:true, type:'java.sql.SQLTransientConnectionException', traceId:'8c42...'}]`.
- **ClickHouse:**
```sql
SELECT grouping_key AS groupId, count() AS occurrences, toUnixTimestamp64Milli(max(ts)) AS lastSeen,
       argMax(message, ts) AS name, argMax(type, ts) AS type, argMax(handled, ts) AS handled, argMax(TraceId, ts) AS traceId
FROM otel_errors
WHERE ServiceName={svc} AND ts BETWEEN {start} AND {end} AND {environment} AND {kql}
  AND ({search}='' OR multiSearchAnyCaseInsensitive(concat(message,' ',type), [{search}]) )  -- ES wildcard is *q*; case-sensitivity of wildcard on keyword: Unverified
GROUP BY groupId
ORDER BY {occurrences|lastSeen} {dir}, groupId ASC
LIMIT 501;   -- 501st row => maxCountExceeded, return 500
```
- **Edge cases:** empty -> `errorGroups: []`; `name` falls back to `'N/A'`; ES excludes nothing by `error.type='crash'` here (only the distribution does).

---

### DC-ERR-03 Error groups sparklines (detailed statistics)
- **Feeds:** per-row occurrence sparkline (and previous-period overlay) in the errors table.
- **Endpoint:** `POST /internal/apm/services/{svc}/errors/groups/detailed_statistics?environment&kuery&start&end&numBuckets(20)&offset?` body `{groupIds: string(JSON array)}` (the ids of the visible page).
- **Source:** raw error events.
- **Computation:**
  - `bucketSize = getBucketSize({start:startWithOffset, end:endWithOffset, numBuckets})` (DC-SHARED bucket size: `calculateAuto.near(numBuckets, duration)`, min 1s) -> `fixed_interval = {bucketSize}s`. 24 h / 20 -> 3600 s.
  - filter `error.grouping_key IN groupIds`, `service.name`, range `[startWithOffset, endWithOffset]`, env, kuery. `terms(grouping_key, size 500)` x `date_histogram(@timestamp, fixed_interval, min_doc_count 0, extended_bounds{start,end})`. Buckets aligned to epoch multiples of the interval; end inclusive -> 24h aligned range gives **25** buckets.
  - `y = doc_count`, `x = bucket key (ms)`.
- **Comparison:** `offset` (e.g. `1d`): `offsetInMs = start - moment(start).subtract(offset)`; previous range = `[start-offsetInMs, end-offsetInMs]`, same interval; previous timeseries x shifted by `dateDiff = firstCurrentGroup.timeseries[0].x - previousGroup.timeseries[0].x` (uses the FIRST group of the current result for every group; if there is no current group, no shift is applied (`undefined?.[0].x` -> NaN/0, Unverified); returns `[]` when previous empty). `previousPeriod` omitted when no `offset`.
- **Response shape:**
```ts
{ currentPeriod: Record<groupId,{groupId; timeseries:{x:number;y:number}[]}>; previousPeriod: Record<groupId,{groupId; timeseries:{x:number;y:number}[]}> }
```
- **ClickHouse:**
```sql
SELECT grouping_key AS groupId, intDiv(toUnixTimestamp64Milli(ts), {B}*1000)*{B}*1000 AS x, count() AS y
FROM otel_errors WHERE ServiceName={svc} AND grouping_key IN ({ids}) AND ts BETWEEN {start} AND {end} AND {environment} AND {kql}
GROUP BY groupId, x ORDER BY groupId, x;   -- then zero-fill every bucket from floor(start/B) to floor(end/B) inclusive (per group)
```
  `{B}` seconds from shared bucket size. Groups with no events in the window are absent from the map (not zero series).
- **Edge cases:** group in `groupIds` with 0 events in period -> missing key (UI must default to zeros); max 500 groups; `groupIds` empty -> `{currentPeriod:{},previousPeriod:{}}`.

---

### DC-ERR-04 Error occurrences distribution (histogram)
- **Feeds:** svc-errors "Error occurrences" chart; error-group page chart (with `groupId`).
- **Endpoint:** `GET /internal/apm/services/{svc}/errors/distribution?environment&kuery&start&end&offset?&groupId?&transactionName?&bucketSizeInSeconds?`.
- **Source:** raw error events.
- **Computation:**
  - `bucketSize(ms) = bucketSizeInSeconds ? *1000 : floor((endWithOffset - startWithOffset) / 15)` (BUCKET_TARGET_COUNT = 15; NOT the auto-interval helper). 24 h -> 5 760 000 ms (96 min).
  - filter: `service.name`, range `[start,end]`, env, kuery, `error.grouping_key = groupId` (if set), `transaction.name = transactionName` (if set), **`NOT error.type = 'crash'`**.
  - `histogram(@timestamp, interval=bucketSize, min_doc_count 0, extended_bounds{start,end})`; buckets align to multiples of `bucketSize` from epoch 0 (first key 08:00 for a 09:00 start) -> 16 buckets for 15 nominal. `x = key`, `y = doc_count`.
- **Comparison:** `offset`: second identical query over `[startWithOffset, endWithOffset]` with the SAME `bucketSize`; `previousPeriod.x` shifted by `current[0].x - previous[0].x` (`offsetPreviousPeriodCoordinates`); `[]` if no offset or previous empty. `bucketSize` returned = ms.
- **Response shape:** `{ currentPeriod:{x:number;y:number}[]; previousPeriod:{x:number;y:number}[]; bucketSize:number }`
- **ClickHouse:**
```sql
SELECT intDiv(toUnixTimestamp64Milli(ts), {B})*{B} AS x, count() AS y
FROM otel_errors
WHERE ServiceName={svc} AND ts BETWEEN {start} AND {end} AND {environment} AND {kql}
  AND ({groupId}='' OR grouping_key={groupId}) AND ({txnName}='' OR txnName={txnName})
GROUP BY x ORDER BY x;   -- zero-fill x from floor(start/B)*B to floor(end/B)*B step B
```
  `error.type='crash'` is a mobile concept; OTel has none -> no-op.
- **Edge cases:** no events -> all-zero buckets (not empty array); transaction name for an error = name of the transaction doc it belongs to (ES denormalises `transaction.name` onto errors; OTel errors from APM Server carry no `transaction.name` unless added) - Unverified, likely requires join to the span's transaction.

---

### DC-ERR-05 Error group samples
- **Feeds:** error-group page sample pager ("occurrence N of M").
- **Endpoint:** `GET /internal/apm/services/{svc}/errors/{groupId}/samples?environment&kuery&start&end`.
- **Source:** raw error events.
- **Computation:** filter `service.name`, `error.grouping_key=groupId`, range, env, kuery; `should transaction.sampled=true` (boost only). Sort `_score DESC, @timestamp DESC`; `size = 10000`, `track_total_hits = 10000`. `errorSampleIds = hits.map(error.id ?? _id)`; `occurrencesCount = total.value` (caps at 10 000). Effective order: sampled-transaction errors first (newest first), then the rest (newest first). OTel has no `transaction.sampled` on child-span errors (only txn-level ones carry it) -> in the fixture every doc scored equal; in CH treat all as sampled: order by `ts DESC`.
- **Comparison:** none.
- **Response shape:** `{ errorSampleIds: string[]; occurrencesCount: number }`
- **ClickHouse:**
```sql
SELECT error_id FROM otel_errors WHERE ServiceName={svc} AND grouping_key={groupId} AND ts BETWEEN {start} AND {end} AND {environment} AND {kql}
ORDER BY ts DESC LIMIT 10000;
SELECT count() FROM ... (same filter)   -- min(count, 10000)
```
- **Edge cases:** none -> `{errorSampleIds:[], occurrencesCount:0}`; UI then 404s on the detail.

---

### DC-ERR-06 Error sample detail
- **Feeds:** error-group page body (message, culprit, stack trace, request context, transaction link) .
- **Endpoint:** `GET /internal/apm/services/{svc}/errors/{groupId}/error/{errorId}?environment&kuery&start&end` (groupId is only in the path; not used in the query).
- **Source:** raw error event + its transaction doc.
- **Computation:**
  - error query: `service.name`, range, env, kuery, `(error.id = errorId OR _id = errorId)`, size 1. Fields: `_id, agent.name, processor.event, timestamp.us, @timestamp, service.name, error.grouping_key, trace.id, transaction.id, span.id, agent.version, processor.name, service.language.name, error.culprit, error.stack_trace, error.exception.message/handled/type, error.id, error.message, error.type, url.full, http.request.method, http.response.status_code, transaction.page.url, user_agent.name, user_agent.version`; `_source`: `error.exception` (array incl. `stacktrace` frames `{filename, classname, function, line.number, module, exclude_from_grouping}`), `error.log`.
  - `error.exception` = `_source.error.exception[]` if non-empty else `[fields exception]`; `error.id = error.id ?? _id`.
  - transaction lookup: `getTransaction(transaction.id ?? span.id, trace.id)` in range; any exception -> `transaction: undefined`. Returns all transaction fields (host, user_agent, url, service, kubernetes, labels, http, `transaction.*`, cloud...). Missing error -> HTTP 404 (Boom notFound).
- **Comparison:** none.
- **Response shape:**
```ts
{ error:{ '@timestamp'; timestamp:{us}; trace?:{id}; transaction?:{id}; span?:{id}; agent:{name,version}; service:{name; language?:{name}}; processor:{name,event};
          url?:{full}; http?:{request?:{method}; response?:{status_code}}; user_agent?:{name,version};
          error:{ id; grouping_key; culprit?; stack_trace?; message?; type?; exception?:{type?;message?;handled?;stacktrace?:Frame[]}[]; log? } };
  transaction?: TransactionDoc }
```
- **ClickHouse:** `SELECT * FROM otel_errors WHERE ServiceName={svc} AND error_id={errorId} AND ts BETWEEN {start} AND {end}` then `SELECT * FROM otel_traces WHERE TraceId=? AND SpanId=?` for the transaction. Frames are parsed Java frames (DC-ERR-01); non-Java: show `stack` as `error.stack_trace` text. HTTP/url fields from the span's `http.*`/`url.*` attributes.
- **Edge cases:** error outside `[start,end]` -> 404; transaction missing -> panel renders without transaction link; `culprit` missing for OTel.

---

### DC-ERR-07 Unprocessed OTel errors
- **Feeds:** banner/callout on svc-errors listing OTel exceptions that arrived as log records, not as APM error docs ("unprocessed"); also counted on waterfall rows (DC-WF-01).
- **Endpoint:** `GET /internal/apm/services/{svc}/errors/unprocessed_otel?environment&kuery&start&end&maxRows?` (`maxRows` 1..500, default 500, `MAX_UNPROCESSED_OTEL_ERRORS=500`). Trace variant: `getUnprocessedOtelErrors` (trace.id + `span.id` exists or = docId) used by `unified_traces/{id}`.
- **Source:** OTel *logs* data (`logs-*.otel-*`, i.e. `otel_logs`), documents WITHOUT `processor.event` (never converted by APM Server). It is an exception-bearing log record, not a span event; it has no grouping key and cannot be grouped/clicked.
- **Computation:** filter `service.name`, range, env, kuery AND (`event.name='exception'` OR exists `exception.type` OR exists `exception.message`) AND NOT exists `processor.event`; `size = maxRows+1`, sort `@timestamp DESC`; `maxCountExceeded = hits > maxRows`; map: `id=_id`, requires `service.name` and `@timestamp` (else dropped), `timestamp.us = timestamp.us ?? ms*1000`, `span.id`, `trace.id`, `eventName`, `error.exception.{type,message}`, `index`.
- **Comparison:** none.
- **Response shape:** `{ unprocessedOtelErrors:{id; source:'unprocessedOtel'; span?:{id}; trace?:{id}; timestamp:{us}; eventName?; service:{name}; error:{exception:{type?;message?}}; index}[]; maxCountExceeded:boolean }` (fixture: `[]`, false).
- **ClickHouse:**
```sql
SELECT concat(TraceId, SpanId, toString(Timestamp)) AS id, Timestamp, TraceId, SpanId, ServiceName,
       LogAttributes['event.name'] AS eventName, LogAttributes['exception.type'] AS type, LogAttributes['exception.message'] AS message
FROM otel_logs
WHERE ServiceName={svc} AND Timestamp BETWEEN {start} AND {end} AND {environment on ResourceAttributes} AND {kql}
  AND (LogAttributes['event.name']='exception' OR LogAttributes['exception.type']!='' OR LogAttributes['exception.message']!='')
ORDER BY Timestamp DESC LIMIT {maxRows}+1;
```
  In a CH-only design all span-event exceptions are already errors (DC-ERR-01), so this endpoint is only for `otel_logs` records; may return `[]` when the logs pipeline carries no exception logs.
- **Edge cases:** `maxCountExceeded` -> show "showing first 500"; records without ServiceName dropped.

---

## Shared helpers used (to merge into DC-SHARED)
- Time range filter: `Timestamp BETWEEN {start} AND {end}`, inclusive both ends (ES `gte/lte` epoch_millis).
- Environment filter (`ENVIRONMENT_ALL` = none; `ENVIRONMENT_NOT_DEFINED` = empty attribute) on `ResourceAttributes['deployment.environment.name']`.
- Kuery filter `{kql}` translated to ClickHouse predicates.
- Auto bucket size `getBucketSize({start,end,numBuckets,minBucketSize}) = max(calculateAuto.near(numBuckets, duration).asSeconds(), minBucketSize||1)` (used by DC-ERR-03). Distribution (DC-ERR-04) uses its own `floor(range/15)` ms rule.
- Offset / comparison: `getOffsetInMs` (`offsetInMs = start - moment(start).subtract(offset)`; shift both bounds) and `offsetPreviousPeriodCoordinates` (x shifted by first-bucket difference).
- Zero-filled epoch-aligned histogram (`extended_bounds`).
- `transaction vs span` classification and `event.outcome`, `span.type/subtype`, `agent.name`, `service.environment` expressions from SPAN_SOURCE.md.
- Top-N terms `size 500` + `sum_other_doc_count` overflow flag pattern (LIMIT 501).
- `maxTraceItems=5000` config constant and `10000` sample/page caps.

## Unresolved
- Which waterfall callers pass `entryTransactionId` to the component (affects ancestors visible), and which flyout endpoints 9.6 calls (only `event_metadata` captured).
- `transaction.name` on OTel error docs (needed by `distribution?transactionName`).
- Exact hash function in the deployed apm-server (md5 per upstream source, not verifiable here; fixture keys are generator-made 16-hex).
- Java frame parser (`Caused by`, `... N more`) cannot be expressed fully in plain SQL; do it in the collector.
