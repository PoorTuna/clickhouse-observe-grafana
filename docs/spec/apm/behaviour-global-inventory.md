## Feature specs — APM global chrome, service inventory, service groups, top-level Traces, APM Settings

Kibana 9.6.0 (Basic licence, security off, UTC browser) probed 2026-12-14 with the live generator stopped; ranges used: `now-24h`, `now-7d`, `now-15m` (empty). The APM app wraps every page in the same chrome: Applications nav, page header (title, `Alerts`, `SLOs`, `Add data`, ⋮ menu), tabs, and a filter bar (KQL, date range picker, `Environment`, `Comparison`). All of it is stored in URL query keys, so every page is a deep link. The Service inventory is a sortable, client-paginated table with a sparkline per metric; Service groups are saved KQL queries that scope the inventory via `serviceGroup=<id>`. Custom links need Gold; Service map needs Platinum (gated screens recorded).

**Fixture caveats (not Kibana behaviour).** (1) APM aggregate metrics overflowed on backfill, so the inventory always shows a pinned italic `Remaining Services` row (`Not defined` env, `_other` transaction type at ≥1920 px) with a warning icon, and `Traces` returns `{"items":[]}` (Kibana now reads the 10m/60m rollups, which hold `_other` only; the earlier transactions-traces probe saw rows). (2) `Dependencies` shows `No dependencies found`. (3) Screenshots numbered `NN-*.png` come from an earlier stopped run (some with live data, "Last 15 minutes" populated); un-numbered ones are from this run.

**Page layout — Service inventory (`/app/apm/services`)**

| Region | Contents |
| --- | --- |
| Left nav (≥ ~1000 px wide, collapses below) | Observability › Applications: `Service inventory`, `Traces`, `Dependencies` (also Synthetics, User Experience). Callout `New navigation available` (dismissable) |
| Breadcrumbs | `Observability › APM › Service inventory` (+ `› Service groups` or the group name) |
| Header (right) | `Alerts` (menu), `SLOs` (menu), `Add data` (link), ⋮ (`Storage explorer`, `Settings`) |
| Tabs | `Inventory` · `Service map` · `Service groups` |
| Filter bar row 1 | KQL textarea · date range picker (`Last 24 hours`, ‹ zoom-out › buttons) · `Refresh` (becomes `Update` while the query is edited) |
| Filter bar row 2 | `Environment` combo box · `Comparison` checkbox + select (`Day before`/`Week before`) |
| Table area | `What are these metrics?` link, beaker (Technical preview) + `Search services by name`, table, `Rows per page: 25` + pager |

**Page layout — Service groups (`/app/apm/service-groups`)**

| Region | Contents |
| --- | --- |
| Header/tabs | Same as above, title `Service groups` |
| Toolbar | `Filter groups` search · `Sort` select (`Recently added`, `Alphabetical`) |
| Summary | `N group(s)` / `Displayed service counts reflect the last 24 hours.` · `Create group` button · `BETA` badge · `Give feedback` link |
| Body | Group cards (avatar letter in group colour, name, description, `N services`) or empty state |

**Page layout — Traces (`/app/apm/traces`)**: title `Traces`, header `Alerts`, `SLOs`, `Explore traces` (link to Discover locator), filter bar (KQL, date picker, `Environment`; no Comparison), table `Name · Originating service · Latency (avg.) · Traces per minute · Impact · Actions`.

**Page layout — Settings (`/app/apm/settings/*`)**: header title `Settings`; left side tabs `General settings`, `Agent configuration`, `Agent explorer`, `Agent keys`, `Custom links`, `Indices`, `Schema`; content panel.

### APM-GLOBAL-01 Applications nav and tabs

- Nav entries (data-test-subj `observability-nav-apm-service_inventory|traces|dependencies`): `Service inventory` → `/app/apm/services`, `Traces` → `/app/apm/traces`, `Dependencies` → `/app/apm/dependencies/inventory`. The nav link carries the current `rangeFrom`, `rangeTo`, `comparisonEnabled`, `offset` (and `environment` where the target has it) — e.g. Service inventory → Traces keeps `now-7d` and drops `environment`/`kuery`.
- Tabs `Inventory` / `Service map` / `Service groups` keep all filter keys and `serviceGroup=`. Service groups tab drops `environment` and `kuery` from the URL (`?comparisonEnabled=true&rangeFrom=…&rangeTo=…`).
- Service row links to `/app/apm/services/<name>/overview?anomalyThreshold=major&comparisonEnabled=true&environment=…&kuery=&latencyAggregationType=avg&offset=…&rangeFrom=…&rangeTo=…&serviceGroup=&transactionType=<request|messaging>` — `transactionType` is the service's default type (`messaging` for `email-worker`).
- Page title tab: `Service inventory - APM - Observability - Elastic`; settings `General settings - Settings - APM - Observability - Elastic`.

### APM-GLOBAL-02 Header actions

| Control | Behaviour |
| --- | --- |
| `Alerts` | Popover: `Create threshold rule`, `Create error count rule`, `Manage rules` |
| `SLOs` | Popover: `Create APM latency SLO`, `Create APM availability SLO`, `Manage SLOs` |
| `Add data` | Link `/app/observabilityOnboarding/?category=application` |
| ⋮ (`app-menu-overflow-button`) | `Storage explorer` → `/app/apm/storage-explorer?rangeFrom=…&rangeTo=…&environment=…&comparisonEnabled=true`, `Settings` → `/app/apm/settings/general-settings` |
| Row ⋮ `Actions` | `Open traces in Discover`, `Open logs in Discover`, Alerts section (`Create threshold rule`, `Create error count rule`, `Manage rules`), SLOs section (`Create APM latency SLO`, `Create APM availability SLO`, `Manage SLOs`) |

- Esc closes each popover. Not observed: the rule/SLO flyouts' contents (other probe areas); an `Alerts` column/badge in the table — none was shown because no alert was active when probed.

### APM-GLOBAL-03 KQL search bar

- Textarea placeholder: `Search transactions, errors and metrics (E.g. transaction.duration.us > 300000 AND http.response.status_code >= 400)`; aria-label `Start typing to search and filter the APM page`. Clear `×` (`Clear input`) appears when non-empty.
- Focus on an empty bar opens a field suggestion list alphabetical from `_id`, `_ignored`, `_index`, `@timestamp`, `agent.name` … each row has a field-type icon. Typing `service.` narrows to `service.environment`, `service.framework.name`, `service.framework.name.text`, `service.framework.version`, `service.language.name`, `service.name`, `service.node.name`, `service.runtime.name`, `service.target.name`, `service.target.type`, `service.version`. After `service.name : ` it lists values (`"checkout-service"`, `"frontend"`, `"inventory-service"`, `"email-worker"`, `"auth-service"` …) — values come from the data. ↓ / Enter picks, Tab completes the highlighted suggestion, Esc closes the list.
- While the text differs from the applied query the date picker collapses to a compact chip (`1d`) and the green button reads `Update` (blue `Refresh` otherwise). Enter or `Update` applies: URL `kuery=service.name%20:%20%22checkout-service%22%20` (raw text incl. trailing space), table reloads. The compact chip returns after apply.
- Applied KQL is a global filter for all APM requests of the page (`kuery` param). `service.name : "checkout-service"` → 1 row; `service.name : nosuch` → table empty state `No services found`; `agent.name : "java"` → no rows (value is `opentelemetry/java`); `transaction.duration.us > 300000` → 5 services.
- Invalid KQL typed: Enter is ignored silently (URL unchanged, no toast, no red state — `aria-invalid` not set). Invalid KQL arriving in the URL (`kuery=service.name : (`): the page renders the table in `Loading…` forever and a red error toast `Error while fetching resource` with the 500 message from `/internal/apm/time_range_metadata` (`Expected "(", NOT, value, whitespace but end of input found. service.name : ( ----------------^`).
- Not observed: saved queries/filter pills (this bar has none).

**Rules to implement**
1. Apply on Enter / Update only; no live apply.
2. Reject invalid KQL client-side (keep previous query) and treat a bad URL value as an error state, not an endless spinner.
3. Suggest fields from the data view (all APM fields) then values (top terms) after `field :`.

### APM-GLOBAL-04 Date range picker (new EUI range picker, 9.6)

- Control shows `Last 24 hours`; clicking opens a panel with tabs `Presets` / `Recent`; input accepts shorthand (placeholder `Type "today"`, current value `-24h`).
- Presets (label · shorthand): `Today td`, `Yesterday yd`, `Last 1 minute -1m`, `Last 15 minutes -15m`, `Last 30 minutes -30m`, `Last 1 hour -1h`, `Last 3 hours -3h`, `Last 12 hours -12h`, `Last 24 hours -24h (rounded)`, `Last 3 days -3d (rounded)`, `Last 7 days -7d (rounded)`, `Last 30 days -30d (rounded)`, `Last 90 days -90d (rounded)`, `Last 1 year -1y (rounded)`, `This week`, `This week until now`, `This month`, `This month until now`, `This year`, `This year until now`; then `Calendar ›`, `Custom range ›`; footer gear `GMT+00:00 – UTC (UTC)`.
- `Recent` tab empty until a choice is made, then lists the used ranges (e.g. `Last 7 days (rounded)`, `Last 24 hours`).
- `Calendar`: 2-year scrolling month list (Jun 2025 … Dec 2028), pick start then end, `Apply`.
- `Custom range`: `Start date` and `End date` each with tabs `Relative` / `Absolute` / `Now`; relative = count (default `24`) + unit (milliseconds…years ago/from now); `Now` = `End time will be set to the time of the refresh.`; `Shorthand` field (`-24h`) with copy button and `Shorthand syntax` help; `Apply`.
- Settings (gear): `Refresh every` (value + seconds/minutes/hours) — the auto-refresh interval; `Time format and zone` (set by admin, `Advanced settings` link); `Round relative time ranges`; `Absolute time range`: `Time precision` `Minutes`/`Seconds`/`Milliseconds`. Not observed: auto-refresh running (needs waiting).
- URL values: preset `Last 24 hours` → `rangeFrom=now-24h&rangeTo=now`; `Last 7 days` → `rangeFrom=now-7d%2Fd` (`now-7d/d`, rounded) `&rangeTo=now`; typed `Last 3 hours` → `now-3h`; typed `Dec 13, 2026 to Dec 14, 2026` → `rangeFrom=2026-12-13T00:00:00.000Z&rangeTo=2026-12-14T00:00:00.000Z` (display `Dec 13, 00:00 → Dec 14, 00:00`, offset chip `1d`).
- ‹ Previous / › Next: shift the window by its own width and convert to absolute ISO (`now-24h` → `2026-12-12T14:48:19.609Z`…`2026-12-13T14:48:19.609Z`; next moves back to `…13T14:48…14T14:48`). Zoom out: widens by 50% (24 h → 36 h, ±6 h) to absolute times. `Refresh` re-runs queries with the same range.
- Invalid text (`blah blah`) + Enter: URL unchanged, input shows a red alert icon and `--`, `Refresh`, ‹ ›, zoom disabled until corrected.
- Compact display `1d`/`~2d` chip appears when the KQL bar is focused (see 03).

**Rules to implement**
1. Time range is URL state; presets that round use `now-Nd/d`.
2. Prev/Next/Zoom write absolute ISO timestamps.
3. Any range change recomputes the comparison offset (see APM-GLOBAL-06).

### APM-GLOBAL-05 Environment selector

- `Environment` combo box (data-test-subj `environmentFilter`, single select). Options: `All`, `Not defined`, `production`, `staging` (from data). Typing in the box filters the list; Enter/click selects; ↑↓ navigate.
- URL: `environment=ENVIRONMENT_ALL` (All), `environment=production`, `environment=staging`; `Not defined` → `ENVIRONMENT_NOT_DEFINED` (value assumed from Kibana constants; not observed).
- `staging` shows 6 services with ~10% of the throughput (`frontend` 0.3 tpm vs 3.5 tpm all) and the Environment column shows the single env name instead of `2 environments`.
- Service map page shows the same selector as `Environment Any` plus `Service name Any` and `Cloud region Any` (gated).

### APM-GLOBAL-06 Comparison toggle

- Checkbox `Comparison` + select `Day before` (`offset=1d`) / `Week before` (`offset=1w`). Default on (UI setting `observability:enableComparisonByDefault`).
- Unchecking sets `comparisonEnabled=false`, disables the select, removes the dashed previous-period series from sparklines. `offset` stays in the URL.
- Default offset follows the range: ≤ 24 h → `1d`; ≥ 36 h and `now-7d` → `1w` (URL rewritten on range change). The selector itself changes `offset`.
- The URL always carries `comparisonEnabled` and `offset` once normalised, even when `comparisonEnabled=false`.

### APM-GLOBAL-07 URL state shared by all pages

| Key | Values | Pages |
| --- | --- | --- |
| `rangeFrom` / `rangeTo` | `now-24h`, `now-7d%2Fd`, ISO strings | all |
| `environment` | `ENVIRONMENT_ALL`, name, `ENVIRONMENT_NOT_DEFINED` | inventory, group inventory, service pages, traces; not Service groups list |
| `kuery` | raw KQL text | inventory, traces, service pages; empty `kuery=` kept |
| `comparisonEnabled` | `true`/`false` | all (dropped on traces nav) |
| `offset` | `1d`, `1w` (also custom ms offsets in other areas) | pages with Comparison |
| `serviceGroup` | saved-object id, empty string when none | inventory, service map, service pages |
| `page`, `pageSize`, `sortField`, `sortDirection` | `0`, `25`, `serviceName\|environments\|transactionType?\|latency\|throughput\|transactionErrorRate`, `asc\|desc`; traces: `transactionName`, `transactionsPerMinute`, `impact` | tables (written only after the user changes sort/page) |
| `anomalyThreshold`, `latencyAggregationType`, `transactionType` | added on service links | service pages |

- Invalid or missing keys are normalised by redirect (adding `comparisonEnabled=true&offset=1d`, reordering keys). Name search in the table (`tableSearchInput`) is not in the URL.

### APM-GLOBAL-08 Service inventory table

| Column | Content |
| --- | --- |
| `Name` | Service icon (agent language: Node, Python, .NET, Java, Go) + link; `Remaining Services` italic row first with warning icon |
| `Environment` | Badge `2 environments` (hover tooltip lists `production`, `staging`) or the single name; `Not defined` |
| `Transaction type` | Only at ≥ ~1920 px viewport: `request`, `messaging`, `_other` |
| `Latency (avg.)` | value + 2-series sparkline (blue; previous period dashed/shaded when Comparison on) |
| `Throughput` | `tpm` value (`18.1 tpm`, `3.5 tpm`, `0.4 tpm`) + teal sparkline |
| `Failed transaction rate` | `%` value + red sparkline (`1.1%`, `0%`, `6.7%`) |
| `Actions` | Row ⋮ menu (see 02) |

- Not shown (not licensed/applicable): `Health` (ML anomaly) column, `Alerts` column (only when active alerts exist — not observed), mobile/serverless badges and `Cloud`/`Application` icons beyond the language icon. `Not observed: needs ML licence / alerts / mobile & serverless data`.
- Values at 24 h: frontend 158 ms · 3.5 tpm · 1.1%; inventory-service 32 ms · 1.5 tpm · 0.7%; auth-service 8.7 ms · 1.2 tpm · 0%; checkout-service 250 ms · 1.1 tpm · 1.1%; email-worker 170 ms · 0.4 tpm · 1.4%; payment-service 501 ms · 0.3 tpm · 6.7%; Remaining 135 ms · 18.1 tpm · 1.2%. At 7 d (Week before): frontend 135 ms 1.0 tpm, payment-service 416 ms 0.1 tpm 5.5%.
- Default sort: `Throughput` descending (header `aria-sort=descending`), `Remaining Services` stays pinned on top regardless of sort. Sort headers: Name (first click asc `serviceName`, second desc), `Environment`, `Latency (avg.)`, `Throughput`, `Failed transaction rate`; each click writes `page=0&pageSize=25&sortField=…&sortDirection=…`. Observed order Latency asc: auth, inventory, frontend, email-worker, checkout, payment; Failed rate desc: payment, email-worker, checkout, frontend, inventory, auth. Sorting is client-side on the fetched page of services.
- Pagination: `Rows per page: 25` menu (`10 rows`, `25 rows`, `50 rows`), `Previous page`, `Page 1 of 1`, `Next page`; narrow widths add first/last controls.
- Name search `Search services by name` (setting `observability:apmEnableServiceInventoryTableSearchBar`, beaker button shows `Technical preview — This functionality is in technical preview and may be changed or removed completely in a future release. …`): live filters rows by substring (`pay` → `payment-service`); no match → body `No services found`; not in URL, resets sort/page not at all.
- `What are these metrics?` link opens a help popover (not captured as text; earlier run screenshot `08-metrics-help.png`).
- Sparkline hover: no tooltip captured in headless (`Not observed`); earlier screenshot `07-spark-hover.png` shows only row highlight.
- `Remaining Services` warning icon (aria-label `Number of services instrumented has reached the current capacity`); click opens popover `The cardinality of APM data being collected is too high. Please review docs to mitigate the situation.` Applies when more services than `observability:apmMaxNumberOfServices` (default 1000) exist — here an artefact of the fixture.

**Rules to implement**
1. One row per `service.name`; environments aggregated into a count badge, list in tooltip.
2. Metrics from transaction/service-transaction aggregates (see data notes); comparison series = same query shifted by `offset`.
3. Default sort throughput desc; the overflow row pinned first; non-sortable `Actions`.
4. Hide `Environment`/`Transaction type` columns below breakpoints (see LAYOUT).

### APM-GLOBAL-09 Inventory empty, loading and error states

- Loading: while the data request runs the table body shows a `Loading…` row (and the chart cells empty); first paint after navigation ≈ 1.5 s shows the Kibana shell, ≈ 2.5 s the populated table (warm).
- Empty (e.g. `Last 15 minutes` with the generator stopped, or KQL with no match): table with all headers and a single centred `No services found` (data table label `Data table (empty)`); no illustration, no CTA.
- Error: see invalid KQL URL in 03; permanent `Loading…`.
- Time range with no data in all APM indices (no onboarding callout observed here).

### APM-GLOBAL-10 Service groups list

- Empty state: folder icon, `No service groups`, `Start grouping and organising your services and your application. Learn more about Service groups or create a group.`, `Create group` (blue).
- With groups: `1 group`, `Displayed service counts reflect the last 24 hours.`, cards. Card click → `/app/apm/services?...&serviceGroup=<id>` (page title becomes the group name, breadcrumb `Service groups › <name>`, extra header button `Edit group`).
- `Filter groups` is client-side; no match → `0 groups` + `Service groups` empty body `No groups found for this filter`. `Sort` = native select `Recently added` / `Alphabetical`.
- The page default range is the last 15 minutes after Save (URL `rangeFrom=now-15m`) but the card counts always use 24 h.
- Group listing API: `GET /internal/apm/service-groups` → `{"serviceGroups":[…]}` (works under Basic licence).

### APM-GLOBAL-11 Create / edit / delete a service group

- `Create group` opens a modal `Create group`: `Name` (required; empty → `Please provide a valid name value`), `Color` (colour picker, 10 swatches, hex text field), `Description` (optional), `Cancel`, `Select services`. `Select services` is disabled while the name is empty or the colour is invalid.
- Step 2 `Select services`: text `Use a query to select services for this group. The preview shows services that match this query within the last 24 hours.`, a KQL input (`E.g. labels.team: "web"`) with `Preview` button, preview area `Enter a query to select services` until run; after Enter/Preview: `2 services match the query` with a table `Name · Environments` (10 rows/page) for `service.name : "checkout-service" or service.name : "payment-service"`; `Edit group details`, `Cancel`, `Save group` (disabled until a query matches). Invalid KQL: Enter ignored, no error.
- Save: toast `Created "spec-group-a" group` / `Your group is now visible in the new Services view for groups.`; card shows letter avatar, name, description, `2 services`.
- Edit (button `Edit group` on the group's inventory page): same modal titled `Edit group` with extra `Delete group` button; step 2 pre-fills the stored KQL. `Delete group` deletes immediately (no confirmation step observed) and returns to the empty list.
- Limits: `observability:apmServiceGroupMaxNumberOfServices` (default 500).
- A group is a saved object (type `apm-service-group`) with `groupName`, `kuery`, `description`, `color`.

### APM-GLOBAL-12 Group inventory page

- Same table as the inventory, restricted to services matching the group KQL (2 rows + the `Remaining Services` artefact row); tabs `Inventory`/`Service map` keep `serviceGroup`; breadcrumb link `Service groups` (clears `serviceGroup`).
- Group KQL is combined with the page KQL and environment.

### APM-GLOBAL-13 Top-level Traces page

- Table `Name`, `Originating service`, `Latency (avg.)`, `Traces per minute`, `Impact` (default `descending`), `Actions`; empty state `No traces found for this query` / `Try another time range or reset the search filter.`
- Sort writes `sortField=transactionName|transactionsPerMinute|impact`; KQL applies (`kuery` in URL). Environment filter only; Comparison absent.
- `Explore traces` link → Discover via `/app/r?l=DISCOVER_APP_LOCATOR&v=9.6.0&lz=…` (compressed state); there is no `Explorer` tab on this page (`/app/apm/traces/explorer` → `Page not found`).
- Rows with data are documented in `probe/transactions-traces/SPEC.md` (root transactions, grouped by name + originating service). `Not observed` in this run: populated rows (fixture overflow); only the empty state.
- API: `GET /internal/apm/traces?environment=…&kuery=…&start=…&end=…&probability=1` → `{"items":[]}`.

### APM-GLOBAL-14 Settings › General settings

- Panel of Kibana advanced settings (each with edit control and its key). Sticky bottom bar after a change: `Page level controls | 1 unsaved change | Discard changes | Save changes`.

| Setting (key) | Control / default |
| --- | --- |
| `Comparison feature` (`observability:enableComparisonByDefault`) | switch, on |
| `Default service environment` (`observability:apmDefaultServiceEnvironment`) | text, empty = all |
| `Maximum services in the Services Inventory` (`observability:apmMaxNumberOfServices`) | number, 1000 (min 1, max 5000) |
| `Maximum services in a service group` (`observability:apmServiceGroupMaxNumberOfServices`) | number, 500 |
| `Inspect ES queries` (`observability:enableInspectEsQueries`) | switch (adds Inspect to API responses) |
| `Use progressive loading of selected APM views` (`observability:apmProgressiveLoading`) | select `Off` / `Low sampling rate (fastest, least accurate)` / `Medium sampling rate` / `High sampling rate (slower, most accurate)`; default `Off` |
| `AWS lambda price factor` (`observability:apmAWSLambdaPriceFactor`) | Price per Gb-second |
| `AWS lambda price per 1M requests` (`observability:apmAWSLambdaRequestCostPerMillion`) | number, 0.2 |
| `Instant table search` (`observability:apmEnableTableSearchBar`) | TECHNICAL PREVIEW switch (Transactions, Errors tables) |
| `Service inventory instant table search` (`observability:apmEnableServiceInventoryTableSearchBar`) | TECHNICAL PREVIEW switch |
| `APM trace logs default columns` (`observability:apmTraceLogsDefaultColumns`) | text, fields for Logs tab of trace samples |

- `Labs` section: not present in 9.6 (replaced by the TECHNICAL PREVIEW switches above).

### APM-GLOBAL-15 Settings › Indices

- Title `Indices`; text `The APM UI uses data views to query your APM indices. If you've customized the index names that APM Server writes events to, you may need to update these patterns for the APM UI to work. Settings here take precedence over those set in kibana.yml.` + `The index settings apply to the Default space.`
- Fields with kibana.yml defaults as help: `Error Indices` (`logs-apm*,apm-*,logs-*.otel-*`), `Onboarding Indices` (`apm-*`), `Span Indices` and `Transaction Indices` (`traces-apm*,apm-*,traces-*.otel-*`), `Metrics Indices` (`metrics-apm*,apm-*,metrics-*.otel-*`); buttons `Cancel`, `Apply changes`.

### APM-GLOBAL-16 Settings › Custom links

- Basic licence: heading `Custom Links`, text `These links will be shown in the Actions context menu in selected areas of the app, e.g. by the transactions detail.`, callout `Start free 30-day trial` / `To create custom links, you must be subscribed to an Elastic Gold license or above. With it, you'll have the ability to create custom links to improve your workflow when analyzing your services.` + `Start trial` button. API `GET /internal/apm/settings/custom_links` → 403 with the same message.
- `Not observed: needs Gold/trial licence` — create/edit/delete flow, URL templating, filters.

### APM-GLOBAL-17 Settings › Agent configuration, Agent explorer, Agent keys, Schema

| Page | Observed |
| --- | --- |
| Agent configuration | `Configurations` / `Fine-tune your agent configuration. Changes are automatically propagated to your APM agents and EDOT SDKs, so there’s no need to redeploy.` / `No configurations found.` / `Create configuration`. Flow not exercised (Skip per scope) |
| Agent explorer | `/agent-explorer?agentLanguage=&environment=ENVIRONMENT_ALL&kuery=&serviceName=` → full-page error `Unable to load page` / `Try refreshing the page to resolve the issue.` / `Refresh page`, `Show details` |
| Agent keys | `APM agent keys` / `View and delete APM agent keys. An APM agent key sends requests on behalf of a user.` / `Could not load APM agent keys.` (security disabled) |
| Schema | Text about switching from APM Server binary to Elastic Agent; `Current setup: APM Server binary`, `Switch to Elastic Agent` |

### APM-GLOBAL-18 Service map (gated entry)

- `/app/apm/service-map` shows the filter bar (`Comparison`, `Environment Any`, `Service name Any`, `Cloud region Any`) and a callout `Start free 30-day trial` / `In order to access Service maps, you must be subscribed to an Elastic Platinum license. With it, you'll have the ability to visualize your entire application stack along with your APM data.` + `Start trial`. `Not observed: needs Platinum/trial licence` — the map itself. URL gets `#?_a=()`.
- Correlations and annotations (service pages): same gating, see other areas.

### APM-GLOBAL-LAYOUT Responsive behaviour

| Viewport width | What changes (inventory page) |
| --- | --- |
| 1920 | KQL bar 1278 px wide; table adds `Transaction type` column; all header actions visible |
| 1440 (default) | KQL 798 px; Environment column present; sparklines ~210 px |
| 1280 | KQL 638 px; sparkline cells shrink to ~200 px |
| 1100 | `Environment` column hidden (Name, Latency, Throughput, Failed rate, Actions) |
| 1024 | Same; KQL 382 px; left nav still visible |
| ≤ 900 | Left nav replaced by a collapse-handle button; main content uses full width (KQL starts at x=57) |
| 768 | Same as 900, KQL 334 px |
| 600 | Date picker wraps below the KQL bar (full 73 px compact chip), `Alerts` and `SLOs` header links hidden (only `Add data`, ⋮); table scrolls horizontally |
| 390 | Header shows only ⋮; breadcrumbs collapse to `… ›`; date picker chip, ‹ 🔍 ›, refresh icon only; `Environment` and `Comparison` stack full width; `What are these metrics?` on its own line; table shows Name and Environment, other columns reachable by horizontal scroll; pager gets first/last |

Screenshots: `shots/resize-1920.png`, `resize-1280.png`, `resize-1024.png`, `resize-390.png`.

### APM-GLOBAL-PERF Timings

| View | Warm load to populated table (ms, 3 runs) |
| --- | --- |
| Service inventory 24 h | 4092, 3565, 22866 (one outlier) — median 4.1 s incl. networkidle |
| Service inventory 7 d | 3552, 3573, 22737 — median 3.6 s |
| Service groups (empty) | 2741, 2688, 2658 |
| Traces (empty) | 3544, 3575, 4071 |
| Settings › General | 2757, 2662, 2688 |
| Shell paint | `Loading Elastic` at 0.8 s, shell at 1.5 s, table at ~2.5 s |

Timings are page-complete (domcontentloaded + networkidle) on a loaded laptop and 4-core RAM-constrained host.

### Data / query notes

- Inventory list (`/internal/apm/services`, plus `…/detailed_statistics` for sparklines): reads `service.name`, `service.environment`, `agent.name` (icon), `transaction.type`; metrics from transaction rollup docs (`transaction.duration.summary` / `transaction.duration.histogram`, `event.outcome`, `transaction.root`) chosen by `time_range_metadata` (`serviceTransactionMetric`/`transactionMetric` 1m/10m/60m, else raw `transactionEvent`). Per service: avg latency = sum duration / count; throughput = count / minutes (`tpm`); failed transaction rate = failure / (failure+success). Environments = distinct `service.environment` per service. Sparklines = same aggregates in `date_histogram` buckets (auto interval); comparison = same query shifted by `offset`.
- Service groups: saved objects `apm-service-group`; membership = KQL evaluated over the same service list for the selected range (counts use 24 h).
- Environment options: distinct `service.environment` (+ `Not defined` when docs lack it).
- KQL field/value suggestions: data view over APM indices (`traces-apm*,metrics-apm*,logs-apm*`).
- Traces list: root transactions (`not exists parent.id` / `transaction.root`), grouped by `transaction.name` + `service.name`, avg `transaction.duration.us`, rate per minute, impact = normalised sum of duration.
- `time_range_metadata`: `GET /internal/apm/time_range_metadata?start&end&kuery&useSpanName=false` decides which rollup source is used; an invalid `kuery` fails here.
- Settings values read/written through Kibana advanced settings (`/api/kibana/settings`).

### Blocked / not observed

- Platinum: Service map, correlations, annotations — gated screens recorded above. Gold: custom links CRUD — blocked (403). ML: `Health` column and anomaly badges. Alerts column/badge, mobile/serverless badges, sparkline tooltip text, auto-refresh run, `What are these metrics?` popover text: not captured.
- All `spec-` objects created by this probe (service group `spec-group-a`) were deleted; `spec-*` alert rules seen belong to the signals-alerts probe and were left.
