## Feature specs — Trace waterfall and Errors

Kibana 9.6.0 APM shows one trace as a **waterfall**: an indented, collapsible list of transaction and span rows, each with a service-coloured duration bar on a shared time axis. It sits under "Trace sample" on the transaction detail page and can be opened as a "Full trace" flyout. Clicking a row opens a right-hand flyout with a Metadata table. The **Errors** tab lists error groups per service (grouped by `error.grouping_key`) and drills into a group page with an occurrences chart, a pageable error sample and its exception / stack trace / metadata. The waterfall links to errors ("View error") and errors link back to the transaction. Probed on `frontend`, `checkout-service`, `payment-service`, `inventory-service`, `auth-service`; browser UTC; data ends about 09:05 UTC so "now-24h" is the working range ("now" was 14:47 UTC, so the right ~5 h of every chart is empty).

**Page layout: transaction detail, "Trace sample" panel** (`/app/apm/services/<svc>/transactions/view`)

| Region | Contents |
| --- | --- |
| Service header | back arrow, service name, badges (OpenTelemetry, agent, `+2`), `Alerts`, `SLOs`, `Add data`, ⋮; tabs Overview · Transactions · Dependencies · Errors · Metrics · Infrastructure · Logs · Alerts · Dashboards |
| Filter row | KQL bar, time picker (`Last 24 hours`, Previous / Zoom out / Next, Refresh), `Transaction type`, `Environment`, `Comparison` (`Day before` / `Week before`) |
| Charts | Latency (Metric: Average / 95th / 99th), Throughput, Failed transaction rate, `Service map` (licence callout) |
| Tabs | `Trace samples` · `Latency correlations` · `Failed transaction correlations`; `Latency distribution` chart ("Click and drag to select a range") |
| Trace sample header | `Trace sample`, pager `Page 1 of 500` (first / prev / `1` of `500` / next / last), `View full trace`, `Open full trace in Discover`, `Investigate` |
| Sample summary line | `7 hours ago` · `254 ms  (100% of trace)` · `POST http://node-stg/checkout` + status badge `200 OK` · `2 Errors` badge (if any) · user agent `Chrome (131.0)` |
| Sample tabs | `Timeline` · `Metadata` · `Logs` |
| Waterfall toolbar | `Show critical path` switch, `Services` legend (service colour dots), fold-all icon button |
| Waterfall | time axis (0 ms … total), rows (`traceItemRowWrapper`), 53 px high, ~16 px bars; container is not height-capped (957 px for 16 rows) |
| Flyout (right overlay) | span or transaction details, 50% of window width |

**Page layout: Errors tab** (`/app/apm/services/<svc>/errors`)

| Region | Contents |
| --- | --- |
| Filter row | KQL bar, time picker, `Environment`, `Comparison` |
| Section `APM errors` (accordion) | two panels: `Failed transaction rate` (line, ⓘ help, discover icon) and `Error occurrences` (bars, discover icon, legend value) ; table with search box `Search errors by message, type or culprit` |
| Section `Errors from logs` (accordion) | `Open in Discover` link, search box `Search errors by message or type`, table Exception message · Type · Occurred at |

**Page layout: error group** (`/app/apm/services/<svc>/errors/<groupId>`)

| Region | Contents |
| --- | --- |
| Title | `Error group 31b8a` (first 5 chars of the group id) + badge `68 occ` |
| Search bar | placeholder `Search errors (E.g. http.response.status_code >= 400)` |
| `Error occurrences` panel | bar chart, legend with total, discover icon |
| `Error sample` panel | title, pager (first / prev / `1 of 68` / next / last), discover icon; summary line; key-value block; Exception message / Culprit code blocks; tabs `Exception stack trace` · `Metadata` |

### APM-WATERFALL-01 Trace sample panel and pager

- Opens from a Transactions-tab sample, or by URL keys `traceId`, `transactionId`, `transactionName`, `transactionType` (+ `rangeFrom`, `rangeTo`, `environment`, `comparisonEnabled`, `offset=1d`, `kuery`).
- Pager: `Page 1 of 500` (500 = cap of the samples list). URL key `sampleIndex` (0-based). next → `sampleIndex=1`; last → `sampleIndex=499`; previous from last → `498`; first disabled and previous disabled on page 1.
- Tabs `Timeline` (waterfall) · `Metadata` (key-value of the transaction doc) · `Logs`. URL key `detailTab=logs|metadata`; switching Logs adds `logsColumns`, `logsSort=[["@timestamp","desc"]]`, `logsGrid`, `logsRowHeight`, `logsRowsPerPage`, `logsDensity` (empty). Logs tab renders an embedded Discover grid of logs with the trace id.
- Header badges: duration with share, e.g. `254 ms  (100% of trace)` for root or `x% of trace` otherwise; `2 Errors` badge appears only when the transaction has errors; HTTP status badge colour by class (green 2xx, yellow 4xx e.g. `402 Payment Required`, red 5xx e.g. `500 Internal Server Error`, `504 Gateway Time-out`).
- `View full trace`: enabled only after the sample loads (disabled while loading). For a non-root transaction (checkout-service sample) it opens a **Full trace flyout** (title `Full trace`, same toolbar and waterfall of the whole trace incl. root service, with an `Actions` menu: `Open in Discover`, `Open in APM`); for a root sample the same trace is already shown. API: `/internal/apm/unified_traces/<traceId>?start&end`.
- `Open full trace in Discover` → `/app/r?l=DISCOVER_APP_LOCATOR` (ES|QL on trace id).

Rules to implement:
1. The sample list is a server-side list of ≤ 500 samples for the chosen transaction group; the pager only changes `sampleIndex`.
2. Do not fetch the waterfall until the sample is selected; show the button disabled meanwhile.

### APM-WATERFALL-02 Waterfall rows

| Element | Behaviour |
| --- | --- |
| Row indent | 8 px per depth level (content x 341, 349, 357, 365, 373, 381) |
| Toggle (chevron) | left of row; collapses that subtree (rows 16 → 3 when collapsing row 3); not stored in the URL |
| Child count | number badge before the name (`1`, `4`, `2`) = number of direct+descendant children shown on the toggle |
| Name | transaction: type badge (`HTTP 2xx`) + name (`POST /checkout`); span: name (`POST`, `GET`, `SET`, `UPDATE shop.inventory`, `INSERT shop.orders`, `render order-confirmation`); async: name only |
| Service | service name after the name; dot colour = service colour in `Services` legend |
| Duration | right of bar: `254 ms`, `695 μs`, `6.5 ms`, `10 s`, `10,000 ms` (span of 10 s shows in ms in the flyout but `10 s` in rows for transactions) |
| Bar | left = offset from trace start, width = duration; colour = service colour (e.g. frontend #16C5C0); min visible width ≈ 2 px |
| `failure` badge | on rows with `event.outcome = failure` (red, after duration) |
| `Success` badge | on async/consumer rows (`orders process`, event.outcome success) |
| `View error` | button on a transaction/span row that has errors; also red square marks on the timeline (3 marks at the same spot of the failed row) |
| Row click / Enter | opens the flyout (row is `role=button`, `tabindex=0`, `aria-label="View details for POST /checkout"`); URL gets `waterfallItemId=<id>&flyoutDetailTab=metadata` |
| Esc | closes flyout, URL keys cleared to empty (`flyoutDetailTab=&waterfallItemId=`); focus returns to body |

- Tooltips: only the async row name shows its full name on hover (`orders process`); the bars, the service badge and the HTTP badge show no tooltip. Error squares show no tooltip; clicking them does not open the flyout.
- Fold-all button (`traceWaterfallAccordionButton`): aria-label `Click to fold the waterfall` / `Click to unfold the waterfall`, tooltip the same text; fold leaves 1 row (root), unfold restores all 16.
- Axis: ticks at 0 / 25% / 50% / 75% / 100% (`0 ms 100 ms 200 ms 300 ms 393 ms`: last label is the trace total incl. async children, so can exceed the root transaction duration: 393 ms vs root 254 ms).
- Order: depth-first, children sorted by start time; async children (Kafka consumer in another service) hang under their producing span.
- Keyboard: rows are Tab stops; Enter opens flyout; Esc closes.

Rules to implement:
1. Row order = DFS of the parent/child tree, siblings by start time; `%` in header = duration / trace duration.
2. Axis total = max(end of any item) - trace start.
3. Collapse state is client-only.

### APM-WATERFALL-03 Critical path

- Switch `Show critical path` (`criticalPathToggle`, role=switch). URL key `showCriticalPath=true|false` (written as `false` after use).
- When on, the part of each bar that lies on the critical path is drawn as a dark (#BC1E70, 8 px high) segment inside the 16 px translucent service-colour bar (`rgba(…, .5)`); parts not on the path stay light. E.g. root `POST /checkout` has dark segments only at the start (2 px) and end (9 px) of the 254 ms bar; `POST /api/charge` has 5 px at both ends and its child `POST` the full width.
- Critical path computation: starting at root, follow the child that ends last, covering gaps with the parent's own self time (standard APM critical path).

Rules to implement:
1. Critical path of a node = its self-time intervals + the critical path of the last-ending child covering the time before that child's end, recursively.
2. Toggle only changes bar styling, no refetch.

### APM-WATERFALL-04 Span and transaction flyouts

- Right overlay, width = 50% of window (1920 → 960, 1440 → 720, 1280 → 640, 1024 → 512; 390 → 351 with 39 px left gap); no resize handle.
- **Span flyout** header: `Span details`, `Open in Discover` (ES|QL link `spanFlyoutViewSpanInDiscoverLink`), `Loaded` indicator; then `Name`, `Dependency` (link to Dependencies overview, e.g. `postgresql`, `api.stripe.com:443`), `Service` (link to service overview), `Transaction` (link `apmTransactionDetailLinkLink`); line `7 hours ago | 6.5 ms  (1.7% of transaction) | <db type label>`; then for DB spans `Database statement` code block (`sql code block`, copy button); for HTTP spans `POST https://api.stripe.com/v1/charges` + `200 OK` + chips `external`, `http`; failed span shows chip `failure` instead of the status.
- **Transaction flyout** header: `Transaction details`, `Investigate` menu, `Service`, `Transaction` links; line with duration (`10 s  (100% of trace)`), HTTP request line `POST http://node-eu-1/api/charge` + status badge (`504 Gateway Time-out`), `1 Error` badge, user agent (`Safari`).
- Tabs: only `Metadata` was present for every item probed (spans and transactions, including those with errors). `Stack trace` tab (needs span `code.stacktrace`) and span `Links` tabs: Not observed: the synthetic data contains no span stack traces or span links.
- Metadata table: collapsible groups (labels, @timestamp, agent, client, cloud, container, data_stream, destination, event, host, http, kubernetes, observer, …) each with `field`, value rows; `How to add labels and other data` link (external, `apmMetadataTableHowToAddLabelsAndOtherDataLink`); `.text` sub-fields shown.
- Esc or × closes. Flyout state in URL (`waterfallItemId`, `flyoutDetailTab`).

### APM-WATERFALL-05 Error markers and "View error"

- A trace with errors (`8c4217aa…`, frontend → checkout → payment, 10 s timeouts) shows the sample header `2 Errors`; rows 0–2, 7–9 carry `failure`; rows with errors carry `View error` (checkout-service transaction and payment-service transaction).
- Red square markers (#C61E25) on the timeline at the error timestamp; the three squares at x ≈ 1259 are the same moment for the three nested items.
- `View error` → `/app/apm/services/<svc>/errors?kuery=trace.id : "<id>" and (span.id : "<id>" or transaction.id : "<id>")&transactionId=…&transactionName=…&transactionType=request&rangeFrom=now-24h…` (opens the Errors list filtered to that trace/item, not the group page).
- Circle markers (cyan/blue) on the axis at span start for async/outgoing boundaries (hover shows nothing).

### APM-WATERFALL-06 Investigate menu

`Investigate` popover (`apmActionMenuButtonInvestigateButton`) items, each a locator link:

| Section | Item | Target |
| --- | --- | --- |
| Container details (`View logs and metrics for this container to get further details.`) | `Container logs` | Discover ES|QL/KQL `container.id : <id>` over ±1 h window |
| | `Container metrics` | Infrastructure asset details (container) |
| Host details (`View host logs and metrics to get further details.`) | `Host logs`, `Host metrics` | Discover `host.name: <name>` / host asset details |
| Trace details (`View trace logs to get further details.`) | `Trace logs` | Discover filtered by trace.id |
| Service map (`View service map filtered by this trace.`) | `Show in service map` | `/app/apm/service-map?kuery=trace.id : "<id>"` (licence-gated: Not observed: needs Platinum/trial licence) |

Rules to implement: sections shown only when the source doc has the field (container.id, host.name).

### APM-WATERFALL-07 Licence-gated items on the page

- `Service map` panel on transaction detail shows a callout `Start free 30-day trial` / `In order to access Service maps, you must be subscribed to an Elastic Platinum license. With it, you'll have the ability to visualize your entire application stack along with your APM data.` / button `Start trial`.
- `Latency correlations` and `Failed transaction correlations` tabs are present; panel content Not observed: needs Platinum/trial licence. `Latency distribution` chart under them shows `No data to display` (no brush range selected).
- Deployment annotations on charts: Not observed: needs Platinum/trial licence.

### APM-ERRORS-01 Errors list (error groups per service)

- Columns: `Group ID` (ⓘ help; first 5 chars of grouping key, link to group page), `Type` (link; applies a KQL filter), `Error message and culprit` (message link, 2nd line culprit, `N/A` when none), `Unhandled` (badge, blank when handled/unknown), `Last seen` (relative, e.g. `5 hours ago`), `Occurrences` (`68 occ.` + sparkline). Default sort `Occurrences` descending; `Last seen` and `Occurrences` sortable.
- URL keys: `page`, `pageSize` (10 / 25 / 50 via `Rows per page: 10`), `sortField` (`occurrences` | `lastSeen`), `sortDirection` (`asc` | `desc`).
- `Type` click → same page with `kuery=error.exception.type:"CardDeclinedError" OR error.type:"CardDeclinedError"`. Group ID / message click → `/errors/<fullGroupId>?errorId=<latest sample id>`.
- Table search box `Search errors by message, type or culprit` filters client-side (`declined` → 1 row; `zzzz` → `No errors found`).
- Data (payment-service, 24 h): `31b8a` CardDeclinedError "card declined: insufficient funds" 68 occ.; `2cf22` context.DeadlineExceeded "context deadline exceeded (Client.Timeout exceeded while awaiting headers)" 52 occ. 7 d: 155 occ. for CardDeclinedError. Environment `staging`: 8 + 8 occ. KQL `error.exception.type : "CardDeclinedError"` → 1 row.
- Empty: `No errors found` in the table, chart title `Error occurrences (empty)`; services without errors (`auth-service`) show the same; `Last 15 minutes` the same (no data). Error-from-logs table: `No errors from logs found` and `Unprocessed OpenTelemetry exception logs (empty)`.
- Invalid KQL (`error.exception.type :`): the incomplete query is not applied, URL `kuery` unchanged and the list unchanged; no error panel was shown.
- Loading: at 600 ms three skeletons (EUI skeleton text), full content by ~1.5 s; charts and table fill together.
- Discover links: chart icon (traces ES|QL `FROM traces-apm*, apm-*, traces-*.otel-* | WHERE service.name == … | WHERE transaction.type == "request"`), `Errors from logs` → `Open in Discover` (`FROM logs*, -logstash*, filebeat-* | WHERE service.name == … | WHERE KQL("(event_name : \"exception\" or exception.type : * or exception.message : *) and not processor.event : *")`).
- Charts: `Failed transaction rate` (avg, % axis 0–100%, tooltip ⓘ), `Error occurrences` bars with legend total (`0` when not hovering the data); comparison adds a `Day before` / `Week before` series.
- API: `errors/groups/main_statistics`, `errors/groups/detailed_statistics`, `errors/distribution`, `transactions/charts/error_rate`, `errors/unprocessed_otel`.

Rules to implement:
1. Group = `error.grouping_key`; display id = first 5 chars; Type = `error.exception.type` (or `error.type`).
2. Unhandled = `error.exception.handled == false`.
3. Occurrences sparkline = per-group distribution over the range.

### APM-ERRORS-02 Error group detail

- Title `Error group 31b8a` + badge `68 occ`; search bar (KQL); chart `Error occurrences` with bars bucketed by range (24 h → about 2 h 20 min buckets, labels `16:40:00`…).
- Error sample panel: pager (first / prev / `1 of 68` / next / last, aria-labels `Next page`, `Last page`); header line: `5 hours ago | POST http://node-b/api/charge | 402 Payment Required | Mobile Safari UI/WKWebView | ⇄ POST /api/charge (link to transaction) | production | 1.0.3`; key-values `Group ID` (full 16 hex), `Occurrences`, `Type`, `SDK`; code blocks `Exception message`, `Culprit` (`N/A` when none), each with a copy button (4 copy buttons on the page).
- Tabs `Exception stack trace` · `Metadata`; `detailTab=metadata` in URL. Stack trace shows per-language code block (go / text for Node / java / python) beginning with the message line, frames as written by the exception.
- Samples: URL key `errorId` (default = most recent sample); paging changes `errorId`. Clicking the occurrences chart bar or brushing did not change the URL in the probe (the 24 h chart's data buckets are not interactive; `Not observed: brush to zoom` on this chart).
- `⇄ POST /api/charge` link `apmTransactionDetailLinkLink` → transaction detail with `traceId`, `transactionId` for that error (waterfall of the failing trace).
- Discover icons: `errorGroupDetailsOpenErrorInDiscoverButton` (tooltip `Open error group in Discover`; ES|QL `FROM logs-apm*, apm-*, logs-*.otel-* | WHERE error.grouping_key == "<id>" | WHERE service.name == "<svc>" | SORT @timestamp DESC`) and `errorSampleOpenInDiscoverButton` (adds `WHERE error.id == "<id>"`).
- Other groups: frontend TypeError (13 occ., staging 1.5.0, node stack), checkout-service SQLTransientConnectionException (16 occ., 2.2.0), inventory-service psycopg2.OperationalError (72 occ.).
- Missing group id (`/errors/deadbeefdeadbeef`): page shows only an empty chart frame (`Chart type: bar chart`), no message, no error panel.

Rules to implement:
1. Error sample list = errors of that group in range ordered newest first; `errorId` selects one.
2. Transaction link uses the sample's `transaction.id` and `trace.id`.

### APM-WATERFALL-LAYOUT Responsive behaviour

| Width | What changes |
| --- | --- |
| 1920 | waterfall container 1607 px wide (left nav 281 px), row 53 px, flyout 960 px |
| 1440 | container 1127, flyout 720 |
| 1280 | container 967, flyout 640 |
| 1024 | container 711, flyout 512; no horizontal page scroll |
| 390 | nav collapsed (container starts at x 72, width 286), some rows 69 px high (wrapping), flyout 351 px covering nearly all; no horizontal scroll |

### APM-WATERFALL-PERF Timings

| View (warm, 3 runs, ms to main content) | Time |
| --- | --- |
| Errors list | 3744, 2204, 1819 |
| Error group detail | 1917, 1828, 1667 |
| Transaction + waterfall | 1752, 2404, 2455 |
| Cold first load of a trace page | ~10.7 s (incl. 6 s fixed wait) |

### Data / query notes

- Waterfall reads the trace by `trace.id` across `traces-apm*` (transactions and spans) with fields `transaction.id`, `span.id`, `parent.id`, `timestamp.us`, `transaction.duration.us`, `span.duration.us`, `service.name`, `event.outcome`, `span.destination.service.resource`, `span.db.statement`, `http.response.status_code`, `span.links`, `span.composite`; error ids from `error.*` docs matching trace.id.
- Critical path is computed client-side from that tree.
- Sample list: per transaction group, `trace.id`, `transaction.id`, ≤ 500.
- Error list: terms agg on `error.grouping_key` with `error.exception.message`, `error.culprit`, `error.exception.type`, `error.exception.handled`, max `@timestamp`, doc count; detailed stats = per-group date histogram.
- Error group: `error.grouping_key`, per-sample `error.id`, `error.exception.stacktrace` / `error.stack_trace`, `transaction.id`, `trace.id`, `http.*`, `user_agent.*`, `service.version`.
- Failed transaction rate = `event.outcome:failure` / (`success`+`failure`) over transactions.
