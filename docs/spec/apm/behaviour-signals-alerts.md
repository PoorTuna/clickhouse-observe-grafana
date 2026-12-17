## Feature specs — APM service signals: Logs, Metrics, Infrastructure, Alerts

Kibana 9.6.0, ES licence **Basic**, ML disabled, security off. Probed 2026-12-14 ~14:45-15:15 UTC with `now-24h` / `now-7d` (data ends ~09:53 UTC; the generator was off, so "Last 15 minutes" is empty). Four per-service tabs of `/app/apm/services/<svc>/{logs|metrics|infrastructure|alerts}`, the header "Alerts" menu (rule creation), and the trace-to-logs links. Logs is an embedded Discover grid over `logs-*`; Metrics is Lens-based (JVM table plus charts keyed to the agent language) with an options-list "Node name" control; Infrastructure is a Containers/Hosts pair that is empty for this OTel data; Alerts is an embedded rules-alerts table (empty here). Four APM rule types exist; the anomaly rule exists but errors at execution without Platinum/trial. Screenshots in `shots/`. All `spec-` rules created were deleted (verified `_find` total 0).

Shared header (all four tabs): breadcrumb `Observability > APM > Service inventory > <svc> > <Tab>`; title `<svc>` with agent badge icons and a `+2` overflow badge; right side buttons `Alerts` (menu), `SLOs`, `Add data`, `⋮`. Tab strip: `Overview | Transactions | Dependencies | Errors | Metrics | Infrastructure | Logs | Alerts | Dashboards` (Dashboards has a beaker/tech-preview icon). Tabs not applicable to the service's agent are hidden (frontend, a Node service, shows only `Overview | Transactions | Errors | Alerts | Dashboards` on the Infrastructure URL; Metrics/Logs tabs appear only after data loads). Under the tab strip: an `No SLOs` pill.

### Page layout

| Page | Region | Contents |
| --- | --- | --- |
| Logs | Filter bar | search box "Search for log entries", date picker (`Last 24 hours`, prev/zoom-out/next, `Refresh`); row 2: `Environment` select (`All`) |
| Logs | Action row | link `Open logs in Discover`, popover button `Log Patterns` |
| Logs | Callout | "Unlock advanced log insights" (dismissible x) with `Start free trial`, `See how it works` |
| Logs | Grid | "N documents", toolbar `Columns 2`, `Sort fields 1`, find-in-table, keyboard shortcuts, display options; columns `Actions`, `@timestamp`, `Summary` |
| Metrics | Filter bar | search "Search metrics (E.g. process.pid = "1234")", date picker, `Environment`; row 2 options-list `Node name` (`Any`) |
| Metrics | Body | Lens panels (see APM-SIG-05..08), 2-column grid of dashed-border panels, full-width table on top for JVM |
| Infrastructure | Filter bar | date picker, `Environment`; tabs `Containers`, `Hosts` |
| Alerts | Filter bar | search "Search alerts (e.g. kibana.alert.evaluation.threshold > 75)", kebab at left of search and at right of controls; date picker; controls `Status`, `Rule`, `Group`, `Tags`; `Environment` select |
| Alerts | Body | alerts table or empty state |

### APM-SIG-01 Logs tab: grid and rows

- URL `/app/apm/services/<svc>/logs?environment=&kuery=&rangeFrom=&rangeTo=&comparisonEnabled=&transactionType=request` (kuery = log search text; the page adds `comparisonEnabled=true&transactionType=request` on load).
- Count line `1,577 documents` (checkout-service, All envs, 24 h); `3,657 documents` for 7 d; `72 documents` seen for a 15-minute window earlier when generator was live.
- Grid is the Discover data grid: row cells `@timestamp` as `Dec 14, 2026 @ 09:52:59.324` (millisecond, `MMM D, YYYY @ HH:mm:ss.SSS`, browser TZ), then `Summary` cell = chips `service.name` (with agent icon), `host.name`, `k8s namespace` (`shop` / `shop-staging`), `service.instance.id`/pod, then message on a second line (monospace). Default sort `@timestamp` descending (`Sort fields 1`).
- Row actions column (hover icons): expand arrow (opens flyout), "View details", "All fields in this document were parsed correctly", "Stacktraces not available" (disabled icons; enabled for error logs with a stacktrace field), `Open popover` per cell chip. Row checkbox selects.
- `Columns` popover: "Pin summary", `@timestamp`, `Summary` (only these two columns; user may add via flyout).
- `Sort fields` popover: "@timestamp is sorting this data grid" with `Old-New`, `New-Old`, `Clear sorting`.
- Document limit/infinite scroll: grid loads first page and appends on scroll (Discover grid behaviour; 500 docs max initial "Page 1 of 500" in flyout navigation).
- Scoping filter (read from the Discover link): documents match `service.name = <svc> AND service.environment = <env>` OR (`container.id` in the service's containers AND document has no `service.name`). Alias shown in Discover as filter pill "Contextual log entries". With `environment=ENVIRONMENT_ALL` the environment term is omitted.

**Rules to implement**
1. Query logs for the service by `service.name` (+ environment), plus unlabelled logs sharing the service's `container.id`s.
2. Show count, newest first; time column ms precision.
3. Summary renders resource chips then message; error rows may show a stacktrace affordance.

### APM-SIG-02 Logs: search, environment, empty and invalid states

| Action | Result |
| --- | --- |
| Type `log.level: error` + Enter | URL `kuery=log.level: error`; grid refreshes (0 results here because the generator writes `severity_text` not `log.level`) |
| No match query (`message: zzzznothing`) | centred compass icon and "No results found" |
| Invalid KQL (`foo:(`, `(((`) | no error message and no red state; the grid shows "No results found" (parse error is swallowed). Search box shows the typed text and a clear x |
| Last 15 minutes (no data) | "No results found" (only after `rangeFrom=now-15m`), count line absent |
| Environment select | options `All`, `production`, `staging`; URL `environment=production`; counts `1,576` for All after a second refresh (grid slightly varies with `now`) |
| Time picker | standard Kibana picker; the page shows `1d`/`15m` badge when collapsed; URL keys `rangeFrom`,`rangeTo` |
| `Log Patterns` popover | contains only the licence callout "Unlock advanced log insights … machine learning patterns" with `Start free trial` and `See how it works`; the same callout also renders inline above the grid. `Not observed: needs Platinum/trial licence` for the patterns view itself |

### APM-SIG-03 Logs: flyout, trace/span correlation and links

- Row expand opens a right flyout "Document", pager `1 of 72`/`1 of 500`, `Actions:` icons (open single doc, open context), tabs `Log overview | Table | JSON`.
- Log overview: "Content breakdown" with `message` (link `Parse content in Streams`), severity badge (`INFO`, `WARN`, `ERROR`) and timestamp; field list `Service name`, `Host name`, `Trace ID` (e.g. `0e2651b9a8d17ef7c69b9571c2a76912`), `Cloud provider`, `Cloud region`, `Dataset` (`apm.app.checkout_service`), `Namespace`, `Shipper` (`opentelemetry/java`); `Stream` link (`logs-apm.app.checkout_service-default`, opens Streams locator).
- "Trace summary" section (when `trace.id` present): mini waterfall for the whole trace (e.g. `6 services | 18 trace events | 0 errors`), service names as links to `/app/apm/services/<svc>/overview?rangeFrom=<ISO>&rangeTo=<ISO>`; links `Expand trace timeline` (full-screen waterfall) and `Open in Discover`. A one-off tooltip popover "New discover feature - Trace insights in Discover" with `OK` appears the first time.
- Links built via locators (`/app/r?l=DISCOVER_SINGLE_DOC_LOCATOR`, `DISCOVER_CONTEXT_APP_LOCATOR`, `STREAMS_APP_LOCATOR`, `DISCOVER_APP_LOCATOR`).
- `Open logs in Discover` (`/app/r?l=DISCOVER_APP_LOCATOR`): opens `/app/discover#/?_g=(time:(from:<now-range-start ISO>,to:<now ISO>))&_a=(dataSource:(dataViewId:'logs*,-logstash*,filebeat-*'),filters:!((... alias 'Contextual log entries' ... custom bool should filter)),query: (kuery from the tab))`. Time is the tab's range converted to absolute ISO. Opens in same tab. Data view name `logs*,-logstash*,filebeat-*`. Shot 60.
- Transaction view correlation: Transactions > transaction detail > trace sample card has tabs `Timeline | Metadata | Logs`; the `Logs` tab shows a Discover grid of the trace's logs (`5 documents`, filtered `trace.id`), same columns/rows as above, across services (email-worker, frontend, checkout-service, payment-service, inventory-service) sorted newest first; buttons `View full trace`, `Open full trace in Discover`, `Investigate` menu. Shot 09. Span-level logs: each log row carries `span.id`; no dedicated span filter in UI (span flyout has no Logs tab in this build: `Not observed`).

**Rules to implement**
1. Correlate logs by `trace.id` (trace Logs tab) and `service.name`/`container.id` (service Logs tab).
2. "Open in Discover" passes the absolute time range, KQL and the contextual filter as app state.

### APM-SIG-04 Metrics tab: general behaviour

- URL `/app/apm/services/<svc>/metrics?environment=&kuery=&rangeFrom=&rangeTo=` (`kuery` = "Search metrics" text).
- Layout adapts to agent language by `telemetry.sdk.language`/agent name: java (JVM), go (Go runtime), nodejs (Node), other => callout "Runtime metrics are not available for this Agent / SDK type." (python inventory-service). 15-minute empty state: "No metrics data found for the selected time range. Try adjusting the time range." and the filter row loses `Node name`.
- `Node name` options-list control (`service.node.name` / instance id): click `Any` to open a list with "Exists" and instances with doc counts, e.g. `checkout-7d9f4-q8r1s 7,332`, `k2m4p 7,185`, `x5v7w 7,177` ("Appears in N documents" tooltip); picking one shows the name plus selection count `1`, filters the whole page (JVM table collapses to that one row), state is in-page only (not in URL). Controls are draggable (drag handle).
- Panels are Lens embeddables with a toolbar on hover (Chart type: line chart etc.), and a red error badge (circled x + count) when a field is missing; click shows the message (e.g. "Field jvm.system.cpu.utilization was not found.").
- Charts use x axis `@timestamp per 30 minutes` over 24 h, axis titles, legend at the right/bottom.

### APM-SIG-05 Metrics: JVM (checkout-service, email-worker)

| Panel | Contents |
| --- | --- |
| "JVM (Top 10)" table | columns `Host name`, `CPU avg` (12.3%), `Heap usage avg [%]` (25.6%), `Heap memory avg` (500.9MB), `Non-heap memory avg` (88.1MB), `Thread count max` (91); first column = instance id (pod); rows are NOT links (no per-instance detail page navigation in 9.6); rows sorted by instance |
| CPU chart | lines `System average`, `System max`, `Process average`, `Process max`; y `Utilization [%]` 0-25%; shows system line missing for data without `jvm.system.cpu.utilization` (error badge `2`) |
| "Limit & Commited & Used over @timestamp" (heap) | empty "No results found" (`jvm.memory.limit` etc. need `jvm.memory.*` with ECS names) |
| "Memory pool" table | `Memory pool`, `Limit [bytes]`, `Committed [bytes]`, `Used [bytes]`, `Used [%]`; row `G1 Old Gen` with `-` in all cells |
| Memory usage line chart | y `Usage [bytes]` 0-6 GB, series flat limit/committed and sawtooth used (GC every 30 min) |
| Thread count / GC | `Average`, `Max` lines; `Chart type: line chart` |

### APM-SIG-06 Metrics: Go (payment-service) and Node (frontend)

| Service | Panels |
| --- | --- |
| Go | 4 panels: memory chart "95th percentile of go.memory.used"/`Memory` (y up to 100,000,000); goroutine chart "95th percentile of go.goroutine.count" (y 0-120); two panels with only "95th percentile of Missing field" (heap alloc/GC not emitted by generator), each with red error badge |
| Node | 4 line charts with one series per instance (`frontend-6c8d9-abcde`, `frontend-6c8d9-fghij`): `Process Memory Usage`, `Process CPU Utilization`, `Event Loop Utilization`, `Event Loop Delay` (series `<instance> - p90` and `- p50`) |

### APM-SIG-07 Metrics: search and states

- Search (`host.name: node-a`) is applied with Enter; URL `kuery=`; the Lens panels re-query; the `Node name` control does not.
- Load: panels fill progressively (each panel shows its own loading skeleton / spinner); JVM table renders first.
- 15 min / unsupported agent / no data states as in APM-SIG-04.

### APM-SIG-08 Infrastructure tab

- URL `/app/apm/services/<svc>/infrastructure?...&detailTab=containers|hosts`.
- Sub-tabs `Containers` (default) and `Hosts`; no `Pods` tab in 9.6 (only these two; Kubernetes pods appear as "Pods" only when `kubernetes.pod.uid` exists). Both show the empty state: "No results match your search criteria", "Expand your time range - Try searching over a longer period of time.", "Adjust your query - Try searching for a different combination of terms.". Reason: the tab keys on ECS `container.id`/`host.hostname`; OTel data carries `host.name` and `k8s.pod.name`, so no match. `Not observed:` populated tables/links (needs ECS-shaped infra metrics).
- 15 min range: "There is no data to display. Try modifying your filter and ensure the infrastructure your service runs on is supported (external, opens in a new tab or window)." with a docs link.
- Frontend (Node) Infrastructure URL renders the empty body after load.

### APM-SIG-09 Header "Alerts" menu and rule creation

- Button `Alerts` (bell) opens a menu: `Create threshold rule >` (submenu `Latency`, `Failed transaction rate`), `Create error count rule`, `Manage rules` (icon). There is no anomaly entry (ML disabled). `Manage rules` goes to `/app/observability/alerting/rules/classic` (Rules list: tabs Rules/Settings/Logs, `Create rule`, toggle `Universal | Classic`, filters `Rule state`, `Type`, `Action type`, `Last response`, `Tags`; summary `Succeeded: 4 | Failed: 0 | Warning: 0`; columns `Name`, `Last run`, `Notify`, `Interval`, `Duration`, `P50`, `Success ratio`, `Last response`, `State`).
- Alerts header link text `Alerts` (data-test-subj `apmAlertAndRulesHeaderLink`) also exists as a link to `/app/observability/alerting/alerts` (top bar button).
- Flyout "Create rule" (right side, resizable): 3-step stepper `Definition`, `Actions`, `Details`; buttons `Cancel`/`Next`, then `Back`/`Next`, then `Back`/`Show request`/`Create rule`.

| Rule | Type id | Defaults in flyout (opened from service checkout-service, env production) |
| --- | --- | --- |
| Latency threshold | `apm.transaction_duration` | Toggle `Use KQL Filter` off; fields SERVICE `checkout-service`, TYPE `request`, ENVIRONMENT `production`, NAME `All`, WHEN `avg` (avg/95th/99th), IS ABOVE `1500` ms, FOR THE LAST `5` minutes (units seconds/minutes/hours/days); chart "No chart data available" (preview empty; data older than the 5 min window); `Group alerts by` combo pills `service.name`, `service.environment`, `transaction.type`, `transaction.name`; `Rule schedule` Every `1` minute (second/minute/hour/day); `Advanced options` accordion: `Alert delay` "Alert after 1 consecutive matches", `Alert flapping detection` On (recommended) with `Customize Configuration` ("changes status at least 4 times in the last 20 rule runs") |
| Failed transaction rate threshold | `apm.transaction_error_rate` | same fields; IS ABOVE `30` %, FOR THE LAST 5 minutes |
| Error count threshold | `apm.error_rate` | fields SERVICE, ENVIRONMENT (no TYPE), IS ABOVE `25` errors, FOR THE LAST 5 minutes; group by `service.name`, `service.environment`, `transaction.name` |
| APM Anomaly | `apm.anomaly` | not in menu; created from `Create rule` list (listed as "APM Anomaly: Alert when either the latency, throughput, or failed transaction rate of a service is anomalous." under "APM AND USER EXPERIENCE"); opens full page `/app/observability/alerting/rules/classic/create/apm.anomaly` with SERVICE `All`, TYPE `All`, ENVIRONMENT `All`, DETECTOR TYPES `latency, throughput, failed transaction rate, low transaction count`, HAS ANOMALY WITH SEVERITY `critical` (popover "Anomaly severity" critical/major/minor/warning); Rule name is edited via the pencil in the page title. Created through the API (`txLatency, txThroughput, txFailureRate`); execution status `error`: "Platinum, Enterprise or trial license needed" (`Not observed: needs Platinum/trial licence` for preview/alerts) |

- Parameter popovers: clicking `IS ABOVE 1500ms` opens a number input with the unit suffix; `FOR THE LAST` opens a number + unit select; SERVICE/TYPE/ENVIRONMENT/NAME open combo-box popovers with suggestions.
- Step 2 `Actions`: "Add an action - Optional - Select a connector and configure the actions to be performed when an alert is triggered" with `Add action`.
- Step 3 `Details`: `Rule name` (default `Latency threshold | checkout-service`, `Failed transaction rate threshold | checkout-service`, `Error count threshold | checkout-service`), `Tags` (default `apm`, `service.name:checkout-service`), `Investigation guide` (markdown editor with `Preview`), `Related dashboards` selector.
- `Show request` panel: "Create alerting rule request - This Kibana request will create this rule." with `POST kbn:/api/alerting/rule` body `{tags:[apm, service.name:..], params:{environment, serviceName, transactionType, aggregationType:'avg', threshold:1500, windowSize:5, windowUnit:'m', groupBy:[...]}, schedule:{interval:'1m'}, consumer:'apm', name, rule_type_id:'apm.transaction_duration', actions:[], alert_delay:{active:1}}`.
- Save with no actions shows modal "Save rule with no actions?" ("You can add an action at anytime.") `Cancel` / `Save rule`; toast `Created rule "spec-latency"`, flyout closes, stays on the page.
- Created rules run every minute; status `ok` with alerts_count all 0 (no active alerts). Even a rule with a 12-hour window and 1 ms threshold did not fire on the historic data: alerts are only evaluated for the recent window; `Not observed:` an alert firing, alert flyout, and recovered state.

**Rules to implement**
1. Rule definitions store `serviceName`, `environment`, `transactionType`, `transactionName`, `aggregationType`, `threshold`, `windowSize`, `windowUnit`, `groupBy`.
2. Defaults: latency 1500 ms/5 min, failed rate 30 %/5 min, error count 25/5 min, interval 1 m, alert delay 1.
3. Preview chart is the metric over the last window; empty when no data.

### APM-SIG-10 Alerts tab

- URL `/app/apm/services/<svc>/alerts?...`; search bar placeholder "Search alerts (e.g. kibana.alert.evaluation.threshold > 75)"; controls `Status` (default selected `active`, badge `1` = selected count), `Rule`, `Group`, `Tags`, each an options-list popover that shows "No options found" / "0 options - Select all" when empty; filter-group kebab (context menu). Environment select below.
- Empty state: "No results match your search criteria - Try searching over a longer period of time or modifying your search" with magnifier illustration. Same text for 7 d.
- Invalid KQL: no error banner; table stays empty. Global Alerts page (`/app/observability/alerts`): header `Alerts | Classic | Manage rules`, tiles `Rule count 4`, `Disabled 0`, `Snoozed 0`, `Errors 0`, `Group alerts by: None`, same controls.
- Not observed: alert table columns, status filter options, row flyout, bulk actions (needs firing alerts: generator off; ES alert index `.alerts-observability.apm.alerts-default` has 0 docs).
- Typical Kibana columns (from knowledge, not observed): `Status`, `Last status update`, `Duration`, `Rule name`, `Group`, `Reason`.

### APM-SIG-LAYOUT Responsive behaviour

| Width | What changes |
| --- | --- |
| 1440 (default) | Full layout; sidebar nav visible; header buttons labelled |
| 1280/1024 | Tabs all visible; Logs filter row stays two rows; flyout (Document) pushes page content and truncates the title to `checkout-s…` |
| 390 | Tab strip scrolls horizontally (Errors..Dashboards off-screen); sidebar collapses to hamburger; no page horizontal scroll (scrollWidth 390); Lens panels stack single column |
| Resize while open | Charts re-fit; grid keeps scroll |

### APM-SIG-PERF Timings

Machine was heavily loaded by parallel probes, numbers are rough (ms, cold-ish, 24 h, All envs, checkout-service): Logs 5526, 4266 (one outlier 22775); Metrics 16872, 31951, 10632; Infrastructure ~5700; Alerts ~5400; Logs 7 d ~22600 (first load). Not captured to median-of-3 for infra/alerts (browser crashed under memory pressure).

### Data / query notes

- Logs: index `logs-*` (APM logs `logs-apm.app.<service>-default`); filter `service.name`/`service.environment` OR (`container.id` in service containers AND no `service.name`); sort `@timestamp desc`; fields `service.name`, `host.name`, `k8s.namespace`, `service.instance.id`, `message`, `trace.id`, `span.id`, `log.level`/`severity_text`.
- Trace logs: `trace.id` filter in `logs-*`.
- Metrics: `metrics-apm.app.<svc>-*`; JVM table = avg `system.cpu.utilization`/process CPU, avg heap used %, avg heap, avg non-heap, max `jvm.thread.count`, per `service.node.name`, top 10; charts by 30-min date histogram; options list = terms agg on `service.node.name` with counts.
- Infrastructure: composite on `container.id`, `host.hostname`, `kubernetes.pod.name`, `kubernetes.pod.uid` from the service's transactions/metrics.
- Alerts: `.alerts-observability.apm.alerts-*` filtered by `service.name`, status, rule, tags; rules via `/api/alerting`.
