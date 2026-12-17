## Feature specs — Dependencies and Service map

Kibana 9.6.0 APM has three dependency views and one map. **Dependencies inventory** (`/app/apm/dependencies/inventory`) is one table of every backend (database, cache, queue, external HTTP host) the services call. A **dependency detail** page (`/app/apm/dependencies/{overview|operations|operation}`) shows one backend's latency, throughput and failed rate, the upstream services that call it, and per-operation (span name) breakdowns down to a sample trace. The **service Dependencies tab** shows the same table for one service, plus a stacked "Time spent by dependency" chart. The **Service map** (global, per service, transaction panel) draws services as circles, dependencies as diamonds, and calls as arrows; here it is **licence-gated**, so it only shows an upgrade prompt, and its behaviour below is taken from the extracted server and common source (`tmp/src/sm_*`) and the shipped UI strings (`tmp/src/strings.txt`).

Probe state: ES licence is Basic. Dependency metric rollup indices (`metrics-apm.service_destination.1m-*`) hold 0 documents at probe time, so the inventory, dependency Overview, upstream table and service Dependencies tab were observed with data in earlier runs (screenshots 02-19, 28, 35-36, "Last 2 hours" when the generator ran) and show only their empty state now. Operations pages read raw spans and still return data (24 h). All values below marked "(earlier run)" come from those earlier runs.

**Page layout — Dependencies inventory**

| Region | Contents |
| --- | --- |
| Breadcrumbs | `Observability > APM > Dependencies` |
| Header | `<h1>` "Dependencies"; right: `Alerts`, `SLOs`, `Add data`, `⋮` (More: `Storage explorer`, `Settings`) |
| Filter row 1 | KQL bar (placeholder `Search dependency metrics (e.g. span.destination.service.resource:elasticsearch)`), date picker (preset label, `<` `>` shift, zoom-out magnifier, Refresh) |
| Filter row 2 | `Environment` select (default `All`), `Comparison` checkbox + select (`Day before` / `Week before`) |
| Body | One table: Dependency, Latency (avg.), Throughput, Failed transaction rate, Impact; footer: `Rows per page: 25`, pager |

**Page layout — Dependency detail (Overview / Operations / operation)**

| Region | Contents |
| --- | --- |
| Header | `←` back arrow, `<h1>` dependency name (e.g. `postgresql`, `kafka/orders`, `api.stripe.com:443`), same right-side actions |
| Tabs | `Overview`, `Operations` (with β beta badge) |
| Filters | Same KQL bar and Environment/Comparison row as inventory |
| Overview body | 3 chart cards in a row (Latency, Throughput, Failed transaction rate), then `Upstream services` table |
| Operations body | `Data table` of span names (Span name, Latency (avg.), Throughput, Failed transaction rate, Impact) |
| Operation body | `← All operations` link, `<h2>` span name, 3 chart cards, `Latency distribution` card, `Trace sample` card |
| Breadcrumbs | `… > Dependencies > <dep> > Operations > <span name>` |

**Page layout — Service Dependencies tab**

| Region | Contents |
| --- | --- |
| Header | Service name + agent/runtime badges + `+N`, tabs `Overview, Transactions, Dependencies, Errors, Metrics, Infrastructure, Logs, Alerts, Dashboards` |
| Top | `No SLOs` badge; KQL bar (`Search transactions, errors and metrics (E.g. transaction.duration.us > 300000 AND http.response.status_code >= 400)`), date picker; `Environment`, `Comparison` (no Transaction type selector) |
| Body | Card `Time spent by dependency` (stacked area + legend with totals), then `Dependencies` ⓘ table |

**Page layout — Service map (global `/app/apm/service-map`)**

| Region | Contents |
| --- | --- |
| Tabs | `Inventory`, `Service map`, `Service groups` |
| Filters | KQL bar with `⊕` add-filter button, date picker, `Comparison` checkbox, and three option-list controls: `Environment`, `Service name`, `Cloud region` (all `Any`) |
| Body (Basic licence) | Centred panel: title `Start free 30-day trial`, text, `Start trial` button |
| Body (Platinum, per source) | Full-height graph canvas with controls (zoom, fit view, fullscreen, minimap, legend, find, filters) |

### APM-DEPMAP-01 Dependencies inventory table

- Columns (1440 px, widths): `Dependency` (flex, 402), `Latency (avg.)` 210, `Throughput` 210, `Failed transaction rate` 210, `Impact` 112; row height 41 px; default page size 25.
- Each row: dependency icon + name link, latency value + sparkline, throughput value + sparkline, failed rate value + sparkline, impact bar.
- Earlier run (2 h): `api.stripe.com:443 856 ms, 0.1 tpm, 13%`; `postgresql 68 ms, 0.6 tpm, 1.3%`; `api.sendgrid.com:443 214 ms, 0.1 tpm, 0%`; `redis 1.8 ms, 0.6 tpm, 0%`. Kafka topic dependency `kafka/orders` exists but is only listed when a messaging exit span has metrics.
- Icons: Postgres elephant, Redis cube, globe for external HTTP, per `span.type/subtype`.
- Number formats: latency `856 ms`, `1.8 ms`, `1,046 ms` (thousands comma, ms up to many seconds); throughput `0.6 tpm`, `< 0.1 tpm` below 0.1, `1.0 tpm`; failed rate `13%`, `1.3%`, `0%` (2 significant digits under 10%).
- Sparklines: 8 buckets (`numBuckets=8` in the request), drawn behind each value; a dashed flat line above/behind is the comparison series placeholder (previous-period series); with Comparison on, the dashed series becomes the previous period.
- Impact: 2-layer bar (full-width grey track, blue fill = impact normalised 0-100 against the page's max). Raw impact is `latency x throughput` normalised; e.g. operations at 24 h: 100, 40.36, 26.26, 4.46, 0 (hidden text in the cell).
- Default sort: `Impact` descending (`aria-sort=descending`, header arrow shown). Headers with sort buttons: Dependency, Latency, Throughput, Failed transaction rate, Impact (all sortable client-side).
- Header help icons: `Failed transaction rate` ⓘ: "The percentage of failed transactions for the selected service. HTTP server transactions with a 4xx status code (client error) aren't considered failures because the caller, not the server, caused the failure."; `Impact` ⓘ: "The most used and slowest endpoints in your service. Calculated by multiplying latency by throughput."
- Click a name: a backend dependency opens `/app/apm/dependencies/overview?dependencyName=<name>&...`; a dependency that is an instrumented service (service tab only) opens the service Overview (`/app/apm/services/payment-service/overview`), see 05.
- Empty: heading `No dependencies found`, text `Try another time range or reset the search filter.`; screen-reader text `Data table (empty)`. Shown for KQL with no match, for an invalid/partial KQL such as `span.destination.service.resource:` (no error banner, the table is simply empty), for "Last 15 minutes" with no traffic, and while loading finished with 0 rows.
- Loading: while the request runs the table shows the text `Loading…` and an animated progress/spinner; the page chrome (bar, header) renders first (0.5 s), the table last (1.5-2 s).

**Rules to implement**

1. One row per distinct `span.destination.service.resource`; metrics come from service-destination metrics (`searchServiceDestinationMetrics=true`), with raw-span fallback when that index has no data in range (`searchServiceDestinationMetrics=false` is the second request seen).
2. Latency = sum(response_time.sum)/sum(response_time.count); throughput = count per minute over the range; failed rate = failures / (failures + successes); impact = normalised `latency x throughput`.
3. Sort state lives in URL keys `sortField` / `sortDirection` (values `impact`, `desc`), `page`, `pageSize`.

### APM-DEPMAP-02 Search, filters and time controls

- KQL bar: typing `span.destination.service.resource:` suggests values from data: `"redis"`, `"postgresql"`, `"inventory-service:8080"`, `"auth-service:8080"`, `"checkout-service:8080"`, `"api.stripe.com:443"`, `"payment-service:8080"`, `"api.sendgrid.com:443"`, `"kafka/orders"`. Enter or the button (changes from `Refresh` to `Update` when the query is dirty) applies it; the date picker collapses to a compact `2h` chip while the bar is focused.
- URL keys on every page here: `rangeFrom`, `rangeTo`, `environment` (`ENVIRONMENT_ALL`, `production`, `staging`), `comparisonEnabled` (`true|false`), `offset` (`1d` or `1w`), `kuery`. Dependency pages also keep `dependencyName`.
- `Environment` options: `All`, `production`, `staging`.
- Comparison: unchecked by default; checking adds a request param `offset=1d` and a dashed previous-period series; the select offers `Day before` and `Week before`.
- Time range presets seen: Last 15 minutes, 2 hours, 24 hours, 7 days. 7 d at probe time returns the same data as 24 h (history ends 09:53 UTC).
- No results: any KQL that matches nothing gives the empty state of APM-DEPMAP-01.

### APM-DEPMAP-03 Dependency detail Overview

- Route `/app/apm/dependencies/overview?dependencyName=<name>`, title `Overview - postgresql - Dependencies - APM - Observability - Elastic`; unknown name (`nope`) shows the same layout with empty charts and `No dependencies found / Try another time range or reset the search filter.` in the upstream table (no 404).
- Charts: three cards in a row, each titled (`Latency`, `Throughput`, `Failed transaction rate`) with a legend entry of the same name; line charts; Y units `ms` (`0 ms, 50 ms, 100 ms, 150 ms`), `tpm` (`0 tpm, 10.0 tpm, 20.0 tpm`), `%` (`0%, 1.0%, 2.0%, 3.0%`); a dashed line is the comparison series; X axis shows the day (`December 14, 2026`) and hour ticks (`07:00`).
- `Upstream services` table: columns `Service`, `Latency (avg.)`, `Throughput`, `Failed transaction rate`, `Impact` (same cell formats, sparklines, default sort Impact desc, sortable, 25 per page). Service name is a link to the service Overview with the icon of its agent (Python for inventory-service, Java for checkout-service).
- Earlier run, upstream by dependency: `postgresql`: inventory-service 132 ms / 0.2 tpm / 4.2%, checkout-service 82 ms / 0.1 tpm / 0%; `redis`: inventory-service, checkout-service, payment-service; `api.stripe.com:443`: payment-service; `api.sendgrid.com:443`: email-worker; `kafka/orders`: checkout-service (2.8 ms, 0.2 tpm, 0%).
- Header `⋮` menu: `Storage explorer`, `Settings`. `←` goes back to the Dependencies inventory.

### APM-DEPMAP-04 Dependency Operations tab

- Route `/app/apm/dependencies/operations?dependencyName=postgresql&...`; breadcrumb `... > postgresql > Operations`. Tab has a β badge.
- Table title `Data table`, announcement `Showing 5 of 5 data rows.`; columns `Span name`, `Latency (avg.)`, `Throughput`, `Failed transaction rate`, `Impact`, each with an in-cell sparkline (line chart) except Span name. Row click: whole row link to the operation page (URL below).
- postgresql (24 h): `INSERT shop.orders 125 ms 1.0 tpm 0.5% impact 100`, `SELECT shop.inventory 27 ms 2.1 tpm 0.7% 40.4`, `UPDATE shop.inventory 35 ms 1.1 tpm 0.8% 26.3`, `UPSERT shop.products 16 ms 0.7 tpm 0% 4.5`, `SELECT shop.orders 6.6 ms 1.0 tpm 0% 0`. redis: `GET, HSET, SET`; api.stripe.com:443: `POST`; api.sendgrid.com:443: `POST`.
- Sort (each header toggles asc then desc; URL `sortField=spanName|latency|throughput|failureRate|impact`, `sortDirection=asc|desc`; default `impact desc`). Verified orders (asc): name alphabetical; latency `SELECT shop.orders` first; impact `SELECT shop.orders` first.
- Rows per page menu: `10 rows`, `25 rows`, `50 rows`; pager buttons `First page`, `Previous page`, `Next page`, `Last page`.
- KQL bar here filters spans: `span.name:"SELECT shop.orders"` leaves the single row (`kuery` in URL).
- Requests: `GET /internal/apm/dependencies/operations?dependencyName=...&start&end&environment&kuery&searchServiceDestinationMetrics=true`; with comparison a second call adds `offset=1d&...searchServiceDestinationMetrics=false`.
- Row URL: `/app/apm/dependencies/operation?comparisonEnabled=false&dependencyName=postgresql&detailTab=timeline&environment=...&kuery=&offset=1d&rangeFrom=now-24h&rangeTo=now&showCriticalPath=false&spanName=INSERT%20shop.orders`.

### APM-DEPMAP-05 Operation detail (span samples and waterfall)

- Header block: `← All operations`, span name as heading, 3 chart cards (Latency, Throughput, Failed transaction rate; same legends) scoped to this operation; then card `Latency distribution` ⓘ with `N total spans` (e.g. `576 total spans`, 24 h: `1448 total spans`), caption `Click and drag to select a range`, area chart with log-scale Y (`Spans`: 1, 10, 100) and X `Latency` (`60 ms … 5 s`), legend `All spans`, `Failed spans`, and a vertical `95p` marker.
- Brush: drag on the distribution selects a latency range; the chart shows `Selection: 14 - 33 ms`, the total changes (`1448 total spans`, 120 trace-sample pages) and the URL gains `sampleRangeFrom=13995&sampleRangeTo=33248` (microseconds). Escape / clicking outside clears (earlier run).
- `Trace sample` card: pager `|< < 1 of 576 > >|` (`Page 1 of N`, N capped at 1000 samples), buttons `View full trace`, `Open full trace in Discover`, split button `Investigate`; summary line `a few seconds ago | 10 ms (100% of trace) | POST http://node-b/api/auth/verify | 200 OK | Mobile Safari UI/WKWebView`; tabs `Timeline`, `Metadata`, `Logs`.
- Paging: Next page puts `spanId=<id>&page=0` in the URL; Last page gives `page=100` and a new `spanId` (sample list is fetched in pages of 10).
- `Timeline` tab: toggle `Show critical path` (URL `showCriticalPath=true`), `Services` legend (`frontend`, `checkout-service`, `inventory-service`, `payment-service`, `email-worker`; one colour each), time ruler (`0 ms … 654 ms`), waterfall rows with fold control (`Click to fold the waterfall`), per-row badges (`HTTP 2xx`, name, service, duration).
- `View full trace`: opens a modal dialog titled `Full trace` (same toggle and legend, full waterfall), closes with Escape; URL unchanged. `Open full trace in Discover`: link to `/app/r?l=DISCOVER_APP_LOCATOR&...` with the trace id filter. `Metadata` tab: URL `detailTab=metadata`; `Logs` tab: `detailTab=logs` (log lines with the same trace id).
- `Investigate` menu (earlier run, shot 21): sections `Container details` (`Container logs`, `Container metrics`), `Host details` (`Host logs`, `Host metrics`), `Trace details` (`Trace logs`), `Service map` (`Show in service map`). Each section has the helper text e.g. `View logs and metrics for this container to get further details.`, `View trace logs to get further details.`, `View service map filtered by this trace.`; items without data are disabled (the greyed `View full trace` seen while open).
- Note: the sample trace is a whole trace that contains a span of the selected operation; its root can be a different service than the dependency's caller (e.g. frontend `POST /checkout`).

**Rules to implement**

1. Sample = one document per span matching `span.destination.service.resource` and `span.name`, ordered by `@timestamp` desc; latency range filters on `span.duration.us`.
2. Total spans is a count over the same filter; sample list capped at 1000.
3. Every state (`spanId`, `page`, `sampleRangeFrom/To`, `detailTab`, `showCriticalPath`) is in the URL.

### APM-DEPMAP-06 Service Dependencies tab

- URL `/app/apm/services/<service>/dependencies`. Card `Time spent by dependency`: stacked area of `latency x throughput` per dependency over time (Y `0 s … 10 s`), legend row per dependency with the series total (`redis 0 s`, `postgresql 0 s`, `payment-service 0 s`, `email-worker`, `inventory-service`); hovering the chart shows a tooltip per series; clicking a legend item toggles the series.
- `Dependencies` ⓘ table: same columns and cell formats as the inventory; here instrumented services appear as dependencies and link to their service Overview, backends link to the dependency page.
- Earlier run (2 h), per service: `frontend`: checkout-service 329 ms/0.3 tpm/3.7%, inventory-service 30 ms/0.3/0.6%, auth-service 9.5 ms/0.4/6.8%; `checkout-service`: payment-service 475 ms/0.2/6.6%, postgresql 62 ms/0.3/0%, inventory-service 43 ms/0.2/0.9%, redis 3.5 ms/0.2/0%, email-worker 2.8 ms/0.1/0%; `payment-service`: api.stripe.com:443 464 ms/0.2/6.5%, redis 1.1 ms; `inventory-service`: postgresql 26 ms/0.6/0.6%, redis 1.4 ms; `auth-service`: `No dependencies found`; `email-worker`: api.sendgrid.com:443 153 ms/0.2/1.4%.
- Empty state (24 h now): chart `No data to display`; table `No dependencies found`.
- Comparison on: dashed previous-period series in chart and sparklines.

### APM-DEPMAP-07 Service map: licence gate (observed)

- Global `/app/apm/service-map?rangeFrom=now-2h&rangeTo=now&environment=ENVIRONMENT_ALL&comparisonEnabled=false&kuery=&offset=1d`, title `Service map - APM - Observability - Elastic`. Rendered: the filter row and a centred panel: `Start free 30-day trial` / `In order to access Service maps, you must be subscribed to an Elastic Platinum license. With it, you'll have the ability to visualize your entire application stack along with your APM data.` / button `Start trial`. No canvas (`canvas: 0`, no react-flow DOM). Same panel in the service `Overview` (card `Service map`, under the charts) and in the service map tab of a service (`/app/apm/services/<s>/service-map`).
- Server: all three service-map routes throw 403 with the same message when the licence is not Platinum or higher; 404 when `xpack.apm.serviceMapEnabled=false` (UI then shows `Service map is disabled` / `The service map has been disabled. It can be enabled via `xpack.apm.serviceMapEnabled``).
- Filters still work visually: the three controls open option lists with counts: `Environment` (`production 36,040`, `staging 5,648`), `Service name` (`frontend 13,912`, `checkout-service 9,419`, `inventory-service 8,783`, `_other 4,084`, `email-worker 3,782`, `payment-service 3,504`, `auth-service 2,288`, plus `Select all`, `Exists`), `Cloud region` (`us-east-1 32,104`, `eu-west-1 3,597`). Each popover has `Include`/`Exclude`. Selecting a value updates the control label with a count badge (`checkout-service 1`) and the URL: `_a=(controlSelections:(service.name:!(checkout-service)))` (also in the hash). The `⊕` button opens `Add filter` (fields, operators, `Edit as Query DSL`, `Custom label (optional)`).
- Comparison checkbox sits first in the row on this page (order: Comparison, Environment, Service name, Cloud region).

### APM-DEPMAP-08 Service map: data and query logic

Not observed: needs Platinum/trial licence. From source:

- Request `GET /internal/apm/service-map` with `serviceName` (focus), `serviceGroup` id, `environment`, `start`, `end`, `kuery`, `esQuery` (filters from the filter bar, split into `filter` and `must_not` by `extractEsQueryFilters`). Two more routes: dependency node stats (`dependencies[]`, `sourceServiceName`, `environment`, `start`, `end`, `offset`), service badges (`serviceNames[]` body, `environment`, `start`, `end`, `kuery`).
- Step 1, trace sampling: composite agg over `span.destination.service.resource` (missing bucket allowed) x `service.name` x `service.environment` (missing bucket), each bucket holds a sampler with up to N trace ids (`traceIdBucketSize`, shard size 10x). Global, unfiltered map queries spans only and requires `span.destination.service.resource` to exist, with larger buckets (`...GlobalBucketSize`); filtered or focused maps query spans and transactions. A second search finds traces by span links (`span.links.*`, OTel links; global only). Trace ids are sorted by sample priority, de-duplicated and cut to `serviceMapMaxTrace`. A request timeout becomes the error `ServiceMapTimeoutError`.
- Step 2, exit spans: for those trace ids fetch exit spans (`span.destination.service.resource` exists) grouped by service, resource, with one sample each (span id, type, subtype); then find the transactions whose `parent.id` equals those span ids (so the destination service of an exit span is the service of the child transaction); span-link edges are resolved with up to 128 link ids per bucket and 1000 link buckets.
- Step 3, services: terms on `service.name` (size = ui setting `apmServiceGroupMaxNumberOfServices`) with first `agent.name`, from service-transaction 1m metrics (falls back to transaction metrics when the KQL filter leaves none), or raw transactions; environment shown as `null` for All. ML anomaly stats per service (`getServiceAnomalies`, failure is swallowed and returns defaults).
- Step 4, build graph (common code): paths = service -> exit-span node; exit-span node -> destination service when known (id of an exit span is `>serviceName|resource`); messaging exit spans (`span.type=messaging`) are linked on to every consumer service with the same resource (Kafka `orders` -> email-worker); nodes keyed by id; the reserved name `constructor` is dropped; edges de-duplicated, label `<source> to <target>`, `resources[]` collects the destination resources; an edge pair A->B and B->A becomes one bidirectional edge (marker at both ends, the inverse is dropped).
- Step 5, grouping: dependency nodes of type `external` and subtype `http` (non-grouped: `aws/servicename`, `cache/*`, `db/*`, `external/graphql|grpc|websocket`, `template/handlebars`) that share the same set of sources and number at least 4 (`MINIMUM_GROUP_SIZE`) collapse into one `groupedResources` node labelled `N resources` (id `resourceGroup{src1;src2}`); edges are rewritten to and from the group.
- Constants: service node circle 56 px, dependency diamond 48 px (container 68 px), node border 3 px (4 px selected), node box 200x80, rank separation 120, node separation 80, graph margin 50, edge colour medium shade grey, stroke 1 px, arrow marker 12 px. Layout "fold" heuristic: for 12 or more nodes with aspect ratio above 2.5, fold the layout towards ratio 1.0 when at least 60% of edges stay local.

**Rules to implement**

1. Build the graph from sampled traces, not from full counts; document the sampling caps as settings.
2. A dependency node must carry its `span.type` and `span.subtype` for icon and popover.
3. Anomaly colour and badges are separate lookups; their failure must not fail the map.

### APM-DEPMAP-09 Service map: nodes, edges, popovers, controls

Not observed: needs Platinum/trial licence. From UI strings:

- Node types: service (circle, label = service name, agent icon, ML anomaly ring), dependency (diamond, label = resource, icon by type/subtype), grouped resources (label `N resources`, tooltip `Contains N resources`, list `External resources`). Aria labels: `Service: <name>`, `Dependency: <name>`; infos `Agent: <name>`, `Type: <t>`, `Subtype: <s>`, `Machine learning anomaly severity: <severity>`.
- Node popover (click; `Details for <name>. Press Escape to close.`): service stats `Latency (avg.)`, `Throughput (avg.)`, `Failed transaction rate (avg.)`, `CPU usage (avg.)`, `Memory usage (avg.)`; dependency stats `Latency (avg.)`, `Throughput (avg.)`, `Failed transaction rate (avg.)`, `Type`, `Subtype`; note `The KQL filter is not applied in the displayed stats.`; states `The data could not be loaded.` and `No data for selected environment. Try switching to another environment.`; buttons `Dependency Details` (dependency Overview), `View in Service map` (focus; announces `Focused on <label>`), service details link (label not in strings), `Explore traces` on edges (opens Discover) and for messaging edges a note `documentation` link (no metrics for messaging edges).
- Edge popover (`Details for connection from <A> to <B>`): `Latency (avg.)`, `Throughput (avg.)`, `Failed transaction rate (avg.)` from dependency-node info, and the `resources` list.
- Badges on service nodes: alerts (`Active`, `Delayed`, `Recovered`, `Untracked`) and SLOs (`Healthy`, `Degrading`, `Violated`, `No data`), fetched by the badges route.
- Controls: `Zoom In`, `Zoom Out`, `Fit View`, `Enter fullscreen` / `Exit fullscreen (esc)`, minimap (`Service map minimap. Use to navigate and zoom the map.`), `Legend`, find box `Find in page (⌘K)` (up/down arrow or Enter go to previous/next match; `Active match: <name>`; `No services or dependencies found`), `Show controls` / `Hide controls` (`Show controls (filters active)`), `Missing connections?` (tooltip `Open diagnostic tool`).
- Legend: `Node shapes`: `Circle: Instrumented services`, `Diamond: Databases, external, and messaging`, `Grouped resources`; `Connections`: `One-way request`, `Two-way request`; `Anomaly score` bands `Critical` (`{min}-100`), `Major`, `Minor`, `Warning`, `Low` (each `{min}-{max}`), `No score`; link `View documentation`.
- Filter options (`Filters`): `Environment`, `Service name`, `Cloud region`, `Cloud availability zone`; `Alert status` (Active, Delayed, Recovered, Untracked), `Anomaly severity` (Critical, Major, Minor, Warning, Low, Unknown), `SLO status` (Healthy, Degrading, Violated, No data), `Dependencies` (`With dependencies`, `No dependencies`); `Presentation`: layout `Horizontal` / `Vertical`. Nothing matches: `No services match these filters` / `Try removing or changing the view filters to see services again.`
- Contextual (per-service focus) map: `Max visible`, `Hops` (maximum hops) controls; `Show N hidden dependencies (M need attention)`, `Collapse dependencies revealed from this service`, `Collapse all`.
- Diagnostic flyout (`Diagnostic tool`, `Diagnose a missing connection`): source and destination service comboboxes, optional trace id (`Provide Trace Information`), results `Exit Spans Analysis`, `Parent Relationship Analysis`, `Trace Correlation Analysis`, table columns `Service Node, Destination Service, Span ID, Trace ID, Transaction ID, Agent`; reserved-name warning `Reserved service names detected`.
- Empty and error: `No services available` (`We can't find any services to map within the currently selected time range, search query and environment...`), `Service map timeout` (`Timed out while fetching data for service map. Limit the scope by selecting a smaller time range, or use configuration setting '<name>' with a reduced value.`, docs link).
- Keyboard and a11y: Tab moves between nodes, arrows to adjacent nodes, Enter/Space select (`Selected <label>. Press Escape to close.`), Escape closes popover (`Popover closed`). Region label `Service map with N services and dependencies.`
- Extras: `Copy to dashboard` / add to dashboard attachment `Service map`.

### APM-DEPMAP-10 Service map on transaction detail and service Overview

- Service Overview shows a `Service map` card (left of the `Transactions` table, 1440 px) with the same gate panel under Basic. Transaction detail waterfall has no map panel in this build; the `Investigate` menu offers `Show in service map` (global map filtered by trace). Not observed with a licence: the card would render the contextual map (APM-DEPMAP-09).

### APM-DEPMAP-LAYOUT Responsive behaviour

| Width | What changes |
| --- | --- |
| 1920 | Inventory table 1624 px: Dependency column 882; search bar 1287 |
| 1440 (default) | Table 1144: Dependency 402, metric columns 210 each, Impact 112; side nav visible |
| 1280 | Table 984: Dependency 242 |
| 1024 | Nav still visible; Dependency 196, Latency 125, Throughput 112, Failed 182; sparklines shrink; search 391. Operation detail: 3 charts stack in one column |
| 900 and below | Side nav collapses (hidden); table 812 at 900, 709 at 768 |
| 390 | Table keeps 709 px min width: Throughput, Failed rate, Impact are clipped; horizontal scroll inside the table, not the page; search 318; operation detail charts each full width (x=72) stacked |
| Live resize | Table re-fits without reload; back to 1440 restores the same widths |
| Operation detail 1280 | 3 charts per row (x=281, 617, 952); at 1024 charts 1 per row |

### APM-DEPMAP-PERF Timings

Warm, ms, 3 runs (median): Inventory 1262/1591/3307 (1591); Dependency Overview 1276/1479/1572 (1479); Operations 1027/1141/1142 (1141); Operation detail 1315/1522/1595 (1522); Service Dependencies tab 1740/2488/2567 (2488); Service map paywall 1657/1708/1750 (1708). Progressive fill on inventory: 0 s page spinner `Loading Elastic`; 0.5 s chrome and spinners; 1.0 s `Loading…` table; 1.5-2 s rows and sparklines.

### Data / query notes

- Inventory, upstream, service Dependencies: `metrics-apm.service_destination.*` (`span.destination.service.response_time.sum.us`, `.count`, `event.outcome` success/failure counts) grouped by `span.destination.service.resource` (and `service.name` for upstream), 8 time buckets; raw-span fallback on `span.duration.us`, `event.outcome`. Environment via `service.environment`; KQL applies to the same index fields.
- Operations: spans (`processor.event=span`) by `span.name` under a `span.destination.service.resource`; avg `span.duration.us`, count/min, failure rate via `event.outcome`; impact normalised. Latency distribution: log-bucketed histogram of `span.duration.us`, plus failed series and 95th percentile. Trace sample: span docs sorted by time, then trace waterfall by `trace.id`.
- Time spent by dependency: sum(latency x count) per dependency per bucket.
- Service map: see APM-DEPMAP-08 (`span.destination.service.resource`, `span.type/subtype`, `service.name/environment`, `agent.name`, `parent.id`, `trace.id`, `span.links.*`).
- Not observed: Service map canvas, popovers, controls, legend, zoom/pan/centre and focus map (need Platinum/trial licence; spec above from source and UI strings). Dependency inventory / Overview with data at 24 h or 7 d (rollup metric indices empty at probe time).
