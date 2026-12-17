## Feature specs — Service page shell, Service overview and deployment annotations

Kibana 9.6.0 (basic licence, security off). The service page is a header (name, metadata badges, actions), a 9-tab bar and a tab body. The Overview tab is a toolbar (KQL bar, date range, Transaction type, Environment, Comparison) above a fixed 4-row panel grid: three time-series charts (Latency, Throughput, Failed transaction rate), the Service map slot beside the Transactions table, then Errors, Dependencies, an "Instances latency distribution" bubble chart and the "Top N instances" table. All panels share one URL state (range, comparison offset, transaction type, aggregation, `kuery`, environment). Deployment annotations are derived (not stored) and are drawn on the Latency chart only. The explicit annotation API is licence-gated and returned 403 here. Probed on `checkout-service` (java), `frontend` (nodejs) and `email-worker` (java Kafka consumer, type `messaging`). Not present on this Overview: the "Time spent by span type" chart (not rendered for any of the three services).

**Fixture caveats that change what Kibana shows (observed in ES):** `metrics-apm.*.1m` rollups only start at 2026-12-13T12:21Z (history before that has raw traces but no rollups, so Overview charts are empty before then). `checkout-service` 2.2.0 first appears in the rollups at 08:06Z today (raw traces: 02:04Z), `frontend` rollups contain only 1.5.0. Annotation positions below follow the rollups, not the real rollout times.

**Page layout (service page, 1440×860 default)**

| Region | Contents |
| --- | --- |
| Breadcrumbs | `Observability › APM › Service inventory › <service> › Overview` (Service inventory link keeps range/env/comparison/type params) |
| Header left | `←` ("Back to Service inventory") · H1 service name · agent badge (language icon) · `OpenTelemetry` badge · `+2` overflow badge (Kubernetes, aws) |
| Header right | `Alerts` menu · `SLOs` menu · `Add data` · `⋮` (More) |
| Tab bar | Overview · Transactions · Dependencies · Errors · Metrics · Infrastructure · Logs · Alerts · Dashboards (⚗ technical-preview icon) |
| Overview toolbar | `No SLOs` badge · KQL bar (placeholder `Search transactions, errors and metrics (E.g. transaction.duration.us > 300000 AND http.response.status_code >= 400)`) · date range picker + `Previous` / `Zoom out` / `Next` · `Refresh` · row 2: `Transaction type` select · `Environment` select · `Comparison` checkbox + select |
| SLO callout | Dismissible info callout `You don't have any SLOs set up for this service yet` / `Define SLOs to start tracking reliability and performance over time.` · `Create SLO` · `View documentation` |
| Row 1 | Latency · Throughput · Failed transaction rate (3 equal cards, each with ⌖ "Open traces in Discover" button) |
| Row 2 | Service map card (left, ~30%) · Transactions table (right, ~70%) |
| Row 3 | Errors table (full width) |
| Row 4 | Dependencies table (full width) |
| Row 5 | `Instances latency distribution` bubble chart (full width) |
| Row 6 | `Top N instances` table (full width) |

### APM-OVR-01 Header and breadcrumbs

- H1 = `service.name`. `←` links to `/app/apm/services?...` carrying `comparisonEnabled, environment, kuery, latencyAggregationType, offset, rangeFrom, rangeTo, serviceGroup, transactionType`.
- Badges come from `GET /internal/apm/services/{svc}/metadata/icons` → `{agentName: "opentelemetry/java", containerType: "Kubernetes", cloudProvider: "aws"}`. First badge = language icon (java / nodejs / go ...), second = OpenTelemetry icon, then container, then cloud; when more than 2 badges the rest collapse into `+N` ("Show 2 more badges"). Always `+2` for these services (all have Kubernetes + aws).
- Badge popovers (click; Esc closes; hover shows tooltip with the badge name):

| Badge | Popover title | Rows |
| --- | --- | --- |
| Language icon (`popover_Service`) | `Service` | `Service version` (current: `2.2.0`, `1.5.0`, `0.9.2`) · `Runtime name & version` (`OpenJDK Runtime Environment` / `nodejs` / `go`) · `Framework name` (`shop-gen`, from the OTel scope name) · `Agent name & version` (`opentelemetry/java 1.38.0`) |
| `OpenTelemetry` | `OpenTelemetry` | `Language` (`java`) · `OTel SDK version` (`1.38.0`) |
| Kubernetes (in `+2`) | `Kubernetes` | `Namespaces` (`shop`, `shop-staging`) · `Total number of instances` (`4`) |
| aws (in `+2`) | `aws` | title only, no rows (no cloud region / availability zone shown) |

- `Alerts` menu: `Create threshold rule`, `Create error count rule` (both open a rule flyout, no href), `Manage rules` → `/app/observability/alerting/rules/classic`.
- `SLOs` menu: `Create APM latency SLO`, `Create APM availability SLO` (flyouts), `Manage SLOs` → `/app/r?l=SLO_LIST_LOCATOR...`.
- `Add data` → `/app/observabilityOnboarding/?category=application`.
- `⋮` (More) → `Storage explorer` (`/app/apm/storage-explorer?rangeFrom&rangeTo&comparisonEnabled`), `Settings` (`/app/apm/settings?...`).
- `No SLOs` badge: tooltip `No SLOs are defined for this service. Click to create a new SLO.` (click opens the SLO create flyout; URL unchanged).
- Version shown in the popover is the latest `service.version` in the range-independent agent lookup (`/services/{svc}/agent`).

### APM-OVR-02 Tab bar

| Tab | Route | Notes |
| --- | --- | --- |
| Overview | `/app/apm/services/{svc}/overview` | |
| Transactions | `.../transactions` | |
| Dependencies | `.../dependencies` | |
| Errors | `.../errors` | |
| Metrics | `.../metrics` (also `.../metrics/{serviceNode}`) | present for java, nodejs, go, python, dotnet alike |
| Infrastructure | `.../infrastructure` | |
| Logs | `.../logs` | |
| Alerts | `.../alerts` | |
| Dashboards | `.../dashboards` | technical-preview ⚗ icon |

- The tab set is identical for `frontend` (nodejs), `checkout-service` (java), `email-worker` (Kafka consumer), `payment-service` (go), and the other services. No Service map tab and no Profiling / Testing tabs on this licence. Tab links keep the shared URL params.
- Not observed: Hover text on the ⚗ icon (no tooltip appeared on hover of the `Dashboards` tab).

### APM-OVR-03 Toolbar: KQL, time range, Transaction type, Environment, Comparison

| Control | Behaviour | URL key |
| --- | --- | --- |
| KQL bar | Autocomplete lists fields (`transaction.n` → `transaction.name`, `transaction.name.text`). Enter applies. While focused the date picker collapses to a compact button (`1d`) and the KQL bar widens. | `kuery` (raw text, e.g. `transaction.name : "POST /api/cart"`) |
| Date picker | New EUI range picker. Presets: Today `td`, Yesterday `yd`, Last 1 minute, 15 minutes, 30 minutes, 1 hour, 3 hours, 12 hours, 24 hours, 3 days, 7 days, 30 days, 90 days, 1 year, This week/month/year (also "until now"), Recent, Calendar, Custom range, timezone `GMT+00:00 – UTC`. Label shows e.g. `Last 7 days (rounded)`. | `rangeFrom`, `rangeTo` (`now-24h` / `now`) |
| `Previous` / `Next` | Shift by the current width: 24h → `2026-12-12T08:53:38Z..2026-12-13T08:53:38Z` (absolute ISO). | `rangeFrom/To` become ISO |
| `Zoom out` | Widens ×1.5 centred (24h → 36h: 02:53 → 14:53 next day). | ISO |
| `Refresh` | Re-runs all requests. | none |
| Transaction type | `<select>`; options come from `/services/{svc}/transaction_types`. Only one value in this fixture: `request` (frontend, checkout, payment...), `messaging` (email-worker). While loading or none in range: disabled, text `No transaction type available`. No `unknown` type exists in the data. | `transactionType` (always written on first load) |
| Environment | Combo with `All`, `production`, `staging`. Staging shows `Top 1 instance`. | `environment` (`ENVIRONMENT_ALL` default; absent until first change) |
| Comparison checkbox | Default on. Off disables the select and removes the comparison series and legend entries (`Day before`). | `comparisonEnabled=true|false` |
| Comparison select | `Day before` (`1d`), `Week before` (`1w`). Legend label becomes `Week before`. | `offset` |

Rules to implement:
1. On first load the URL is rewritten with `comparisonEnabled=true`, `offset=1d` and `transactionType=<first type>`.
2. When the range exceeds 24 h the comparison offset auto-switches `1d → 1w` (observed on 7 d and after Zoom out). Select options stay Day/Week.
3. The Transaction type select is disabled and empty until `transaction_types` returns; the panels below it are not rendered until then (see APM-OVR-13).
4. A KQL string the parser rejects is not applied: URL and data stay as before (typing `transaction.name : (` auto-closes to `()` and Enter did nothing). No error toast seen.
5. Time-range and KQL changes push history entries; every table and chart refetches.

### APM-OVR-04 Latency chart

- Title `Latency`; `Metric` select (`apmLatencyChartSelect`): `Average` (`avg`), `95th percentile` (`p95`), `99th percentile` (`p99`). Default `avg`. Chart a11y label `Chart type: Mixed chart: line and area chart`.
- Switching writes `latencyAggregationType` and refetches latency chart, Transactions table, Instances table and their detailed statistics. The tables' column header follows: `Latency (95th)` / `Latency (99th)` / `Latency (avg.)`. Dependencies keeps `Latency (avg.)`.
- Y axis unit ms (`400 ms`, `1,000 ms`). X axis ticks show time (`12:00`) with the date below the first tick (`December 13, 2026`); 7 d range ticks show day numbers (`8th`, `9th`).
- Legend (bottom): series name (`Average`) + comparison (`Day before` / `Week before`). Click toggles series visibility (`echLegendItem--hidden`); no popover.
- Tooltip (follow-cursor, synchronised across Latency, Throughput and Failed transaction rate: all three share one crosshair; hover on one shows the time and the Average, Throughput, Failed transaction rate rows). Format: `08:46:00` / `Average` / `166 ms`; `Throughput` / `12 tpm`; `Failed transaction rate (avg.)` / `0%`. Last bucket shows `The selected time range does not include this entire bucket. It might contain partial data.` above the time. With comparison on, a second row for the comparison series appears when a comparison bucket exists.
- Comparison overlay: lighter, dashed line of the same colour (`Day before`).
- Brush: drag horizontally on the Latency chart (also Throughput/Failed) → selection band, release sets the global range to absolute ISO (`rangeFrom=2026-12-13T17:56:12.413Z&rangeTo=2026-12-13T22:07:47.586Z`) and appends `kuery=`; the whole page refetches. Snaps to bucket edges.
- ⌖ button (`apmLatencyChartOpenInDiscover`): tooltip `Open traces in Discover`; opens Discover (same tab) in ES|QL mode with the current range:
  `FROM traces-apm*, apm-*, traces-*.otel-*  | WHERE service.name == "<svc>" | WHERE transaction.type == "<type>" | SORT @timestamp DESC`, columns `@timestamp, service.name, transaction.name, span.name, transaction.duration.us, span.duration.us, event.outcome`. Throughput and Failed transaction rate buttons produce the identical query (no `event.outcome` filter).
- Empty: `No data to display`.

### APM-OVR-05 Throughput chart

- Title `Throughput` with ? tooltip `Throughput is measured in transactions per minute (tpm).`; legend `Throughput` + comparison; Y ticks `0 tpm`, `2.0 tpm`, `10 tpm`, `8.0 tpm`; tooltip `Throughput / 22 tpm` (email-worker at 15 m). No annotations. ⌖ as above.

### APM-OVR-06 Failed transaction rate chart

- Title `Failed transaction rate` with ? tooltip `The percentage of failed transactions for the selected service. HTTP server transactions with a 4xx status code (client error) aren't considered failures because the caller, not the server, caused the failure.`; legend `Failed transaction rate (avg.)` + comparison; Y fixed 0–100 % (`0%`, `50%`, `100%`); values like `0%`, `14%`, `2.7%`. No annotations.

### APM-OVR-07 Service map panel

- Card titled `Service map`, with no map. Because the licence is basic it shows `Start free 30-day trial` / `In order to access Service maps, you must be subscribed to an Elastic Platinum license. With it, you'll have the ability to visualize your entire application stack along with your APM data.` and a primary `Start trial` button (not clicked: it would change the cluster licence).
- Not observed: the licensed map (nodes, edges, popovers). Reason: needs Platinum/trial.

### APM-OVR-08 Transactions table

| Column | Content | Sort |
| --- | --- | --- |
| Name | link → `/app/apm/services/{svc}/transactions/view?transactionName=<name>&transactionType=<type>&showCriticalPath=&...shared params` | asc/desc |
| Latency (avg.) | value + sparkline (comparison dashed). Formats: `1,238 ms`, `535 ms`, `10 ms`, `9.7 ms`, `5.4 ms` | yes |
| Throughput | `0.2 tpm`, `0.9 tpm`, `< 0.1 tpm` + sparkline | yes |
| Failed transaction rate | `0%`, `2.7%`, `14%` + sparkline; ? tooltip = failed-rate text above | yes |
| Impact | horizontal bar 0–100 (value hidden), ? tooltip `The most used and slowest endpoints in your service. Calculated by multiplying latency by throughput.` No hover tooltip on the bar. | yes, default desc |
| Actions | `⋮` menu: `Open traces in Discover` · section Alerts: `Create threshold rule`, `Create error count rule`, `Manage rules` · section SLOs: `Create APM latency SLO`, `Create APM availability SLO`, `Manage SLOs` | no |

- Header: title `Transactions` + `View transactions` link (→ `/transactions?...shared params`). Search box `Search transactions by name`: client-side substring filter on the loaded rows (no new list request; only `transactions/groups/detailed_statistics` re-fetched for visible rows). No match: `No transactions found`.
- Sorting: first click on a header = ascending, second = descending; not stored in the URL. Default Impact desc. checkout rows: `POST /api/checkout`, `GET /api/orders/{id}`, `POST /api/cart`; frontend: `POST /checkout`, `GET /product/{id}`, `GET /`, `POST /cart`; email-worker (messaging): `orders process`.
- Pagination `‹ 1 ›` under the table; page size 5. Not observed: page 2 (no service has more than 5 transaction groups).
- Hover over sparklines: no tooltip observed.

Rules to implement:
1. Row set = top groups by impact for the type; impact = the group's share of the total duration of the filtered transactions, in percent (DC-OVR-04; latency × throughput is the same quantity up to a constant, and it is NOT min-max normalised). Reconciled 2026-12-17: the earlier wording "normalised to 0-100 across the rows" contradicted DC-OVR-04 and is superseded; the share formula is what Observe implements for service transactions. Dependencies and the Traces list use min-max over latency × throughput / total time (DC-SHARED).
2. Sort by Name sorts lexicographically on name.
3. Rows keep the loaded set while searching; detailed stats (sparklines) are requested for the visible page only.

### APM-OVR-09 Errors table

| Column | Content |
| --- | --- |
| Type | link (`java.sql.SQLTransientConnectionException`, `TypeError`) → `/errors?kuery=error.exception.type:"<type>" OR error.type:"<type>"&...` |
| Error message and culprit | monospace link → `/errors/{groupId}?...` (message only; OTel has no culprit) |
| Last seen | relative (`27 minutes ago`, `an hour ago`), sortable |
| Occurrences | `15 occ.` + bar sparkline; sortable, default desc |

- Header `Errors` + `View all errors` link; search `Search errors by message, type or culprit` (client-side; no request). Empty (email-worker 15 m): `No errors found`. Pagination `‹ 1 ›`.
- Data: `errors/groups/main_statistics`, `errors/unprocessed_otel`, then `POST errors/groups/detailed_statistics` for sparklines.
- Observed rows: checkout → HikariPool timeout; frontend → TypeError (`Cannot read properties of undefined (reading 'price')`); email-worker (15 m) → none.

### APM-OVR-10 Dependencies table

| Column | Content |
| --- | --- |
| Dependency | icon (go, python, java, postgres, redis) + link. Service → `/app/apm/services/{name}/overview?...`; external → `/app/apm/dependencies/overview?dependencyName=<name>&...` |
| Latency (avg.) / Throughput / Failed transaction rate | value + sparkline (comparison dashed) |
| Impact | bar, default sort desc; ? tooltips on Failed and Impact as above |

- Title `Dependencies` with ? tooltip `Downstream services and external connections to uninstrumented services`; `View dependencies` link (→ `/dependencies?...`).
- Rows: checkout → payment-service, postgresql, inventory-service, redis, email-worker; frontend → checkout-service, inventory-service, auth-service; email-worker → `api.sendgrid.com:443`. Dependency sort is alphabetical on name.
- Not filtered by the KQL bar: after a query with no results the table still showed `Showing 5 of 5 data rows` (the request carries no `kuery`).

### APM-OVR-11 Instances latency distribution and Top N instances table

- Bubble chart `Instances latency distribution`: X = throughput (`0 tpm`, `< 0.1 tpm`), Y = latency (`100 ms`...), one dot per instance, legend `Instances`. Tooltip lists overlapping instances: `3 instances` / `checkout-7d9f4-q8r1s` / `Latency` `347 ms` / `Throughput` `< 0.1 tpm` ... and the line `Click to filter by instance`. Not observed: the result of clicking a bubble.
- Table title `Top 4 instances` (`Top 1 instance`, `Top 0 instances`); columns:

| Column | Content | Default |
| --- | --- | --- |
| Node name | link → `/services/{svc}/metrics?kuery=service.node.name:"<node>"` | |
| Latency (avg.) | `229 ms` + sparkline | |
| Throughput | `< 0.1 tpm` + sparkline | sorted desc |
| Failed transaction rate | `2.2%` + sparkline | |
| CPU usage (avg.) | `13%` + area sparkline | |
| Memory usage (avg.) | `53%` + area sparkline | |
| ⋮ | instance actions | |
| ˅ | expand row | |

- Sort is server-side (`sortField`: serviceNodeName, latency, throughput, errorRate, cpuUsage, memoryUsage; asc/desc); first click asc, then desc; not in the URL. Rows: checkout `checkout-7d9f4-x5v7w`, `-q8r1s`, `-k2m4p` (production) + `checkout-stg-0`; frontend `frontend-6c8d9-abcde`, `-fghij`, `frontend-stg-0`; email-worker `email-worker-3a6f1-f2g4h`, `email-worker-stg-0`.
- Empty: `No instances found`.
- Actions ⋮ (loads `service_overview_instances/details/{node}` first, 1–4 s; the popover is blank meanwhile. Once the first attempt, clicked right after load, left an empty popover and an `Error while fetching resource` toast): `Container details` / `View logs and metrics for this container to get further details.` · `Container logs` (→ `/app/r?l=LOGS_LOCATOR...`) · `Container metrics` (→ `ASSET_DETAILS_LOCATOR`) · `Filter overview by instance` (writes `kuery=service.node.name :"<node>"`) · `Metrics` (→ `/services/{svc}/metrics/{node}?rangeFrom&rangeTo&comparisonEnabled`).
- Expand chevron (tooltip `Expand` / `Collapse`) opens a details row with accordions:

| Accordion | Fields |
| --- | --- |
| Service (open) | `service.node.name`, `service.version`, `service.runtime.name` |
| Container (closed) | `container.id` (64 hex), `host.name`, `kubernetes.pod.name`, `kubernetes.namespace` |
| Cloud (closed) | `cloud.provider` (`aws`; no region) |

  Each field has a `Filter by value` icon button → `kuery=service.node.name :"<value>"` appended to the KQL bar.

### APM-OVR-12 Filters: KQL, environment, empty and error states

| Case | Observed |
| --- | --- |
| Valid KQL (`transaction.name : "POST /api/cart"`) | charts redraw; Transactions shows 1 row; Errors `No errors found`; Instances still 4 |
| No results (`service.version : "nope"`) | charts `No data to display`; Transactions `No transactions found`; Errors `No errors found`; Instances `Top 0 instances` / `No instances found`; Dependencies unchanged |
| Invalid KQL | not applied (APM-OVR-03 rule 4) |
| Environment `staging` | tables reduce to staging instances (`Top 1 instance`), transaction type stays `request` |
| No transaction type in range | select disabled `No transaction type available`, no panels (transient on first paint) |

### APM-OVR-13 Loading behaviour

- Full reload: Kibana shell renders first; then the service header, tab bar and `No SLOs` badge (the back arrow, Alerts/SLOs buttons and date picker buttons are dimmed). The toolbar row 2 shows `Transaction type` greyed with `No transaction type available` and the whole body below stays empty (no skeleton, no spinner) until `transaction_types` returns.
- Then all panel requests start in parallel and the panels render in one pass: charts, Transactions, Instances main rows ~+0.15 s; sparklines (`detailed_statistics`) fill ~+0.3–0.6 s later. Dependencies and Errors rows appear with the first pass.
- Table loading look: rows show a grey bar-chart placeholder in each sparkline cell; the search box shows a trailing spinner; a thin blue progress line runs under the header row.
- Time-range / filter change (observed with 4 s injected latency): old data and layout stay in place (no skeleton, no dimming) on charts; legend labels update immediately (`Week before`); tables keep old rows with the spinner, progress line and placeholder sparklines until the new response; the Elastic logo in the top bar animates. Panels fill independently as each response returns.
- Instance actions menu and expanded details load on demand (spinner / blank popover).

### APM-OVR-LAYOUT Responsive behaviour

| Width | What changes |
| --- | --- |
| 1920 | left nav open (content starts x=265); 3 chart cards 541 px each; filters row 3 controls ~421 px each; Map 489 px / Transactions 1142 px |
| 1440 | 3 chart cards 381 px; Map 345 / Transactions 806; filter selects 312/235/235 |
| 1280 | 3 cards 328 px; Map 297 / Transactions 694 |
| 1200 | last width with 3 chart cards and Map beside Transactions (cards 301 px) |
| 1199-1000 | everything stacks to one column: Latency, Throughput, Failed rate, Service map, Transactions, Errors... Filter controls 312/131/159 px |
| < ~992 (900 observed) | left nav collapses (content x=57) and the page header button `⇥` shows at top-left |
| 800 | filters stack full width (1 per row); Alerts, SLOs, Add data, ⋮ still shown |
| 700-600 | `Alerts` and `SLOs` header buttons disappear (Add data and ⋮ stay) |
| 390 | only `⋮` remains in the header; breadcrumbs collapse (`...` › Overview); H1 truncates (`checkout-...`); tab bar scrolls horizontally (no arrows; internal width 733 px); tables scroll horizontally inside their card (EUI table wrapper `overflow:auto`); page content is clipped on the right (inner layout is 547 px wide, `overflow:hidden`, so the SLO callout and card edges are cut) |

Resizing while open reflowed live without a reload (same breakpoints). Not observed: where the Alerts/SLOs actions go at narrow widths (assumed into the `⋮` menu).

### APM-ANN-01 Deployment annotations (derived version markers)

> Reconciled 2026-12-17 with APM-LIC-08: the two probes disagree on whether Kibana derives markers (ANN-01 saw them on the unfiltered fixture; LIC-08 saw none on the 9.6.0 trial build). Observe implements derived markers (one per distinct `service.version` change in the range, Latency chart only; `components/useDeployments.ts`) because they are the only deployment signal the OTel data carries, and does not store annotations (D-annotation storage). Where LIC-08 says derived markers are not produced, that describes Kibana's build, not the target behaviour.

- Source: `GET /api/apm/services/{svc}/annotation/search?environment&start&end` → `{"annotations":[{"type":"version","id":"2.2.0","@timestamp":1797235560000,"text":"2.2.0"}, ...]}`. Called on Overview load with the page range and environment.
- Observed: `checkout-service`, 24 h or 7 d: `2.2.0` at 2026-12-14 08:06:00 UTC and `2.1.0` at 2026-12-13 12:21:00 UTC (with environment `production`: 2.1.0 at 14:19). `frontend`: none. `email-worker` and `payment-service`: none.
- A marker exists for each distinct `service.version` with data in the range, positioned at the earliest rolled-up document of that version (also the first version, which is not a change). If only one version has data in the range the list is empty (15 m range for checkout returned `[]`; frontend has only 1.5.0 in the rollups).
- Display: only on the `Latency` chart (not on Throughput, Failed transaction rate, or the bubble chart). A teal vertical line from the x-axis to a teal circular marker (16 px) at the top of the plot. Marker is focusable (`tabindex=0`, `role=graphics-symbol`, aria-label = version).
- Tooltip on hover (also shown on click, no navigation or flyout): two lines, `Dec 14, 2026, 08:06:00.000 (UTC0)` then `2.2.0`. Marker visibility depends on its time being inside the plotted domain; in the 7 d view the 2.2.0 marker (08:06, last partial bucket) was not drawn.
- Not observed: the annotation text for a stored annotation, and the markers on `frontend` (none returned).

### APM-ANN-02 Annotation API

| Call | Result |
| --- | --- |
| `GET /api/apm/services/{svc}/annotation/search` | works on basic licence (derived version annotations only; `type: "version"`) |
| `POST /api/apm/services/checkout-service/annotation` body `{"@timestamp":"2026-12-14T07:00:00.000Z","service":{"version":"spec-test-9.9.9"},"message":"spec- test annotation"}` | `403 Forbidden` `Annotations require at least a gold license or a trial license.` |
| `POST` with `{"bad":1}` | `400`, validation lists required `@timestamp` (string) and `service` (object); licence check is not what rejected it, so the schema is `{@timestamp, service:{version, environment?}, message?, tags?}` |

- No test annotation was created (nothing to delete). `Not observed:` stored (custom) annotations: how they look/what text they show, because the POST is blocked by the licence.

### APM-OVR-PERF Timings

Warm, Chromium headless, full page reload, range 24 h, median of 3 (ms from navigation commit; reload cost of the Kibana bundle included).

| Service | Header (H1) visible | First instances row rendered | Slowest request |
| --- | --- | --- | --- |
| checkout-service | 1390 | 2030 | `service_overview_instances/main_statistics` 345 ms; `detailed_statistics` 150-250 ms |
| frontend | 1280 | 1770 | all < 260 ms |
| email-worker | 1070 | 1550 | all < 150 ms |

Request waterfall (checkout): shell group at t≈1.2 s (`metadata/icons`, `slos`, `agent`, `fallback_to_transactions`, `time_range_metadata`, `environments`, `alerts_count`; 5 × ~250 ms) → `transaction_types` at +0.43 s → errors, dependencies, annotations at +0.2 s → latency/throughput/error_rate/transactions/instances main at +0.15 s → detailed statistics at +0.1–0.45 s. ~20 requests per load.

### Data / query notes

- Sources: APM rollups (`metrics-apm.transaction.1m`, `.service_transaction.1m`, `.service_summary.1m`, `.service_destination.1m`) for charts, tables and dependencies; raw `traces-apm*` for ⌖ Discover links; `logs-apm.error-*` for errors; `metrics-apm.app.*` (system / JVM) for instance CPU and memory.
- Latency (API in µs; UI ms): avg/p95/p99 of `transaction.duration.summary` (or histogram) per bucket, filtered by `service.name`, `transaction.type`, `deployment.environment`, `kuery`. Throughput = transaction count per minute (tpm). Failed rate = failure / (failure + success) from `event.outcome`; 4xx server transactions are not failures.
- Impact on service transactions = share of total duration (0–100, DC-OVR-04); the dependency Impact is min-max normalised latency × throughput (see APM-OVR-08 rule 1, reconciled 2026-12-17).
- Transactions table: group by `transaction.name` for the type; instances table group by `service.node.name` (rolled-up from `service.instance.id`), CPU and memory columns come from system metrics per instance (field names not verified).
- Dependencies: `span.destination.service.resource` rollups (`service_destination`), resolved to services where `service.target` matches.
- Annotations: terms of `service.version` + first `@timestamp` in the rollups (not raw traces) for the range/environment.
- Comparison: same query shifted by `offset` (1d / 1w), merged as a second series and shown in sparklines.
- Chart bucket size derives from the range (15 m → 1 min buckets, seen in tooltips). Not observed: bucket size for other ranges, and the exact CPU / memory source fields (only the `metrics-apm.app.*` index family was checked, not the aggregation).
