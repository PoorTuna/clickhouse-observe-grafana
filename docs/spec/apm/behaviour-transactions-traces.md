## Feature specs — Transactions, Transaction detail, Correlations, Traces

Kibana 9.6.0 APM: the service **Transactions** tab (type/env/comparison filters, three time-series charts, a sortable transactions table), the **Transaction detail** page (same charts for one transaction group, a Latency distribution histogram with drag-to-select, a trace-sample pager with Timeline / Metadata / Logs, Investigate menu, Full-trace flyout), the **Correlations** tabs, and the top-level **Traces** page (root transactions, no trace explorer). Probe date 2026-12-14, cluster license is **basic**: the Service map panel, Latency correlations and Failed transaction correlations are *license-gated* ("Start free 30-day trial"). They could not be observed (starting a trial would reconfigure the cluster, forbidden by the brief). Everything else was probed live. Screenshots: `shots/`.

**Page layout — Transactions tab** (`/app/apm/services/{svc}/transactions`)

| Region | Contents |
| --- | --- |
| Service header (shared) | `←` back, service name, badges (runtime, OTel, `+2`), right: `Alerts`, `SLOs`, `Add data`, `⋮`; tabs `Overview · Transactions · Dependencies · Errors · Metrics · Infrastructure · Logs · Alerts · Dashboards` |
| `No SLOs` pill | Under tabs, left |
| Filter row 1 | KQL box `Search transactions (E.g. transaction.duration.us > 300000)`, date picker (`Last 24 hours`, `<` `🔍-` `>`), `Refresh` |
| Filter row 2 | `Transaction type` select, `Environment` combo, `Comparison` checkbox + `Day before / Week before` select |
| Charts row 1 | `Latency` (with `Metric` select) and `Throughput`, two columns |
| Charts row 2 | `Failed transaction rate`, same width as one column of row 1 on the detail page; full width on the Transactions tab |
| Table | Title `Transactions`, name search box `Search transactions by name`, table, footer `Rows per page: 10` + pager |

**Page layout — Transaction detail** (`/app/apm/services/{svc}/transactions/view`)

| Region | Contents |
| --- | --- |
| Header + filter rows | Same as the Transactions tab; breadcrumb ends `Transactions › {transactionName}` |
| Title | `{transactionName}` as H2 |
| Charts | `Latency` + `Throughput` (row 1); `Failed transaction rate` + `Service map` panel (row 2) |
| Sample tabs | `Trace samples · Latency correlations · Failed transaction correlations` |
| Trace samples | `Latency distribution` card, then `Trace sample` card (pager, links, `Investigate`, summary line, tabs `Timeline · Metadata · Logs`) |

**Page layout — Traces** (`/app/apm/traces`)

| Region | Contents |
| --- | --- |
| Header | `Traces` title; right: `Alerts`, `SLOs`, `Explore traces` (button), `⋮` (`Add data`, `Storage explorer`, `Settings`) |
| Filter | KQL box (same placeholder), date picker, `Refresh`; second row `Environment` combo (no type filter, no comparison) |
| Table | Name, Originating service, Latency (avg.), Traces per minute, Impact, Actions; `Rows per page: 25` |

### APM-TXN-01 Filters and URL state (Transactions tab)

| Control | Behaviour | URL key |
| --- | --- | --- |
| Time | `rangeFrom` / `rangeTo` (`now-15m`, `now-2h`, `now-24h`, `now-7d` all work) | `rangeFrom`, `rangeTo` |
| Transaction type | Native `<select>` (`data-test-subj=headerFilterTransactionType`), options = types present for the service in range. `frontend`/`checkout-service`: `request`; `inventory-service`: `request`, `unknown`; `email-worker`: `messaging`. Default = `request` if present, else first (email-worker opens on `messaging`). Switching reloads charts and table. | `transactionType` |
| Environment | Combo (`environmentFilter`) listing `All`, `production`, `staging`; staging shows a different table (e.g. checkout `POST /api/checkout` 302 ms vs 1,183 ms all) | `environment=ENVIRONMENT_ALL \| production \| staging` |
| KQL | Applied on Enter. Examples that worked: `transaction.name : "POST /api/cart"` → 1 row; `transaction.duration.us > 1000000` → only `POST /api/checkout`; non-matching → table `No transactions found`. Invalid KQL (`transaction.name : (`): no toast, no inline error visible in the screenshot, table empty (Not observed: popover error text, search bar shows no red state). | `kuery` |
| Comparison | Checkbox toggles and `Day before / Week before` select. Default on (`comparisonEnabled=true&offset=1d` is appended to the URL when absent). Option list depends on range: 24 h range lists `Day before`, `Week before`; 7 d range lists only `Week before`. Toggling off writes `comparisonEnabled=false`. | `comparisonEnabled`, `offset` (`1d`, `1w`) |
| Latency metric | `Metric` select in the Latency card: `Average`, `95th percentile`, `99th percentile` | `latencyAggregationType` = `avg`(default, omitted) / `p95` / `p99` |

Rules to implement:

1. Missing `transactionType`, `comparisonEnabled`, `offset` are filled in by a URL redirect, so deep links without them still work.
2. The type list and default are computed from the service's transaction types in the selected range and environment, `request` preferred.
3. Every filter writes to the URL and every chart/table reads from it; chart + table loads are parallel.

### APM-TXN-02 Latency chart

- Card title `Latency` plus inline `Metric` select (Average / 95th percentile / 99th percentile). Top-right icon `Open traces in Discover` (`apmLatencyChartOpenInDiscover`) opens Discover (ES|QL) with `FROM traces-apm*, apm-*, traces-*.otel-* | WHERE service.name == "checkout-service" | WHERE transaction.type == "request" | SORT @timestamp DESC`, same time range.
- Line + area ("Mixed chart: line and area chart" in the a11y label), one series named after the metric (`Average`, ...) in blue; with comparison on, a second dashed lighter series (`Day before`). Legend items are buttons (`Average; Click: to show, Ctrl + Click: to hide`).
- Y axis ms with auto unit (`0 ms`, `200 ms`, `3,000 ms`); x axis time ticks, the date (`December 13, 2026`) shown under the first tick.
- Deployment annotations: small circle markers at top of the plot plus a vertical line (teal) at version change times (observed on 24 h chart). Not observed: hover text (the circles sit above the plot; hover produced no tooltip in headless).
- Hover: crosshair + tooltip `HH:mm:ss / Average / 320 ms`; the crosshair and tooltips are **synchronised across Latency, Throughput and Failed transaction rate** (all three tooltips show at the same x).
- Bucket size follows range (24 h ≈ 1 h-ish steps on rollup metrics; 2 h ≈ 1 min).
- 24 h ranges read pre-aggregated metrics; in this fixture the sparse 72 h history leaves a visible gap between ~12:00 and the dense tail (the chart draws a dashed straight line over the gap for the comparison series).

### APM-TXN-03 Throughput chart

- Title `Throughput` with a `?` help icon (tooltip not captured: only the EUI "Press Enter to start editing" text was read). Single series `Throughput` (teal), unit `tpm` (`6.1 tpm`, `0 tpm`, `< 0.1 tpm` for tiny values). Day-before comparison dashed, lighter.
- **Not split by status class on the Transactions tab or the detail page** (that split `HTTP 2xx/4xx/5xx` appears only in the waterfall labels). Not observed in this area: any throughput-by-status chart.
- Open-in-Discover icon `apmServiceOverviewThroughputChartOpenInDiscover`.

### APM-TXN-04 Failed transaction rate chart

- Title `Failed transaction rate` + `?`, series `Failed transaction rate (avg.)` red, y axis 0–100 % (`0%`, `50%`, `100%`), tooltip value `3.3%`. Comparison dashed.
- Spikes are 100 % for single-failure buckets in sparse history.
- Open-in-Discover icon `apmFailedTransactionRateChartOpenInDiscover`.
- **Time spent by span type**: not present on the Transactions tab nor on the detail page in 9.6.0. Not observed.

### APM-TXN-05 Transactions table

Title `Transactions`, search box `Search transactions by name` (client-side-ish name filter; `cart` → `POST /api/cart` only; `zzzz` → empty table with `No transactions found`). Table a11y caption `Transactions, Showing 4 of 4 data rows.`

| Column | Content | Sort key (`sortField`) |
| --- | --- | --- |
| `Name` | transaction name as link to the detail page | `name` |
| `Latency (avg.)` | value in ms (`1,174 ms`, `6.4 ms`, `35 ms`) + sparkline (blue, comparison dashed). The label follows the Latency metric select | `latency` |
| `Throughput` | `1.0 tpm`, `< 0.1 tpm` + teal sparkline | `throughput` |
| `Failed transaction rate` | `13%`, `3.4%`, `0%` + red sparkline | `errorRate` |
| `Impact` | horizontal bar (blue fill, grey track), raw number is in the DOM (e.g. 94.66) | `impact` |
| `Actions` | kebab per row | – |

- Default sort: Impact descending (the first click on `Impact` goes ascending; sort buttons alternate `asc` ↔ `desc`; verified for every column). Initial order checkout (24 h): `POST /api/checkout`, `GET /api/orders/{id}`, `POST /api/cart`.
- URL: `page`, `pageSize` (default 10), `sortField`, `sortDirection`. Pager: `Rows per page: 10`, `Previous page / Page 1 of 1 / Next page`.
- Row kebab (`Actions`) menu, exact text: `Open traces in Discover` / group `Alerts`: `Create threshold rule ›` (submenu), `Create error count rule`, `Manage rules` / group `SLOs`: `Create APM latency SLO`, `Create APM availability SLO`, `Manage SLOs`. (Not opened: rule/SLO flyouts, out of area.)
- Row link keeps `latencyAggregationType`, `anomalyThreshold=major`, `serviceGroup`, comparison, `transactionName`, `transactionType` in the detail URL. Row click → detail in ~220 ms (SPA navigation).
- Non-HTTP: `inventory-service` type `unknown` lists `sync-catalog` (246 ms, `< 0.1 tpm`, 0 %). `email-worker` type `messaging` lists `orders process`.
- Empty/loading: while loading the table shows skeleton rows; empty state text `No transactions found`.

Rules to implement:

1. Impact = the transaction group's share of total time spent, normalised 0–100 across the visible groups (max group = 100; the top row is always ≈ 100 when impact ordering is natural).
2. Sparklines are the same metric series per transaction name at chart resolution.
3. Name search filters the already-fetched groups (no query param written).

### APM-TXN-06 Detail header and charts

- Charts are the same four components as the tab, scoped by `transactionName` (Latency+Throughput on row 1; Failed rate on row 2 with Service map).
- **Service map panel**: under a basic license shows `Start free 30-day trial`, text `In order to access Service maps, you must be subscribed to an Elastic Platinum license. With it, you'll have the ability to visualize your entire application stack along with your APM data.` and `Start trial`. Licensed behaviour: Not observed (license).
- Breadcrumb `Observability › APM › Service inventory › checkout-service › Transactions › POST /api/checkout`.

### APM-TXN-07 Latency distribution

- Title `Latency distribution` + `?` help, subtitle `N total transactions` (93 for checkout POST /api/checkout, 2 h; 125 a few minutes later: live data), right-hand hint `Click and drag to select a range` (replaced by badge `Selection: 269 - 1,210 ms` with an ✕ once a range exists).
- Area histogram: x = latency, **log scale** (ticks `200 ms, 300 ms, 400 ms, 500 ms, 700 ms, 900 ms, 2 s, 3 s, 4 s, ... 10 s`), y = `Transactions` count on a **log scale** (ticks `1`, `10`, `100`). Axis title `Latency`.
- Two series with legend buttons: `All transactions` (teal) and `Failed transactions` (red, lighter) — legend click toggles (`Failed transactions; Click: to show, Ctrl + Click: to hide`).
- Hover tooltip: header = bucket lower bound (`215 ms`, `334 ms`, `545 ms`, `932 ms`, `2 s`, `8 s`, `12 s`) then `All transactions N` and `Failed transactions N` rows (zero-count buckets still show 0).
- Vertical markers: teal line labelled `Current sample` (latency of the displayed sample; moves when paging samples); dark line labelled `95p`; hovering the `95p` label shows `876416` / `95th percentile` (raw µs number, unformatted). Only a 95th-percentile marker exists (no 50p/99p).
- **Drag-select** a range → grey rectangle overlay on the plot, URL gets `sampleRangeFrom` / `sampleRangeTo` in **microseconds** (`sampleRangeFrom=268521&sampleRangeTo=1210392`); `Selection: 269 - 1,210 ms` badge appears top-right (click the badge to clear → URL keeps empty `sampleRangeFrom=&sampleRangeTo=`). The chart itself keeps showing the full distribution (the selection is only an overlay); the `N total transactions` count is unchanged by selection (observed: it only moved with live data).
- Selection filters **the trace-sample query only**: the sample, `traceId`/`transactionId` in the URL, and the pager reset to a transaction within the range (selecting 1.57–5.7 s gave a failed 503 sample, 3,012 ms). It does not filter the three time-series charts or the table above.
- A plain click on a bar does nothing (no selection, URL unchanged). Esc during a drag cancels it (URL unchanged). Selection survives a sample change, cleared by the badge.
- Not observed: x-axis switching to linear, keyboard selection, a "no data" variant (empty-range state not captured).

Rules to implement:

1. Histogram buckets are log-spaced between min and max latency of the filtered transactions (≈ 30–40 buckets), counts include `All` and `Failed` (`event.outcome: failure`) series.
2. `sampleRangeFrom/To` are µs bounds applied as `transaction.duration.us >= from AND <= to` in the sample query.
3. `Current sample` marker x = duration of the sample shown in the pager.
4. `95p` = 95th percentile of all transactions in the filtered set.

### APM-TXN-08 Trace sample pager and header

- Heading `Trace sample`, pager buttons with aria-labels `First page`, `Previous page`, `Next page`, `Last page`, and `1 of 500` counter (current index, total). Clicking `Next page` changes `traceId` and `transactionId` in the URL and reloads the waterfall (verified). The counter total is **not** the number of transactions in the distribution: `sync-catalog` showed `1 of 96` while `4 total transactions`; `POST /api/checkout` always `1 of 500` (cap), but a failed-only 1.57–5.7 s selection showed `1 of 7`. Treat as "number of sample documents returned, capped at 500" and do not copy its semantics blindly.
- First sample is the one near the median/ ordered by the sample query, not necessarily the latest. Subsequent pages are ordered by the query (not by time).
- Right-side actions: `View full trace` (button, opens Full-trace flyout, see APM-TXN-10), `Open full trace in Discover` (link `/app/r?l=DISCOVER_APP_LOCATOR…` with an ES|QL query for the trace), `Investigate ▾` menu (APM-TXN-09).
- Summary line under it: relative time (`10 minutes ago`, `a few seconds ago`), `|`, duration (`290 ms (100% of trace)`; non-root shows lower %), `|`, `POST http://node-a/api/checkout` as a chip, `200 OK` green badge (red `503 Service Unavailable` plus red `1 Error` chip for failures), `|`, user agent text (`Safari`, `okhttp (4.12.0)`). For non-HTTP samples only a `Success` badge is shown (sync-catalog, orders process).

### APM-TXN-09 Investigate menu

Button `Investigate` (primary, light). Panel text: `Container details` `View logs and metrics for this container to get further details.` → `Container logs`, `Container metrics`; `Host details` `View host logs and metrics to get further details.` → `Host logs`, `Host metrics`; `Trace details` `View trace logs to get further details.` → `Trace logs`; `Service map` `View service map filtered by this trace.` → `Show in service map`. (Link targets not followed.)

### APM-TXN-10 Sample tabs: Timeline, Metadata, Logs, Full trace

| Tab | Behaviour |
| --- | --- |
| `Timeline` (default) | `Show critical path` switch (URL `showCriticalPath=true`), `Services` legend of coloured service chips, time ruler (`0 ms … 680 ms`, end value right-aligned), waterfall rows: expand/collapse chevron with child count, span-type label (`HTTP 2xx`, DB icon), name, service chip with language icon, duration chip. Failure rows get a red left border + `failure` badge; failing spans have a red `View error` button; a red square on the ruler marks the error time. Clicking a row opens a modal flyout `Transaction details` (`Investigate`, `Loaded`, Service, Transaction, summary, Metadata) and sets `flyoutDetailTab=metadata&waterfallItemId={id}` in the URL |
| `Metadata` | URL `detailTab=metadata`. Sections of key/value rows: labels (`labels.http_route`), `@timestamp`, agent, client, cloud (`cloud.provider`, `cloud.region`), container, data_stream, event (`event.outcome`), host, http, kubernetes, observer, parent, processor, service (…`service.version` `2.2.0`), source, span, timestamp, trace, transaction, user_agent… Each value copyable; the sample's `cloud.region` and `service.version` are visible there |
| `Logs` | URL `detailTab=logs`. Embedded log table `5 documents`, `Columns`, `Sort fields`, columns `@timestamp`, `Summary` (service, node, namespace, pod, message), correlated by `trace.id`. URL gains `logsRowsPerPage=&logsDensity=` |

- `View full trace` flyout `Full trace` (right flyout, ~50 % width, × top-right): critical-path switch, service legend for all services (`frontend, checkout-service, inventory-service, payment-service, email-worker`), the whole trace waterfall with the current transaction's subtree highlighted in pale yellow, bottom `Actions ▾` menu with `Open in Discover`, `Open in APM`.

### APM-CORR-01 Correlation tabs (license-gated)

- Tabs `Latency correlations` and `Failed transaction correlations` render under `Trace samples`. Selecting one changes the tab only (no URL param observed; `Trace samples` returns).
- With a basic license both tabs show only: heading `Start free 30-day trial`, text `To use latency correlations, you must be subscribed to an Elastic Platinum license. With it, you'll be able to discover which fields are correlated with poor performance.` (failed variant: `To use the failed transaction correlations feature, you must be subscribed to an Elastic Platinum license. With it, you'll be able to discover which attributes are contributing to failed transactions.`) and a `Start trial` button.
- Not observed (blocked by license, trial not started because it changes the cluster): progress bar behaviour, the results table (field, value, correlation/score, impact), row selection overlay on the chart, `+`/`-` filter buttons, field popover, empty/"no significant correlations" states, settings. The planted signals (`cloud.region: eu-west-1` for payments, `service.version: 2.2.0` for checkout) therefore could not be checked in the UI. Needs a retry with a trial/platinum license.

### APM-TRACES-01 Traces table

| Column | Content | Sort (`sortField`) |
| --- | --- | --- |
| `Name` | root transaction name link → `/app/apm/services/{svc}/transactions/view?...transactionName=…&transactionType=request` | `transactionName` |
| `Originating service` | runtime icon + service name link → service overview | `serviceName` |
| `Latency (avg.)` | `675 ms`, `10 ms` | `averageResponseTime` |
| `Traces per minute` | `0.1 tpm`, `< 0.1 tpm` (a11y `0.1 traces per minute`) | – (sort button present, key not captured) |
| `Impact` + `?` | bar; default sort descending | `impact` |
| `Actions` | kebab with a single item `Explore traces` | – |

- 24 h rows: `POST /checkout` (frontend, 675 ms, impact 100), `GET /product/{id}`, `GET /`, `POST /cart` (all frontend), `GET /api/orders/{id}` (checkout-service), `sync-catalog` (inventory-service, 287 ms, impact 0). Only root transactions (no `parent.id`). No transaction-type column; `Rows per page: 25` default; pager like the Transactions table.
- Sort keys `name`-style as above; click cycles `asc`/`desc`; initial Impact desc. URL: `sortField`, `sortDirection`, `kuery`, `environment`, range.
- KQL: `transaction.name : "POST /api/checkout"` → 1 row (kuery in URL). No match: empty state `No traces found for this query` / `Try another time range or reset the search filter.` Invalid KQL: same empty state, no error shown.
- `⋮` header menu: `Add data`, `Storage explorer`, `Settings`.
- **Trace explorer**: the old `Explorer` tab no longer exists in 9.6.0 (no tabs on the page). The `Explore traces` header button and row action open Discover in ES|QL mode: `FROM traces-apm*, apm-*, traces-*.otel-* | SORT @timestamp DESC` with columns `@timestamp, service.name, transaction.name, span.name, transaction.duration.us, span.duration.us, event.outcome` and the current time range.

Rules to implement:

1. Table = root transactions grouped by `transaction.name` + originating service, impact like APM-TXN-05.
2. Row Name link opens the detail page of the root transaction group; its service link goes to service overview.

### APM-TXN-LAYOUT Responsive behaviour

Chart sizes measured (Transactions tab, 2 h, side nav open): 

| Width | What changes |
| --- | --- |
| 1920 | Content 1607 px wide, Latency 784 + Throughput 784 side by side, Failed rate full width; table with all 6 columns |
| 1440 | Charts 544 + 544; failed rate 1127 |
| 1280 | 464 + 464; failed rate 967 |
| 1024 | 336 + 336, failed rate 711; table still shows all columns; table sparklines disappear (no sparkline canvases counted) |
| 900 | Left nav collapses (content left edge 281 → 73 px); charts 378 + 378 |
| 768 | 312 + 312, nothing stacks yet |
| 390 | Charts stack in one column (Latency, Throughput, Failed rate, each 286 px); no horizontal page scroll; table keeps 6 `th` in DOM (EUI responsive cell stack, Not checked visually) |
| Detail page 1440 | Row 2: Failed rate + Service map side by side; 1280: Failed rate 464 + map; 1024: Failed rate full width (711), distribution 711 wide; 390: everything single column |

- No horizontal scroll at any tested width. Resize while open: the charts re-measure immediately (≤ 2.5 s) and keep the sample/selection.

### APM-TXN-PERF Timings

Warm, 3 runs, 1440×860, Playwright, time to first table row / View-full-trace visible (full navigation):

| View | Runs (ms) | Median |
| --- | --- | --- |
| Transactions tab (checkout, 24 h) | 3678, 2826, 2453 | 2.8 s |
| Transaction detail (24 h) | 2371, 3081, 3050 | 3.0 s |
| Traces (24 h) | 2546, 2577, 3096 | 2.6 s |
| Row click → detail (SPA) | 217 | – |

Cold first load of `/app/apm/traces` observed at ~60 s when the host was busy (other probes running); treat as noise.

### Data / query notes

- Transactions table / charts (24 h+): Kibana reads pre-aggregated `metrics-apm.transaction.*` rollups (1m/10m/60m) — `transaction.duration.summary`/histogram, `event.outcome` counts; short ranges fall back to raw `traces-apm*` transaction docs. Group by `transaction.name` (top ≤ 1000), filter `service.name`, `transaction.type`, `service.environment`, `kuery`.
- Latency avg = sum/count of duration; p95/p99 from the duration histogram. Throughput = count / minutes (tpm). Failed rate = failure / (failure + success) using `event.outcome` (rows without outcome excluded).
- Impact = group's total duration (avg × count) normalised to 0–100 over the returned groups.
- Latency distribution: raw transaction docs, `transaction.duration.us` histogram on a log scale (≈ log10 buckets), second series filtered to `event.outcome: failure`, `95p` marker from a percentiles agg.
- Trace samples: query raw `processor.event: transaction` docs for the name/type with optional `transaction.duration.us` range; returns trace.id + transaction.id; failed samples preferred when the failure series is the one selected (not verified).
- Waterfall: `trace.id` query over transactions + spans (+ errors) sorted by `timestamp.us`; critical path computed client-side.
- Logs tab: logs with `trace.id` (and `span.id`) of the sample.
- Traces table: root transactions (`not exists parent.id`), grouped by `transaction.name` + `service.name`.
- Correlations (not observed): per Kibana, run on raw transaction docs for the selected group; fields/values with significance scoring.

### Not observed / blocked

- Correlations UI and Service map panel: **basic license** (Platinum required); trial not started (cluster config change).
- Throughput `?` tooltip text, Latency distribution `?` tooltip text, Impact column header tooltip: hover attempts returned only EUI default text / timed out.
- Invalid-KQL error message text (popover) on Transactions and Traces.
- Deployment-annotation hover text.
- Phone-width visual layout of the table (only DOM column count read).
