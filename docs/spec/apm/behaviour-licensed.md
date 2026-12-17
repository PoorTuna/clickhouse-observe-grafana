## Feature specs — Licensed features (trial licence)

Kibana 9.6.0, ES licence now `trial` (Platinum features on, issued 2026-12-15, expires 2027-01-14), security off, UTC browser, probed 2026-12-15. Data ends 2026-12-14 ~09:53 UTC and there is no live generator, so every probe used `rangeFrom=2026-12-13T09:00:00.000Z&rangeTo=2026-12-14T09:10:00.000Z` (24 h, written "the 24 h range") or `now-7d`. Empty `now-15m` ranges are a fixture artefact, not a feature. Fixture issues that change what shows: `metrics-apm.service_destination.*` has 0 docs (all dependency and edge stats say "No data", see LIC-02), service-transaction rollups are empty for the unfiltered map (`servicesData` is `[]`; node icons then come from spans), and 10m/60m rollups contain `_other` ("Remaining Services") buckets in the inventory but not on the map. ES has `ml` available but disabled (`/_xpack`: `ml available:true enabled:false`), so every ML-backed feature (anomaly badges, `Health` column, APM Anomaly rule, log categories app) is still blocked. Things that were "needs Platinum" and now work: service map (global, service overview card, transaction detail card, service group, `Show in service map`), latency correlations, failed transaction correlations, stored annotations, custom links (Gold), log patterns. Notable surprise: **derived deployment annotations from `service.version` do not exist in this build**; only stored annotations appear (LIC-08). Test objects created (`spec-` group, annotations, custom links) were all deleted.

### Page layout

| Page | Region | Contents |
| --- | --- | --- |
| `/app/apm/service-map` | Tabs | `Inventory`, `Service map`, `Service groups`; right side `Alerts`, `SLOs`, `Add data`, `⋮` |
| | Filter row 1 | `+` add filter, KQL search `Search transactions, errors and metrics (E.g. transaction.duration.us > 300000)`, date picker, `Refresh` |
| | Filter row 2 | `Comparison` checkbox + `Day before`/`Week before`, controls `Environment`, `Service name`, `Cloud region` (options lists with counts) |
| | Canvas (react-flow) | full width, 265..1424 px at 1440 wide, height fills viewport (772 px at 1080 tall); dotted grid background |
| | Canvas top-left panel | vertical icon strip (`Hide controls`, `Zoom In`, `Zoom Out`, `Fit View`, `Enter fullscreen`, `Legend`) and, beside it, the controls panel: find box, `Filters`, `Presentation` (open by default, 360 px wide, covers the left part of the canvas) |
| | Canvas top-right | `Copy to dashboard` icon button |
| | Canvas bottom-right | minimap 202x152 px |
| Service overview | Card `Service map` | left of the `Transactions` table (600x320 px at 1440); header `Service map` + link `Explore in Service map`; row `Max visible` / `Hops` / `Collapse all`; contextual canvas with `Zoom In/Out`, `Fit View`, grid button |
| Transaction detail | Card | same contextual map under the failed-rate chart (right of it), see LIC-05 |
| Transaction detail | Tabs under chart | `Trace samples`, `Latency correlations`, `Failed transaction correlations` |
| Service > Logs | Action row | `Open logs in Discover` + dropdown button `Log Events` / `Log Patterns` |
| `/app/apm/settings/custom-links` | Body | title `Custom Links`, description, table (Name, URL, Last updated, Edit) and `Create custom link` button; create/edit is a right flyout |

### APM-LIC-01 Global service map: canvas, nodes, edges

Supersedes: dependencies-map/SPEC.md:120 (APM-DEPMAP-07 gate), :129 (DEPMAP-08 "Not observed"), :147 (DEPMAP-09 intro), :189 (Data / query notes last bullet); global-inventory/SPEC.md:217

- URL `/app/apm/service-map?rangeFrom&rangeTo&environment=ENVIRONMENT_ALL&kuery=&comparisonEnabled=false&offset=1d` plus `serviceGroup=<id>` for a group; title `Service map - APM - Observability - Elastic`. The paywall panel is gone; the `Start trial` panel exists only without a licence. Hash `#?_a=()` is appended (filter-bar state).
- Request `GET /internal/apm/service-map?start&end&environment&kuery` returns `{spans[], tracesCount, servicesData[], anomalies:{mlJobIds:[],serviceAnomalies:[]}}` in 0.6 s. Unfiltered 24 h range: `tracesCount 49`, 13 span edges, `servicesData` empty (fixture rollups). With a `trace.id` kuery: `tracesCount 1`, 11 spans, `servicesData` 6 (raw-transaction fallback). `spans[]` item: `spanId, spanDestinationServiceResource, spanType, spanSubtype, agentName, serviceName, serviceEnvironment, destinationService{agentName, serviceName, serviceEnvironment}`.
- Result with the fixture: **11 nodes, 14 edges**. Service nodes (circle): `frontend`, `checkout-service`, `inventory-service`, `payment-service`, `email-worker`, `auth-service`. Dependency nodes (diamond): `postgresql`, `redis`, `kafka/orders`, `api.stripe.com:443`, `api.sendgrid.com:443`. Node ids: service = service name; dependency = `>` + resource (`>postgresql`, `>api.stripe.com:443`, `>kafka/orders`). Edge ids `rf__edge-<source>~<target>` (`rf__edge-checkout-service~>kafka/orders`, `rf__edge->kafka/orders~email-worker`). No `_other` node, no grouped node (needs 4+ resources of one type per source).
- Edges (all one-way, grey 1 px curved bezier with arrowhead): frontend→checkout/auth/inventory; checkout→payment/inventory/postgresql/redis/kafka/orders; kafka/orders→email-worker (messaging link-through); payment→api.stripe.com/redis; inventory→postgresql/redis; email-worker→api.sendgrid.com. The `external/http` dependency to a non-instrumented host shows a globe icon; db/cache nodes show the DB logo (postgresql, redis), messaging shows the Kafka logo; service circles show the agent logo (Node, Java, Go, Python, .NET), label under the shape in small text (about 8 px at fit zoom).
- Layout: left-to-right ranks 320 px apart in graph units (x = 50, 370, 690, 1010, 1330), vertical spacing about 110-160 units; `Vertical` swaps to top-to-bottom ranks (y = 50, 250, 450, 650, 850, x spread). Node box in DOM: service about 51-86 x 68 px at 0.675 zoom, dependency about 59-102 x 79 px. Initial viewport fit: `translate(62px, 18px) scale(0.675)` (fits behind the open controls panel).
- Selecting a node (click) highlights it (blue ring) and turns all its connected edges blue; the focused service in a contextual map has a dashed selection box.
- A node can be dragged (positions change in memory only; reload restores the layout). Edges follow.
- Legend and size constants: see LIC-03.

**Rules to implement**

1. Build nodes and edges from sampled traces (exit spans + child transaction `parent.id`), with the id scheme above; messaging resources link to the consuming service.
2. When rollups are empty, still draw nodes from spans; badges and anomaly colours are optional lookups.
3. The controls panel starts open and covers part of the canvas; hide it to use the whole canvas.

### APM-LIC-02 Node and edge popovers (service flyout, dependency/edge popover)

Supersedes: dependencies-map/SPEC.md:147 (DEPMAP-09 "Node popover" and "Edge popover" bullets)

| Target | What opens | Content observed |
| --- | --- | --- |
| Service node click | **Right-side modal flyout** (not a popover): `You are in a modal dialog. To close the dialog, press Escape.` Title link `<service>` (underlined, links to service overview), badges `Service`, `No SLOs`; tab `Overview` | Time picker (current range) + `Refresh`, `Transaction type` select (`request`), `Environment` select (`All`); `Key metrics`: three charts `Latency` (Metric select `Average`/`95th percentile`/`99th percentile`), `Failed transaction rate` (?), `Throughput` (?) each with a `Chart type: line chart` a11y label; `Transactions` table with search `Search...`, link `Open in APM` (to transactions tab), columns `Name`, `Latency (avg.)`, `Throughput`, `Failed transaction rate` with sparklines (checkout: `POST /api/checkout` 618 ms 0.5 tpm 3.1%, `GET /api/orders/{id}` 9.9 ms, `POST /api/cart` 6.8 ms), pagination `Rows per page: 10`; footer button `Actions` |
| Flyout `Actions` menu | context menu | `Open service overview`, `Open traces in Discover`, `Open logs in Discover`, `Open in Alerts` (`/app/observability/alerts?_a=(kuery:'service.name: "<svc>"',rangeFrom,rangeTo,status:active)`), `Open in SLOs` (SLO list locator) |
| Dependency node click | small popover (anchored under node), `You are in a dialog. Press Escape, or tap/click outside the dialog to close.` | title `postgresql`, then `No data for selected environment. Try switching to another environment.` (because `service_destination` has 0 docs; with data this is the stats list `Latency (avg.)`, `Throughput (avg.)`, `Failed transaction rate (avg.)`, `Type`, `Subtype` from the old spec), button `Dependency Details` -> `/app/apm/dependencies/overview?dependencyName=<name>&...` (keeps range, env, kuery, serviceGroup) |
| Edge click (service→service or service→dependency) | same small popover | title `checkout-service → payment-service:8080` (service edge title shows the **resource**, `→` arrow), `checkout-service → kafka/orders`; body `No data for selected environment...` (fixture); button `Explore traces` |
| Messaging node `kafka/orders` | same dependency popover | `Dependency Details` |

- Escape closes flyout and popovers; keyboard select announces `Selected <label>. Press Escape to close.`
- Flyout width about 700 px at 1440 (from x = 720 to the right edge), dims nothing on the left and keeps the map interactive.

**Rules to implement**

1. Service click opens an embedded mini service overview (same charts and transactions table as the service page) scoped to the map's range, environment and kuery.
2. Edge and dependency popovers read destination-metric rollups; when they return nothing show the empty text, never `0`.
3. Selected node: highlight connected edges.

### APM-LIC-03 Controls: zoom, pan, fit, fullscreen, minimap, legend, find, hide, copy

Supersedes: dependencies-map/SPEC.md:147 (DEPMAP-09 "Controls", "Legend", "Keyboard and a11y", "Extras" bullets)

| Control (`data-test-subj`) | Behaviour observed |
| --- | --- |
| `Zoom In` (`serviceMapZoomInButton`) | x1.2 per click (0.675 -> 0.810 -> 0.972); animated |
| `Zoom Out` (`serviceMapZoomOutButton`) | /1.2 per click |
| `Fit View` (`serviceMapFitViewButton`) | back to `translate(62px,18px) scale(0.675)` |
| Mouse wheel | zooms around the cursor (up -> 1.02, down -> 0.45 in one wheel step each); there is no min-zoom clamp seen above 0.4 |
| Drag on empty canvas | pans |
| Double-click empty canvas | zoom x2 around the cursor (0.675 -> 1.35) |
| Drag a node | moves it; not persisted (reload restores layout) |
| `Enter fullscreen` / `Exit fullscreen (esc)` (`serviceMapFullScreenButton`) | canvas fills the whole window; `Esc` exits |
| `Hide controls` / `Show controls (filters active)` (`serviceMapHideControlsButton`) | hides the top-left controls panel (find + filters + presentation); the aria label becomes `Show controls (filters active)` when any filter is set. State not in URL |
| `Legend` (`serviceMapLegendButton`) | popover: `Node shapes`: `Circle: Instrumented services`, `Diamond: Databases, external, and messaging`, `Grouped resources`; `Connections`: `One-way request`, `Two-way request`; `Anomaly score`: `No score`, `0-3: Low`, `3-25: Warning`, `25-50: Minor`, `50-75: Major`, `75-100: Critical`; link `View documentation` |
| Minimap | 202x152 px bottom-right; node squares coloured (blue = services, grey = dependencies); clicking it did not move the viewport in the test (pan by drag not tested) |
| Find box `Find in page (⌘K)` | counter `0/0`; typing `pay` -> `1/1` and a status `Active match: payment-service`, the match gets a dashed box (nodes are not dimmed), nothing else moves; `Enter` zooms to the match (`scale(1.2)` centred); `redis` -> `Active match: redis`; no match: `0/0` + `No services or dependencies found`; up/down chevrons `Go to previous/next match on the map`; `Ctrl+K` focuses the box |
| `Copy to dashboard` (`apmServiceMapCopyToDashboardButton`) | modal `Save Service map`: `Title`, `Description` (Optional), `Add to dashboard`: `Existing` / `New`, `Select dashboard`, buttons `Cancel`, `Save and go to dashboard` |
| Presentation | `Horizontal` (default) / `Vertical` button group; not in URL; re-layouts instantly |
| Region label | `Service map with 11 services and dependencies.` |

**Rules to implement**

1. Zoom step 1.2, double-click 2.0, `Fit View` re-fits including the controls panel overlap, find box matches name substring case-insensitively and counts matches.
2. `Missing connections?` diagnostic flyout (source string) was not visible in this build's DOM; not observed.

### APM-LIC-04 Map filters, KQL, environment, empty and error states

Supersedes: dependencies-map/SPEC.md:122 (filter paragraph), :147 (DEPMAP-09 "Filter options", "Empty and error"); global-inventory/SPEC.md:217

- Panel `Filters` has four combo boxes with placeholders: `Dependencies`, `Alert status`, `SLO status`, `Anomaly severity` (the fixture's old `Cloud availability zone` is not shown). Options carry counts and zero-count options are disabled: `Dependencies`: `No dependencies 0`, `With dependencies 11`; `Alert status`: `Active 0`, `Recovered 0`, `Untracked 0`, `Delayed 0`; `SLO status`: `Healthy 0`, `Degrading 0`, `Violated 0`, `No data 6`; `Anomaly severity`: `Critical 0`, `Major 0`, `Minor 0`, `Warning 0`, `Low 0`, `Unknown 6`. The 6 is services only (dependencies carry no SLO/anomaly). Selecting `With dependencies` keeps 11 nodes; selecting `No data` or `Unknown` kept 11 (dependencies are not filtered by SLO/anomaly). The selection is **not** in the URL; it is shown as a chip in the combo and the hidden-controls button label.
- `Environment`, `Service name`, `Cloud region` header controls: `Service name` selection writes `_a=(controlSelections:(service.name:!(checkout-service)))` into the query string and hash, and the map keeps all nodes connected to those services (focus semantics).
- `environment=production` / `staging`: 11 nodes each (both environments contain all services).
- KQL `service.name:"payment-service"`: 11 nodes (the filter picks traces; every node on those traces is drawn, so it does not subset nodes). `trace.id : "<id>"` with a trace holding 18 docs from 6 services: 11 nodes (same trace spans all services). A trace with only a lone transaction (no exit span): empty state.
- Empty state (no spans in range or filter): title `No services available`, text `We can’t find any services to map within the currently selected time range, search query and environment. Please try another range, search query or check the environment selected. If you don’t have any services, ...`; applies to `now-15m` (fixture), `service.name:"nope"`, a trace without exit spans.
- Invalid KQL (`service.name:((`): the three header controls show `An error occurred. View more...`; canvas replaced by error panel `Unable to load service map` / `There was a problem loading the service map. Try refreshing the view.`; toast `Error while fetching resource` with the KQL parser message `Expected "(", NOT, value, whitespace but end of input found.` (status 500 from `/internal/apm/time_range_metadata`).
- Timeout state `Service map timeout` not triggered.
- Servicemap request time: 0.6 s API, 3.5 s to first node in the browser.

**Rules to implement**

1. KQL and env pick traces; the drawn graph is the full set of services and dependencies on those traces.
2. Zero-count filter options are disabled; counts come from the current graph.

### APM-LIC-05 Contextual maps: service overview, transaction detail, service group, `Show in service map`

Supersedes: service-overview/SPEC.md:105-106 (APM-OVR-07); transactions-traces/SPEC.md:104 (service map bullet in APM-TXN-06); waterfall-errors/SPEC.md:114 (table row), :120 (WATERFALL-07 first bullet); dependencies-map/SPEC.md:164 (DEPMAP-10)

- **Service overview card** (`/app/apm/services/checkout-service/overview`): card title `Service map`, link top-right `Explore in Service map` (`/app/apm#/service-map?...&_a=(controlSelections:(service.name:!(checkout-service)))`, redirected to `/app/apm/service-map?_a=(controlSelections:(service.name:!(checkout-service)))&comparisonEnabled=true&...`). Controls row: `Max visible` (number input `contextualServiceMapMaxVisible`, default 8, min 1, max 50), `Hops` (`contextualServiceMapMaxHops`, default 1, min 0, max 10), button `Collapse all`. Canvas has `Zoom In`, `Zoom Out`, `Fit View` (`contextualServiceMap*Button`), a grid-icon button, and a `View in Service map` link (`serviceMapViewFullMapButton`, same URL as `Explore in Service map`). 600x320 px at 1440.
- Default result for `checkout-service` (hops 1, max 8): 7 nodes: focus node (dashed box) + `frontend`, `payment-service`, `inventory-service`, `kafka/orders`, `postgresql`, `redis`. Small badge circles next to `payment-service` and `frontend` (`1`) = hidden neighbours; tooltip `Show 1 hidden dependency`; clicking expands (adds `api.stripe.com:443` next to payment) and the badge disappears; `Collapse all` resets (enabled after an expansion). Hops 0: only the focus node. Hops 2: adds `email-worker` (via `kafka/orders`). Max visible 3: `checkout-service`, `kafka/orders`, `postgresql`, with a `4` badge on the focus node for hidden ones. `Max visible` and `Hops` are not in the URL.
- Contextual canvas runs on the 24 h range and keeps range/env/kuery; layout is left-to-right like the global map.
- **Transaction detail page**: the same contextual card sits to the right of the `Failed transaction rate` chart (the old "Service map panel" text is gone).
- **Service tab `Service map`**: there is no such tab in the service tab strip (Overview, Transactions, Dependencies, Errors, Metrics, Infrastructure, Logs, Alerts, Dashboards). `/app/apm/services/<svc>/service-map` redirects to the global page with `service.name` control selected and shows all nodes connected to it (all 11 for checkout).
- **`Show in service map`** (transaction `Investigate` menu, section `Service map`, text `View service map filtered by this trace.`): navigates to `/app/apm/service-map?comparisonEnabled=false&environment=ENVIRONMENT_ALL&kuery=trace.id : "<id>"&rangeFrom=<trace range>&rangeTo=...&serviceGroup=&offset=1d`; the KQL box shows `trace.id : "15a20027bbbfb6fca47298757f5ab7de"` and the map shows the trace's graph (11 nodes for that trace, 6 services). Range is the page's range (30 min in the test).
- **Service group map**: group page (`/app/apm/services?serviceGroup=<id>`) has tabs `Inventory`, `Service map`; breadcrumb `Service inventory > Service groups > <name> > Service map`; title is the group name, button `Edit group`. URL `/app/apm/service-map?serviceGroup=<id>&...`. For a group of 3 services (checkout, payment, frontend) the map shows all 11 nodes (group members plus everything they call and are called by; non-members are not dimmed).

**Rules to implement**

1. Contextual map = focus service + neighbours up to `Hops` (both directions), capped at `Max visible`; hidden neighbours are a numbered badge that expands per node.
2. `Explore in Service map` and `View in Service map` carry the focus service as a `service.name` control selection.
3. A service group map filters the sampled traces to the group's services and shows the whole connected graph.

### APM-LIC-06 Latency correlations

Supersedes: transactions-traces/SPEC.md:151 (APM-CORR-01 "Not observed" bullet and the license bullet at :150); waterfall-errors/SPEC.md:121; transactions-traces/SPEC.md:219 (limitations line)

- Tab `Latency correlations` (no URL param; selecting it triggers the run, the page scrolls to the tab). Layout: `Latency distribution` header with `?` info, `N total transactions` (`1602 total transactions` for POST /api/checkout, 24 h range), links `Open in Discover` and `Help`; log-scale area chart (Y `Transactions` 1/10/100, X latency `200 ms ... 10 s`), vertical `95p` line; legend `All transactions` + the selected correlation (`transaction.result:HTTP 5xx`). Then `Correlations` with progress bar and `Progress: 40%` text, a `Cancel` link while running, `Refresh` once finished (100%). Cancel button existed at 40%; not clicked.
- Run: ~1.5 s to 40%, ~6.7-7.7 s to 100% (24 h range, 1.6 k transactions; failed variant 6.3 s). Request sequence: `POST /internal/apm/latency/overall_distribution/transactions` (`percentileThreshold:95`, `chartType: transactionLatency` then `latencyCorrelations`), `GET /internal/apm/correlations/field_candidates/transactions`, 6x `POST .../field_value_pairs/transactions` (fieldCandidates in chunks), 12 x `POST .../significant_correlations/transactions` (`durationMin 115648`, `durationMax 20100270` = the tail above the 95p, with `fieldValuePairs`). Body always carries `serviceName, transactionName, transactionType, kuery, environment, start, end`.
- Table: caption `Correlations`, columns `Correlation` (with `?` tooltip), `Impact`, `Field name` (with a magnifier icon button `Show top 10 field values for <field>`), `Field value`, `Filter` (two icon buttons `Filter` (+) and `Exclude` (-)); rows per page 10 (`Rows per page: 10`), pagination `1 2`. Sortable: `Correlation` (default, descending), `Impact`, `Field name`, `Field value`. Impact labels: `High`, `Medium`, `Low`, `Very low` (pink / orange-grey / grey badges).
- Result for `checkout-service` `POST /api/checkout`, 24 h: `transaction.result HTTP 5xx` 0.85 High; `event.outcome failure` 0.85 High; then 0.31 Low rows for `container.id` (hex of `checkout-7d9f4-x5v7w`), `cloud.region eu-west-1`, `service.node.name checkout-7d9f4-x5v7w`, `kubernetes.pod.name checkout-7d9f4-x5v7w`, `host.hostname node-eu-1`, `host.name node-eu-1`, `kubernetes.node.name node-eu-1`, `url.full http://node-eu-1/api/checkout`, page 2: `url.domain node-eu-1` (11 rows). With `not transaction.result:"HTTP 5xx"` in KQL: 9 rows at 0.76 **High**: `container.id`, `cloud.region eu-west-1`, pod, node, host, `url.full`, `url.domain`. With `now-7d`: 0.81 `transaction.result`, `event.outcome`, then 0.34 Low group.
- **Expected signals**: `service.version` 2.2.0 did **not** appear for checkout in any range tested (24 h, 6 h post-rollout, 7 d): the +110 ms DB regression does not push transactions past the 95th percentile; the HTTP 5xx failures and the slow `eu-west-1` pod (`node-eu-1`, `checkout-7d9f4-x5v7w`) dominate. `cloud.region eu-west-1` is found for checkout. For `payment-service` `POST /api/charge` the default run returns only `transaction.result HTTP 5xx` 0.44 Medium; with `not transaction.result:"HTTP 5xx"`: one row `cloud.region eu-west-1` 0.06 **Very low** (so the signal is weak). Correlations are computed only against the >95p tail, not against a before/after comparison.
- Row **hover** replaces the chart overlay: the second legend entry becomes `cloud.region:eu-west-1` (light-blue overlay histogram on the same axes); moving off the row restores the top row's overlay (`transaction.result:HTTP 5xx` is shown by default). Hover is the selection mechanism (no click selection).
- `Show top 10 field values for cloud.region` popover: title = field name, `Top values`, rows value + percent (`checkout-7d9f4-x5v7w 30.3%`, `checkout-stg-0 9.1%`; every value listed twice in the build, likely a display bug), footer `Calculated from 1,602 records.`
- `Filter` (+) adds `<field>:"<value>"` to the KQL and navigates (`kuery=cloud.region:"eu-west-1"`), the tab resets to `Trace samples` and a new trace sample is picked; `Exclude` (-) adds `not cloud.region:"eu-west-1"`.
- `Help` popover: title `Latency correlations`, 5 paragraphs (`Correlations help you discover which attributes are contributing to increased transaction response times or latency.`, `The latency distribution chart visualizes the overall latency ... When you hover over attributes in the table, their latency distribution is added to the chart.`, `The table is sorted by correlation coefficients that range from 0 to 1. Attributes with higher correlation values are more likely to contribute to high latency transactions.`, `This analysis performs statistical searches across a large number of attributes. For large time ranges and services with high transaction throughput, this might take some time. Reduce the time range to improve performance.`, `You can also add or remove filters to affect the queries in the APM app.`).
- Empty/insufficient data: no transactions (`now-15m`, or KQL with no match): chart `No data to display`, progress `100`, `Refresh`, and `No significant correlations` / `Correlations are only identified if they have significant impact.` / `Try selecting another time range or removing any added filters.` Wrong transaction name gives the same.
- No `fields` popover other than the per-row field-values popover was found; no settings control.

**Rules to implement**

1. Take the latency threshold at the 95th percentile of the overall distribution, then compare each candidate field value's distribution inside the tail against the overall one and rank by correlation (0..1); impact bands: High, Medium, Low, Very low.
2. Candidate fields are every keyword field on the transaction docs (about 60); run in chunks with a progress bar and a cancel.
3. `+`/`-` push KQL filters and reset the tab; hover only overlays a histogram.

### APM-LIC-07 Failed transaction correlations

Supersedes: transactions-traces/SPEC.md:150-151 (failed variant); waterfall-errors/SPEC.md:121

- Tab `Failed transaction correlations`: header `Failed transactions latency distribution`, `1602 total transactions`, `Open in Discover`, `Help`; legend `All transactions` + `Failed transactions` + selected correlation overlay (`transaction.result:HTTP 5xx`); toggle `Advanced statistics`; `Correlations` heading, `Progress: 100%`, `Refresh`.
- Columns: `Score` (formatted 1.00), `Impact` (`High`), `Field name`, `Field value`, `Filter` (the same +/-). With `Advanced statistics` on, extra columns `p-value`, `Failure %`, `Success %`. checkout `POST /api/checkout`: one row, `transaction.result HTTP 5xx`, score 1.00, High (Showing 1 of 1 data rows). Service `GET /api/orders/{id}` (no failures): chart `1455 total transactions`, `No significant correlations` panel (same texts as LIC-06). 15 min range: `No data to display` + same panel. Run time 6.3 s.
- Not observed: a row for `service.version`, `cloud.region` or `kubernetes.pod.name` against failures; failures in the fixture are plain `HTTP 5xx` results.

**Rules to implement**

1. Score is normalised p-value-based; sort default descending by score.
2. `Advanced statistics` is a client-side column toggle.

### APM-LIC-08 Annotations

Supersedes: service-overview/SPEC.md:230-234 (stored annotations rows and "Not observed"), service-overview/SPEC.md:101 ("No annotations"); waterfall-errors/SPEC.md:122

- **Derived deployment annotations (`service.version` change) are not produced** (Kibana build observation; Observe still derives them, see the reconciliation note under APM-ANN-01): for `checkout-service` (2.1.0 -> 2.2.0 at 2026-12-14T02:04Z, the data's actual rollout time, not "6 h before now") and `frontend` (1.4.0 -> 1.5.0 at 2026-12-13T02:04Z) `GET /api/apm/services/{svc}/annotation/search?start&end&environment=ENVIRONMENT_ALL|production|staging` returns `{"annotations":[]}` for ranges containing the rollout, so no marker is drawn.
- Stored annotation: `POST /api/apm/services/checkout-service/annotation` (headers `kbn-xsrf`) with `{"@timestamp":"2026-12-14T07:00:00.000Z","service":{"version":"spec-test-9.9.9"},"message":"spec- test annotation","tags":["spec"]}` -> 200 `{_id,_index:"observability-annotations",_source:{message,"@timestamp",service:{version,name:"checkout-service"},tags:["apm","spec"],annotation:{type:"deployment",title:<message or version>},event:{created}}}`. Without `message` the `title` and `message` are the version string. Invalid timestamp -> 400 `Invalid ISO date string`.
- `GET .../annotation/search` then returns `{"annotations":[{"type":"version","id":"<_id>","@timestamp":<epoch ms>,"text":"<message>"}]}`; scoped to the service (payment-service gets none); environment filter is strict: an annotation created with `service.environment:"staging"` appears for `staging` and `ENVIRONMENT_ALL` only; one without environment appears only for `ENVIRONMENT_ALL`.
- Rendering: the UI calls `/api/apm/services/<svc>/annotation/search?environment&start&end` on the overview and transactions pages. A **filled teal circle** (about 8 px, `echAnnotation__marker`) sits at the top of the plot at the annotation's x (07:00 UTC at x about 595 of the Latency chart). Overview: only the `Latency` chart shows it (Throughput and Failed rate do not); service Transactions tab: `Latency` and `Failed transaction rate` charts; Errors, Metrics, Dependencies: none. Hover tooltip: `Dec 14, 2026, 07:00:00.000 (UTC0)` then the annotation text (`spec- test annotation`) as two lines.
- Delete: `DELETE /api/observability/annotation/<id>` -> 200 (the APM-prefixed delete route is 404). Both test annotations were deleted.

**Rules to implement**

1. Annotations are rows in `observability-annotations` (`service.name`, `service.version`, `service.environment`, `@timestamp`, `message`, `tags`, `annotation.type=deployment`); search by service, time range and environment (strict equality unless `ENVIRONMENT_ALL`).
2. Draw a dot at the top of the time series and show time + text on hover.
3. Do not synthesise annotations from version changes (Kibana 9.6 does not).

### APM-LIC-09 Settings > Custom links (create, edit, delete)

Supersedes: global-inventory/SPEC.md:203-204 (APM-GLOBAL-16)

- Empty state (licence ok): `Custom Links` / `These links will be shown in the Actions context menu in selected areas of the app, e.g. by the transactions detail.` / `No links found.` / `Let's change that! You can add custom links to the Actions menu by the transaction details for each service. Create a helpful link to your company's support portal or open a bug report. Need more ideas? Check out docs` and button `Create custom link` (top-right).
- Flyout `Create link`: intro `Links will be available in the context of transaction details throughout the APM app. You can create an unlimited number of links. You can refer to dynamic variables by using any of the transaction metadata to fill in your URLs. More information, including examples, are available in the documentation.`; section `Link`: `Label` (Required, placeholder `e.g. Support tickets`, help `This is the label shown in the actions context menu. Keep it as short as possible.`), `URL` (Required, placeholder `e.g. https://www.elastic.co/`, help `Add field name variables to your URL to apply values e.g. {{trace.id}}. Learn more in the docs.`); section `Filters` (`Use the filter options to scope them to only appear for specific services.`): rows of a `Field` select (`Select field...`, `service.name`, `service.environment`, `transaction.type`, `transaction.name`) + a combo box `Select a value` (free text, options load from the data; typing and Enter sets it) + `Remove filter` button; `Add another filter` (enabled only when the last filter has a value; one row per field; at most 4 rows); section `Preview`: label and URL rendered against a **sample transaction** that matches the filters (random one when no filters; the first match of `service.name: checkout-service` after setting it): `spec-trace link` with `https://example.test/t?trace=<id>&svc=checkout-service&txn=GET%20%2Fapi%2Forders%2F%7Bid%7D&host=node-eu-1&bad=` (values are URL-encoded; an unknown variable `{{nope.field}}` renders empty); a note `Test your link with values from an example transaction document based on the filters above.` Footer: `Close`, `Save` (disabled until label and URL are non-empty). Edit flyout is the same plus a `Delete` button.
- Requests: `GET /internal/apm/settings/custom_links` (list), `GET /internal/apm/settings/custom_links/transaction?service.name=...` (preview sample), `POST /internal/apm/settings/custom_links {label,url,filters:[{key,value}]}`, `PUT .../<id>`, `DELETE .../<id>`. The API accepts an empty `label`; the UI does not.
- List: table `Name`, `URL`, `Last updated` (default sort descending, relative time `a few seconds ago`), `Edit` button per row, `Rows per page: 25`. Toasts: `Link saved!`, `Deleted custom link.`
- Four test links created and deleted (list ends `{"customLinks":[]}`).

**Rules to implement**

1. Store `{label, url, filters[{key,value}], @timestamp}`; fields allowed in filters: `service.name`, `service.environment`, `transaction.type`, `transaction.name`.
2. URL templating `{{field}}` takes the transaction doc value (dots as path), URL-encodes it, unknown field -> empty string.

### APM-LIC-10 Custom links in the Investigate menu

Supersedes: global-inventory/SPEC.md:203 ("shown in the Actions context menu in selected areas")

- Transaction detail `Investigate` menu gets a section `Custom Links` after `Service map`: heading `Custom Links`, a gear icon (links to `/app/apm/settings/custom-links`) and `Create` (opens the create flyout **pre-filled** with filters `service.name`, `service.environment`, `transaction.name`, `transaction.type` of the open transaction), caption `Links will open in a new window.`, then each link: text with an external-link icon, `<a target="_blank" rel="noopener noreferrer" href=<filled URL>>` (e.g. `https://example.test/t?trace=a2edaf18...&svc=checkout-service&txn=POST%20%2Fapi%2Fcheckout&host=node-a&bad=`). Filter scoping works: a link with filter `service.name=checkout-service` shows for checkout and not for payment-service.
- More than 3 links: shows 3, then text `Show all` (inline expand, becomes `Show fewer`); order: newest first.
- The menu is tall; at 1000 px height the panel overflows and its bottom is clipped by the viewport (scroll inside the popover).
- Where else: only transaction detail (the trace sample `Investigate` menu) was seen; error detail and span flyouts not checked.

**Rules to implement**

1. Resolve links against the open transaction document, filtered by the link's filters; open with `noopener noreferrer`.
2. Show the first 3 links, expand inline.

### APM-LIC-11 Logs tab: Log Patterns

Supersedes: signals-alerts/SPEC.md:13 (Callout row) and :47 (`Log Patterns` popover row)

- The licence callout `Unlock advanced log insights` and `Start free trial` are gone. The old `Log Patterns` popover button is now a dropdown button showing the current mode: `Log Events` (default, the existing grid) / `Log Patterns`; the dropdown lists `Log Events` and `Log Patterns` (`Open logs in Discover` stays beside it). The mode is not in the URL (`#/` hash only).
- Log Patterns view (24 h range, checkout-service logs, 3,382 docs matching): a data grid with `Columns 5`, `Sort fields 1`, keyboard shortcuts, display options, full-screen; columns `Pattern` (monospace, tokens separated by `*`), `Events` (count, right aligned), `Change type` (pill: `Spike`, `Other`), `Change at` (timestamp, default sort descending), `Timeline` (mini bar chart per row, `Chart type: bar chart`). Rows: `*order*placed*` 1,481 Spike 2026-12-14 07:00:00; `*HikariPool*Connection*is*not*available*request*timed*out*after*` 15 Spike 06:00; `*checkout*failed*could*not*save*order*` 7 Spike 06:00; `*checkout*declined*by*payment*provider*` 72 Other; `*checkout*failed*payment*provider*unavailable*` 26 Other; `*checkout*failed*inventory*unavailable*` 16 Other. Computed with ES|QL/categorize (no ML job); `/internal/ml/ml_capabilities` is called and returns 200.
- Expand arrow (first column) opens a modal flyout `Category details` showing the pattern, `Open logs in Discover`, and a log grid of matching documents (`3,382 documents`, columns `@timestamp`, `Summary`); the count differs from the table row (1,481), so the flyout does not use the service filter or the same query.
- Typing a KQL in the logs search box and pressing Enter (`declined`) did not change the patterns list in the test and left `kuery=` empty in the URL; not conclusive.
- `Logs Categories` / `Logs Anomalies` apps in the side nav and the ML app (`/app/ml`: `This app doesn't exist, or you don't have permission to access it.`) stay unavailable because ML is disabled.

**Rules to implement**

1. Category = text categorisation of `message` over the filtered logs: count, first change point (`Spike`/`Other`) and a per-bucket timeline.
2. Details flyout = log grid restricted to that category.

### APM-LIC-12 Other licence-gated items re-checked

Supersedes: global-inventory/SPEC.md:124 and :261; service-overview/SPEC.md:58; signals-alerts/SPEC.md:112

- `Health` column in the service inventory: still absent (columns `Name`, `Environment`, `Latency (avg.)`, `Throughput`, `Failed transaction rate`, `Actions`). Reason: ML is disabled in ES (`xpack.ml.enabled=false`), not the licence. `Not observed:` ML anomaly badges, anomaly ring colours on map nodes (legend only), `Anomaly severity` options are all `0` except `Unknown 6`.
- Settings tabs: `General settings`, `Agent configuration`, `Agent explorer`, `Agent keys`, `Custom links`, `Indices`, `Schema` (no `Anomaly detection` tab). `/app/apm/settings/anomaly-detection` direct URL shows `You must have "read" privileges to Machine Learning and APM in order to view Anomaly Detection jobs`. `Not observed:` job creation, APM Anomaly rule evaluation.
- Service tab strip with the trial: unchanged (no `Service map`, `Profiling`, `Testing` tab); service map on the service page is the overview card (LIC-05).
- `Service map` header badges (alerts, SLOs): no alerts or SLOs exist so badges never appear.
- Browser note: a `Your data is not secure` toast (security disabled) appears bottom-right on every page and can cover the lower-right controls (e.g. `Save`); dismiss it before clicking.

### APM-LIC-LAYOUT Responsive behaviour

| Width x height | What changes |
| --- | --- |
| 1920x1080 | Map canvas 1639x772 px; controls panel 360 px wide, minimap 202x152 |
| 1440x860 | Canvas 1159 px wide; controls panel overlaps the left graph area (fit view accounts for it) |
| 1280x720 | Canvas 999x412 px; no layout change |
| 1024x768 | Side nav still visible; canvas 743x380 px starting at y=364 (filter row wraps to 2 lines, `Comparison` chip and controls stack) |
| 390x844 | No side nav; canvas 318x415 px at y=405; controls panel 324 px (fills the canvas width) and hides most of the graph until `Hide controls`; minimap unchanged (202x152) and covers a large part; no horizontal page scroll |
| Contextual card on overview | 600x320 at 1440; stacks under the charts at narrower widths (not measured) |
| Correlations table | fixed columns, `Field value` wraps long hex values over two lines (container.id) |

### APM-LIC-PERF Timings

| View | Warm (ms) |
| --- | --- |
| Global map, first node visible (3 runs) | 3648 / 3441 / 3493 (median 3493); first cold load 9195 |
| Overview card map first node | 10172 (single cold run) |
| Latency correlations 0 -> 100% | 6726 / 7695 / 7716 (24 h range, 1602 tx) |
| Failed correlations 0 -> 100% | 6267 |
| `GET /internal/apm/service-map` API | 619 ms |
| Log patterns first rows | within 8 s of the click |

### Data / query notes

- Service map: sampled traces; exit spans (`span.destination.service.resource`, `span.type`, `span.subtype`, `agent.name`, `service.name`, `service.environment`) joined to child transactions via `parent.id`; services from `service.name` + `agent.name` (rollups else raw); destination stats from `metrics-apm.service_destination.*` (0 docs here, so popovers are empty); anomalies from ML jobs (none).
- Latency correlations: percentile (95) of `transaction.duration.us`; tail `durationMin`..`durationMax`; per-candidate field/value significance (Kolmogorov-Smirnov-like correlation) over about 60 keyword fields of transaction docs (e.g. `cloud.region`, `service.node.name`, `kubernetes.pod.name`, `transaction.result`, `url.full`); popover top values = terms agg over the same filters.
- Failed correlations: same candidates, split by `event.outcome` failure vs success, score from p-value, optional `Failure %`/`Success %`.
- Annotations: index `observability-annotations` (`service.name`, `service.version`, `service.environment`, `@timestamp`, `message`, `tags`, `annotation.type`).
- Custom links: saved object list via `/internal/apm/settings/custom_links`; preview via a sample transaction doc filtered by the link's filters.
- Log patterns: categorisation of `message` over `logs*` filtered by service/environment/time; counts, first change point, per-bucket histogram.

### Patch list

| Existing spec location | Replace with |
| --- | --- |
| dependencies-map/SPEC.md:43-44 (page layout rows) | Body shows the canvas with top-left panel (icon strip + find + filters + presentation), top-right `Copy to dashboard`, minimap; paywall only without a licence (LIC page layout). |
| dependencies-map/SPEC.md:120-127 (DEPMAP-07) | Mark as "Basic licence only". Pointer to LIC-01 and LIC-04 for the licensed map and filters. |
| dependencies-map/SPEC.md:129 (DEPMAP-08 "Not observed: needs Platinum") | Replace with "Observed with trial: see APM-LIC-01; sampling and aggregation steps below are still from source". |
| dependencies-map/SPEC.md:147 (DEPMAP-09 "Not observed ... From UI strings") | Replace with "Observed: see APM-LIC-02 (popovers), LIC-03 (controls, legend), LIC-04 (filters)". Correct `Filters`: no `Cloud availability zone` option, `Alert status` etc. have counts; service click opens a flyout, not a popover; `Explore traces` and `Dependency Details` confirmed; `View in Service map`/`Missing connections?` not found. |
| dependencies-map/SPEC.md:164 (DEPMAP-10) | Replace with APM-LIC-05 (overview card has `Max visible`/`Hops`/`Collapse all`, `Explore in Service map`; transaction detail has the contextual map). |
| dependencies-map/SPEC.md:189 (last Data/query bullet) | Delete "Not observed: Service map canvas..."; add LIC-01 numbers (11 nodes, 14 edges). |
| global-inventory/SPEC.md:203-204 (GLOBAL-16 custom links) | Replace "Not observed" with APM-LIC-09 (full create/edit/delete flow) and LIC-10. |
| global-inventory/SPEC.md:217 (service-map page callout) | Replace with "Trial: full map, see APM-LIC-01". |
| global-inventory/SPEC.md:124, :261 | `Health` column absent because ML is disabled (not licence); Platinum items (map, correlations, annotations) and Gold custom links are now observed; see LIC-12. |
| service-overview/SPEC.md:58 | Tab strip unchanged on trial (no Service map tab); `/services/<s>/service-map` redirects to the global map. |
| service-overview/SPEC.md:101 ("No annotations") | Stored annotations appear on the `Latency` chart only (LIC-08). |
| service-overview/SPEC.md:105-106 (OVR-07) | Replace with the `Service map` card of APM-LIC-05. |
| service-overview/SPEC.md:230-234 (annotation API rows and "No test annotation created") | POST works (200) and returns the `observability-annotations` doc; search returns `type:"version"` rows; delete via `DELETE /api/observability/annotation/<id>`; no derived annotations (LIC-08). |
| transactions-traces/SPEC.md:104 (TXN-06 Service map panel) | Replace with the contextual map card right of the failed-rate chart (LIC-05). |
| transactions-traces/SPEC.md:150-151 (CORR-01) | Replace with APM-LIC-06 and LIC-07 (full tabs, tables, overlays, Help popover, empty states). Note `service.version` is not a correlated field. |
| transactions-traces/SPEC.md:219 (limitations) | Remove "Correlations UI and Service map panel: basic license". |
| waterfall-errors/SPEC.md:114 (`Show in service map` row) | Replace "licence-gated: Not observed" with the resulting map (LIC-05): filtered trace map, 11 nodes for a full trace. |
| waterfall-errors/SPEC.md:120-122 (WATERFALL-07) | Replace the three bullets with: map card (LIC-05), correlation tabs (LIC-06/07), annotations (LIC-08: stored only, no deployment annotations from version). |
| waterfall-errors/SPEC.md:11 (Charts row) | `Service map` is the contextual map card, not a licence callout. |
| signals-alerts/SPEC.md:13, :47 (Logs callout and `Log Patterns` popover) | Callout removed; the button is a `Log Events`/`Log Patterns` dropdown; patterns grid described in APM-LIC-11. |
| signals-alerts/SPEC.md:112 (APM Anomaly rule) | Unchanged: still needs ML (disabled); add LIC-12. |
