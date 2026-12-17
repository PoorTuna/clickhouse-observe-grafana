# APM LOGS spec (area LOGS) - ClickHouse Observe APM, OTel-collector dataset

Status 2026-12-16. Source of behaviour: Kibana 9.6 probes (`kibana-apm/probe/signals-alerts/SPEC.md` APM-SIG-01..03, `licensed/SPEC.md` APM-LIC-11, contracts `signals-alerts.md`). Source of data: lab `otel.otel_logs` (`findings/ddl_logs.sql`), measured below. Observe building blocks: Discover `src/pages/LogsExplorer.tsx`, URL codec `src/data/urlState.ts` (keys `q`, `filters`, `cols`, `sort`, `from`, `to`, `ds`, `interval`, `bd`, `refresh`, `ss`, `rt`, plus inbound `traceId`, `dsUid`), trace link `src/data/traceToLogsLink.ts`, column mapping `config.columns.{severity,traceId,serviceName}` (`src/types.ts`), patterns spec `docs/spec/10-discover.md` DISC-PATTERNS-01.

Lab caveat: the logs pipeline had only run ~2 minutes when measured (otel_logs 2026-12-15 22:41-22:43 UTC, ~12.4k rows, 16 services). Numbers are shape evidence, not steady-state rates; re-measure after an hour of load. All queries ran with `max_execution_time=30`, time filter `Timestamp > now() - INTERVAL 3 DAY` standing in for the picker range.

Conventions: `{t0}`/`{t1}` = picker range (DateTime64), `{svc}` = service name, `{logs}` = admin-configured logs table (default `otel.otel_logs`), `{spans}` = `otel.otel_traces`. Column names come from the data view's column mapping, not hard-coded; shown here as the OTel-exporter defaults.

---

## APM-LOGS-01 Logs data source (what an admin configures)

- **Kibana:** APM reads `logs-*` (data view `logs*,-logstash*,filebeat-*`, Observability advanced setting `observability:logSources`); service scoping is by `service.name` / `service.environment` and, for unlabelled logs, `container.id`.
- **We:** APM settings (APM-SET area; this spec states only the logs part) holds one **Logs source**:
  | Setting | Default | Notes |
  | --- | --- | --- |
  | Logs data view | auto-detected: first Observe data view whose table has columns `TraceId`, `SpanId`, `SeverityNumber`, `Body`, `ServiceName` (the otel exporter shape) | picker of existing Observe data views, same component as Discover's `ds` picker |
  | Column roles | taken from the data view's mapping: `serviceName`, `severity` (text), `traceId`, plus **new optional roles** `spanId`, `severityNumber`, `body`, `attributes` (Map) | if the view lacks `traceId` the trace-logs features are disabled, not errored |
  | Environment column | `ResourceAttributes['deployment.environment.name']` (materialised `__otel_materialized_deployment.environment.name` when present) | lab has NO environment attribute: environment filter hidden when no value exists in range (same rule as other APM tabs) |
  | Error severity threshold | `SeverityNumber >= 17` | admin can lower to 13 (WARN) for apps that log failures as warnings (see 08) |
- **Lab check:** table `otel.otel_logs`, ORDER BY `(toStartOfFiveMinutes(Timestamp), ServiceName, Timestamp)`, TTL 3 d, `idx_trace_id` text index on `TraceId`, `idx_lower_body` text index on `lower(Body)`. Rules: service filter by `ServiceName` is index-friendly (sort key); `TraceId = ?` uses the token index; Body substring uses `idx_lower_body` only when KQL compiles to `lower(Body)` (see Observe `docs/data-view-setup.md` skip-index rule).
- **No logs source configured / table missing:** Logs tab hidden in the service tab strip (Kibana also hides tabs lacking data); `Trace logs` action and Logs card tab hidden; trace sample card omits the count. Settings page shows a one-line warning "No logs data view; log features are off." with a `Choose data view` link.
- **Validation on save:** run `SELECT 1 FROM {logs} WHERE {ts} > now() - INTERVAL 1 HOUR LIMIT 1`; warn (not block) when empty.

## APM-LOGS-02 Service Logs tab: layout

Route `/a/<plugin>/apm/services/{svc}/logs` (Observe APM route convention). Tab strip position as Kibana: `... Infrastructure | Logs | Alerts`.

Layout, top to bottom:
1. Shared service header and global filter bar (time picker, Environment, KQL bar as in the other tabs). Kibana's separate "Search for log entries" box is **dropped**: the Observe KQL bar (`q`) is the log search. Reason: one search bar per page, matches Discover.
2. Action row (right of the mode switch, left-aligned like Kibana): mode dropdown `Log events` | `Log patterns` (APM-LIC-11 parity; our patterns need no licence), then link `Open in Discover` (icon external).
3. Embedded Discover (histogram + Documents/Patterns/Field statistics) scoped to the service. Embedded = the real `LogsExplorer` component in "embedded" mode: no left nav, no data-source picker, no saved-search menu, scope pill locked, own scroll. Height: fills the viewport minus header; min 480 px.

Controls and states:
- Log events mode = Discover Documents tab with the histogram; default columns `Timestamp`, `SeverityText` (badge), `Body` (Summary-like single line, ellipsis, expandable row); `SpanId`/`TraceId` available through "Columns". Sort `Timestamp desc` (Kibana: `@timestamp desc`).
- Row count label `N documents` as Discover.
- Loading: Discover skeleton. Empty: "No logs for {svc} in this range" + hint "Logs need the service to export OTLP logs; see Settings > Logs source" when the table has zero rows for the service in 3 d (query below), else "No results match your search".
- Error: Discover's standard query error banner (ClickHouse message) with Retry.
- Refresh and range follow the APM global time range; changing range updates `from`/`to`.

URL keys (APM page): `from`, `to`, `q` (KQL), `environment`, `mode` (`events`|`patterns`, absent = events; Kibana kept mode out of the URL, we put it in so it survives reload/share, a deliberate improvement), `filters` (pills, same JSON as Discover), `cols`, `sort`. Same names as Discover so `Open in Discover` is a straight copy.

**Counts probe (per-service log rate, last 3 d window, lab):**
```sql
SELECT ServiceName, count() n, countIf(SeverityNumber>=17) errors
FROM otel.otel_logs WHERE Timestamp > now() - INTERVAL 3 DAY GROUP BY ServiceName ORDER BY n DESC
```
Result sample (2-min of data): accounting 6004, frontend-web 2582, frontend-proxy 965, kafka 855, product-catalog 505, frontend 278, cart 114, load-generator 96 ... email 2. Used to decide tab visibility: show Logs tab iff `count() > 0` for `{svc}` in the **last 24 h or the picker range**, whichever is wider (cheap thanks to the ServiceName sort key).

## APM-LOGS-03 Service scoping filter (the "Contextual log entries" equivalent)

- **Kibana:** `service.name = svc [AND service.environment = env] OR (container.id IN service containers AND no service.name)`, pill alias "Contextual log entries".
- **We:** `ServiceName = {svc}` plus optional `{env}`; **drop the container-id branch**. Reason: OTel SDK logs always carry resource `service.name` (lab: 16/16 services emitting logs have it in ServiceName, no blank ServiceName rows). Exception: container logs from a filelog receiver would have no service; deferred and noted as extension (`APM-LOGS-14`).
- Rendered in embedded Discover as a locked pill `Service: {svc}` (not removable, greyed x), alias like Kibana's but text is the plain predicate. In `Open in Discover` it becomes a normal removable pill: `filters=[{col:ServiceName,op:'=',value:svc}]` plus env pill.
- WHERE: `ServiceName = {svc} AND Timestamp >= {t0} AND Timestamp < {t1}` + `ResourceAttributes['deployment.environment.name'] = {env}` when env selected.
- Service name is the OTel `service.name` string. Edge: `frontend` (SSR node) vs `frontend-web` (browser RUM) and `frontend-proxy` are three distinct services in the lab; browser logs are NOT merged into `frontend`.

## APM-LOGS-04 Log events vs Log patterns mode

- **Kibana (LIC-11):** dropdown `Log Events` / `Log Patterns`; patterns grid columns `Pattern`, `Events`, `Change type` (Spike/Other), `Change at`, `Timeline`; details flyout; computed with ES|QL categorize, no ML.
- **We:** reuse Observe Discover **Patterns tab** (DISC-PATTERNS-01) rather than a second implementation: mode `patterns` = embedded Discover with tab Patterns preselected and the Documents tab hidden. Columns: expand, `Pattern` (monospace, variable tokens as `*`), `Events` (count, right, sortable, default desc), `Change type`, `Change at`, `Timeline` (mini bars), row actions `Filter for pattern` / `Filter out pattern` (Discover) and `Open in Discover`.
- ClickHouse categorisation (no ML): normalise then group. Lab-tested expression (first 200 chars of Body):
```sql
SELECT replaceRegexpAll(replaceRegexpAll(replaceRegexpAll(substring(Body,1,200),
         '[0-9a-fA-F]{8,}','*'),'[0-9]+(\\.[0-9]+)?','*'),'\\{[^}]*\\}','*') AS pattern,
       count() c, min(Timestamp) first_seen, max(Timestamp) last_seen
FROM otel.otel_logs WHERE ServiceName={svc} AND Timestamp BETWEEN {t0} AND {t1}
GROUP BY pattern ORDER BY c DESC LIMIT 100
```
  Result (accounting + product-catalog): `Order details: *.` 3003; `Duplicate order received, skipping.` 3001; `Found * products from database` 100; `Listed * products in * ms` 100; `slow query on catalog.products: GetProduct took *s` 58; `Product found: Roof Binoculars (*ZYFJ*GM*N) in * ms` 50.
  **Defect found:** product ids like `OLJCESPC7Z` are partially eaten by the digit rule, giving `(*ZYFJ*GM*N)`, three separate patterns for one message shape. Rule: also replace `[A-Z0-9]{8,}` tokens (mixed-case id tokens, 8+ chars) with `*` BEFORE the digit rule, and treat names after `Product found:` as constants only if low-cardinality: implement as a token pass in the app (group by first-pass pattern, then merge patterns whose nonconstant ratio > 0.5). Accept that `Product found: <name>` can stay split by product name (names are real variety), same as Kibana's categoriser would.
- Change type/Change at: split range into 14 buckets (Discover rule). `Spike`: the peak bucket has >= 5 events, is above mean + 3*stddev or >= 3x the mean of the other buckets, and at most 2 buckets reach half the peak (a short burst); `Change at` = that bucket. `Step change`: the best two-sided mean split moves the level for good (shift >= 50% of the larger side and >= 5 events moved; a new pattern steps at its first bucket); `Change at` = the split bucket. Anything else is flat: `No change`, `Change at` = `-`. (Fix round 2026-12-16: the first rule labelled everything `Other`, the z-score alone could hardly fire over 14 buckets.) Kibana "Dip/Trend" labels not produced.
- Details flyout (`Category details`): pattern, `Open in Discover`, document grid restricted by the pattern. **Differs from Kibana's bug** (flyout count 3,382 vs row 1,481): ours applies exactly the same service filter + KQL + range + `pattern = X` filter, so counts match the row. Pattern filter SQL: `<normalise expr>(Body) = {pattern}`; no index use (full scan of the service/time slice, acceptable: sort-key prunes by service and time).
- KQL typed in the bar DOES narrow patterns (Kibana test inconclusive); ours applies `q` and pills to both modes.
- Sampling: for > 1M rows in range, apply `SAMPLE`-free alternative `WHERE cityHash64(Timestamp) % 10 < 3` (random 30 %, same as DISC-PATTERNS), label "Based on a 30% sample".

## APM-LOGS-05 Trace logs: transaction detail Logs tab

- **Kibana:** trace sample card tabs `Timeline | Metadata | Logs`; Logs tab = Discover grid filtered `trace.id`, all services, newest first; buttons `View full trace`, `Open full trace in Discover`, `Investigate`.
- **We:** the trace sample card (APM transactions area) gets tab `Logs` (hidden when no logs source). Content: embedded Discover (events mode only, no patterns, no histogram by default) with locked pill `Trace ID: {traceId}`, range = **trace start - 5 min .. trace end + 5 min** (Observe `TIME_PAD_MS = 5 min`, same padding as `traceToLogsLink.ts`; trace window from `otel_traces_trace_id_ts` lookup, which gives min/max Timestamp per TraceId). Columns: `Timestamp`, `ServiceName`, `SeverityText` badge, `Body`. Sort `Timestamp asc` here (differs from Kibana's newest first): a trace read top-down matches the waterfall order. Reason: causal reading.
- WHERE: `TraceId = {traceId} AND Timestamp BETWEEN {from} AND {to}` (index `idx_trace_id` + partition by day pruning).
- Count badge on the tab label: `Logs (N)`; N from APM-LOGS-07.
- Row click: highlight corresponding span in the waterfall when `SpanId` matches (`APM-LOGS-09`).
- Empty: "No logs for this trace. {n} of the services in this trace do not export logs" with list (from 11 coverage table). Error: standard.
- Lab trace coverage: `4258 / 18275` root-bearing traces (23 %) have at least one log in the 2-minute log window (traces older than the logs pipeline have none, so true coverage needs a steady-state measurement). 4162 distinct TraceIds appear in 9242 trace-bearing logs.

## APM-LOGS-06 "Trace logs" action and Discover cross links

- **Observe already has** (`src/data/traceToLogsLink.ts`): an AppPlugin link in Grafana Explore's trace view header; builds `/logs?traceId=<hex>&dsUid=<uid>&from=<startMs-5min>&to=<endMs+5min>`, only for datasource type `grafana-clickhouse-datasource` and a hex trace id (`isHexTraceId`); `LogsExplorer` seeds a filter pill `config.columns.traceId = traceId` (line ~155-161) and a row's `getTraceHref` goes the other way (log row -> trace in Explore).
- **We add:**
  1. APM trace sample card action menu item `Trace logs` (replaces Kibana's "View in Discover / Investigate" entry; we have no Investigate). It navigates to Discover with the SAME inbound contract: `traceId`, `dsUid`, `from`, `to` (padded). No new Discover code is needed; Discover only needs the logs data view chosen by dsUid+`ds` = the APM logs data view (`ds` param from 01) so the pill resolves.
  2. Waterfall/error detail "Logs for this span" (09) uses the same link plus `spanId` pill: add inbound key **`spanId`** in `traceToLogsLink` + `urlState` (`DecodedLogsUrlState.spanId`), seeded like `traceId` only when `config.columns.spanId` exists. Backward compatible.
  3. In Discover the trace link on a log row is unchanged; APM adds `Open in APM` for rows whose `TraceId` joins a span (async check in 10), linking to the transaction view.
- **Kibana vs us:** Kibana opens in same tab with absolute `_g` time; we also use absolute `from`/`to` (ms epoch) because the trace window is absolute; same-tab navigation, back button returns to APM.
- Edge: trace id present in logs but spans expired (traces TTL 72 h equals logs TTL 3 d here, so logs can OUTLIVE spans if admin keeps logs longer): Discover shows the logs, `Open in APM` hidden.

## APM-LOGS-07 Log counts on the trace sample card

- **Kibana:** "5 documents" in the Logs tab header; no number on the card header.
- **We:** card tab label `Logs (N)` and, in the card's header summary line, `N logs, E errors` when N > 0. Single query run once per sampled trace (debounced on sample change):
```sql
SELECT count() AS n, countIf(SeverityNumber >= 17) AS errors, uniqExact(ServiceName) AS services
FROM otel.otel_logs
WHERE TraceId = {traceId} AND Timestamp BETWEEN {from} AND {to}
```
  Lab (trace of checkout failure): returns single-digit counts. Badge colour: neutral; `E>0` shows red text. N > 999 -> `1k+` (LIMIT-safe: `SELECT count()` with `max_rows_to_read` guard, fall back to `>999` on error).
- Loading: skeleton pill; error/no source: no badge (never block the card).

## APM-LOGS-08 Severity normalisation

Lab facts (SeverityText x SeverityNumber, 3 d):
| SeverityText | SeverityNumber | Rows |
| --- | --- | --- |
| `` (empty) | 0 | 965 (frontend-proxy Envoy access log, unparsed) |
| `INFO` | 0 | 2 |
| `` (empty) | 9 | 2582 (frontend-web browser events) |
| `INFO` | 9 | 1665 |
| `Information` | 9 | 6118 (.NET accounting) |
| `info` | 9 | 290 (pino, frontend) |
| `WARN` | 13 | 86 |
| `warn` | 13 | 2 |
| `ERROR` | 17 | 6 |
| `error` | 17 | 3 |
Findings: (a) text spelling varies per SDK (`Information`, `info`, `INFO`, empty); (b) number is reliable except Envoy (0 = UNSPECIFIED) and two `INFO`/0 rows; (c) no TRACE/DEBUG/FATAL appear in this window.

Rules:
1. **Effective level = bucket of `SeverityNumber`** when `SeverityNumber > 0`: 1-4 `trace`, 5-8 `debug`, 9-12 `info`, 13-16 `warn`, 17-20 `error`, 21-24 `fatal` (OTel Logs Data Model ranges). Else (0) map `lower(SeverityText)` through: `trace|debug|info|information|notice->info`, `warn|warning->warn`, `err|error|critical|crit|severe->error`, `fatal|emergency|alert->fatal`; else `unknown`.
2. Level column/badge/colours (Observe severity palette): trace/debug grey, info blue, warn amber, error red, fatal dark red, unknown outline grey. Badge text = normalised level (`info`, not `Information`) uppercase `INFO`.
3. Implemented as a computed expression, NOT a stored column, in the data-view layer:
```sql
multiIf(SeverityNumber>=21,'fatal',SeverityNumber>=17,'error',SeverityNumber>=13,'warn',SeverityNumber>=9,'info',SeverityNumber>=5,'debug',SeverityNumber>=1,'trace',
        lower(SeverityText) IN ('err','error','critical','crit','severe'),'error',lower(SeverityText) IN ('warn','warning'),'warn',
        lower(SeverityText) IN ('info','information','notice'),'info','unknown') AS level
```
   KQL `log.level: error` (Kibana's key) maps to this expression; `SeverityText: error` stays a literal text match.
4. Discover breakdown/histogram by severity (`bd=severity`) should use the normalised level so stacked colours do not split `info`/`Information`/`INFO` (the `bd=severity` default currently stacks by raw `SeverityText`; ask: implement via the data view's severity column override).
5. Empty-text/0 rows (Envoy, browser) show `unknown`; Envoy rows stay in the Logs tab but are never counted as errors even for 5xx lines (parse of HTTP status out of scope).

## APM-LOGS-09 Span-to-logs and logs-to-trace navigation

- Span flyout (waterfall): button `Logs for this span` (hidden if logs source missing). Opens Discover with pills `TraceId`, `SpanId` (06.2). Count shown on the button `Logs (n)` from:
```sql
SELECT SpanId, count() n FROM otel.otel_logs
WHERE TraceId={traceId} AND Timestamp BETWEEN {from} AND {to} GROUP BY SpanId
```
  fetched once per trace (same call as 07 without the aggregate), then per-span lookup client-side. Spans with n>0 show a small log glyph in the waterfall row.
- Log row -> trace: `TraceId` cell action `View trace in APM` (new) + existing Explore trace link. Log row -> span: `SpanId` cell action `View span in waterfall` opening the transaction with `?spanId=`. Disabled with tooltip "Trace not found in the selected range" when the join misses (10).
- Kibana: log flyout lists `Trace ID` text but no span filter, span flyout has no Logs tab (`Not observed`); this is a feature we add because both IDs are real columns.
- Join cost: `TraceId = ?` index lookup; verified 4162 distinct trace ids, join to `otel_traces` below.

## APM-LOGS-10 Correlation coverage (measured, per service)

Query (logs with TraceId; does the trace exist in spans; does the exact SpanId exist):
```sql
SELECT l.ServiceName, count() n, countIf(s.TraceId!='') traceMatch, countIf(sp.SpanId!='') spanMatch
FROM (SELECT ServiceName,TraceId,SpanId FROM otel.otel_logs WHERE Timestamp>now()-INTERVAL 3 DAY AND TraceId!='') l
LEFT JOIN (SELECT DISTINCT TraceId FROM otel.otel_traces WHERE Timestamp>now()-INTERVAL 3 DAY) s ON l.TraceId=s.TraceId
LEFT JOIN (SELECT TraceId,SpanId FROM otel.otel_traces WHERE Timestamp>now()-INTERVAL 3 DAY) sp ON l.TraceId=sp.TraceId AND l.SpanId=sp.SpanId
GROUP BY 1 ORDER BY n DESC
```
Result (counts include join row-multiplication noise; values as returned):
| Service | Logs total | with TraceId | % with TraceId | trace found | span found |
| --- | --- | --- | --- | --- | --- |
| accounting | 6004 | 6004 | 100 | 100% | 100% |
| frontend-web | 2582 | 455 -> 1340 later | 17.6 (early) | 100% | 100% |
| frontend-proxy | 965 | 948 | 98.2 | 99.5% | 98.9% |
| product-catalog | 505 | 505 | 100 | 100% | 98% |
| frontend | 278 | 278 | 100 | 100% | 96% |
| cart | 114 | 114 | 100 | 100% | 100% |
| load-generator | 96 | 89 | 92.7 | 96.7% | 90% |
| fraud-detection | 91 | 91 | 100 | 100% | 97% |
| currency / recommendation / shipping / checkout / ad / payment / email | 78 / 70 / 24 / 21 / 15 / 12 / 2 | 78 / 68 / 24 / 16 / 15 / 12 / 2 | 100 / 97 / 100 / 76 / 100 / 100 / 100 | 100% | ~100% |
| kafka | 855 | 0 | 0 | n/a | n/a |
Findings and rules:
- Unmatched trace/span (frontend-proxy 5, frontend 11, load-generator 7) = spans not yet flushed (spans batch later than logs within the same few seconds) or sampling drops; treat as eventual: UI never errors on a miss, shows the log's ids as plain text.
- `frontend-web` mixes logs with and without trace (browser events outside spans); `kafka` never has TraceId (JVM broker logger, no span context). So Logs tab counts for these services diverge from trace-log counts; no UI warning, but the coverage panel (below) tells the admin.
- **Admin coverage panel (new, Settings > Logs source > "Correlation health"):** table per service: logs, % with TraceId, % trace found, % span found, for the last hour; rows < 50 % flagged amber "Logs not correlated to traces". Query = the above with `{t0}..{t1}`; run on demand with a spinner, cached 5 min.
- Trace-level coverage: 23 % of traces (4258/18275) have logs in the window; do not show as a metric on service overview.
- Spans that contain `exception` events do not need logs; an error log with trace id is usually the same failure as an error span (11).

## APM-LOGS-11 Log-derived errors ("unprocessed OTel errors", DC-ERR-07)

- **Kibana:** errors group from `logs-*` with `error.exception.*`/`exception.type` where severity >= error and the log is not already tied to an APM error doc (the "unprocessed OTel errors" bucket). Re-base `rebase/waterfall-errors.md` DC-ERR-07: UNAVAILABLE without logs, SQL `LogAttributes['exception.type']` applies verbatim once logs exist.
- **Lab facts (3 d, 2 min of logs):** 10 logs carry `exception.type`; 13 logs have `SeverityNumber IN (13,17)` from fraud-detection (69), product-catalog (58), load-generator (4 warn + 3 error), payment (2 warn), frontend (6 error), recommendation (2 error), checkout (2 warn + 1 error). Exceptions by severity: 9 at 17, **payment's exception log is at WARN (13)**; so a severity-only rule misses it. Exception attributes: `exception.type`, `exception.message`, `exception.stacktrace` (stack length 308-2760 chars; Go checkout has type `*status.Error` and no stack; recommendation Java `java.io.InterruptedIOException`, node frontend types are gRPC codes `14`, `4`).
- **Rule (ours):** a log is an *error log* iff `level in (error, fatal)` (08) OR `LogAttributes['exception.type'] != ''`. Admin threshold in 01 can lower severity to warn. Grouping key identical to DC-ERR-01 (`md5(type || frame tokens)`, type-only when stack absent, message only when type empty); log errors and span-event errors are **merged by that key** on the Errors page, with source column `Span event` / `Log` / `Both`. Reason: in the lab every frontend/checkout error log's trace also holds the exception span event (6/6 and 1/1 hasExceptionEvent and hasErrorSpan), so counting both double-counts. Dedup rule: skip a log error when the same TraceId+SpanId has an `exception` event with equal `exception.type` (and message prefix); count it only as source `Both`.
- "Unprocessed" bucket = error logs that fail the dedup (no matching span event). Lab: recommendation `InterruptedIOException timeout` x2 (`TraceId` empty: exporter's own failure logs, "Failed to export N logs/spans"), load-generator `Failed to export spans batch...` x3. These are collector-health noise: provide the admin filter `exclude Body LIKE 'Failed to export%'` as a saved default pill off by default; show in a dismissible hint.
- Query (error logs, grouped):
```sql
SELECT ServiceName, LogAttributes['exception.type'] AS type,
       any(LogAttributes['exception.message']) AS msg, count() n, max(Timestamp) last_seen,
       any(TraceId) sample_trace
FROM otel.otel_logs
WHERE Timestamp BETWEEN {t0} AND {t1} AND ServiceName={svc}
  AND (SeverityNumber >= 17 OR LogAttributes['exception.type'] != '')
GROUP BY ServiceName, type ORDER BY n DESC
```
  Sample result: frontend `4` x5 (`CallOptions deadline exceeded after 1.99...s`), frontend `14` x1, checkout `*status.Error` x1, payment `Error` x1 (WARN), recommendation `java.io.InterruptedIOException` x2.
- Dedup detail needs a second query against spans (`has(Events.Name,'exception')` per trace). Compute only for the visible page of groups (<= 25 sample traces).
- Error detail "Logs" link: sample error log -> Discover `traceId` link (06).

## APM-LOGS-12 Service overview: log charts (optional, recommended)

Add one optional pair to the service overview (APM-SO area), collapsed under a `Logs` card only when a logs source exists and the service has logs:
- `Log rate` stacked bars by normalised level; `Error logs` line (count per bucket). Click on a bucket -> Logs tab with `from/to` set to the bucket and `q=level:error` for the error series.
```sql
SELECT toStartOfInterval(Timestamp, INTERVAL {bucket} SECOND) t, level, count() n
FROM (SELECT Timestamp, <level expr from 08> AS level FROM otel.otel_logs
      WHERE ServiceName={svc} AND Timestamp BETWEEN {t0} AND {t1}) GROUP BY t, level ORDER BY t
```
  Bucket uses Observe's interval rule (`interval=auto`: range/~50, snapped). Kibana has no such chart (decision: new, off by default via a Settings toggle `Show log charts on overview`, to keep the overview identical to Kibana's layout otherwise).

## APM-LOGS-13 Observability alerts and rules (scope note)

Kibana's `apm.error_rate` cannot use logs; log threshold rules are out of APM scope (DC-ALERT). Only deliverable here: the Logs tab `Create alert` is not shown; error log counts reuse 11 query for a future rule type `apm.error_log_count` (open question).

## APM-LOGS-14 Edge cases and decisions found in the lab

| Case | Lab evidence | Behaviour |
| --- | --- | --- |
| Logs with empty Body | frontend-web browser events (`SeverityText` empty, body empty, `EventName` e.g. `browser.resource_timing`; 2419 rows) | Summary column falls back to `EventName` then to `ScopeName`; row never renders blank |
| EventName events as logs | accounting `accounting.order.received` 3003 / `duplicate_skipped` 3001, cart, currency, shipping | Show `EventName` as a muted prefix chip before Body |
| Huge repeats (accounting retry loop 6000 logs in 10 s) | accounting 6004 rows in 10 s | Histogram bar capping unaffected; patterns mode collapses to 2 patterns; default Documents page 100 rows |
| Body with unparsed access line | frontend-proxy Envoy `[ts] "POST ... HTTP/1.1" 200` | level `unknown`; no HTTP parse |
| ServiceName has logs but no spans | kafka (JVM broker, 0 TraceIds) | Logs tab shows; `Open in APM` hidden |
| Spans expire (72 h) before logs (3 d TTL here) | DDL TTL 3 d vs SCHEMA.md 72 h | trace link may resolve in Discover only |
| Missing environment | no `deployment.environment.name` in lab | env filter hidden, scope uses service only |
| Mixed case severity text | table in 08 | normalise (08) |
| Duplicate log of failed span | frontend error logs 6/6 have exception span events | dedup in 11 |
| Resource attribute fallback for scope | `service.name` in ResourceAttributes also exists | `ServiceName` column wins |
| Unlabelled container logs | none in lab | not supported; extension: add OR branch on `ResourceAttributes['container.id'] IN (select container ids of service from spans)` if admin enables "Include unlabelled container logs" |

## Kibana vs us - decisions summary

| Topic | Kibana | Us | Why |
| --- | --- | --- | --- |
| Log source | `logs-*` data view | one configurable Observe data view + column roles | tables are ClickHouse, roles vary |
| Search | extra "Search for log entries" box | Observe KQL bar | one bar |
| Mode in URL | no | `mode=events|patterns` | shareable |
| Patterns | ES|QL categorize, flyout count bug | normalise-regex categories, flyout count exact | no ML, consistency |
| Service scope | name/env OR container id | name/env only | OTel logs always carry service.name |
| Trace logs order | newest first | oldest first | causal reading |
| Span -> logs | none | `Logs for this span` + glyph | SpanId column exists |
| Errors | `logs-apm.error`, unprocessed OTel | error logs merged with span events, dedup | avoid double count (measured 6/6) |
| Severity | log.level | SeverityNumber buckets with text fallback | 5 spellings in lab |

## Open questions / top decisions (summary)

1. Logs source as one admin-picked Observe data view with optional column roles (spanId, severityNumber).
2. Severity effective level from SeverityNumber, fallback to text map; Envoy/browser logs stay `unknown`.
3. Error logs = severity >= error OR `exception.type` set, deduped against span exception events; payment's WARN exception shows why.
4. Add inbound `spanId` key to the existing `traceId`/`dsUid`/`from`/`to` Discover link contract.
5. Re-measure correlation at steady state (only ~2 min of logs in lab); decide whether to turn on the log-chart toggle by default.
