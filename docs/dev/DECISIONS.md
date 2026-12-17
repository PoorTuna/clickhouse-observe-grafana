# Architecture decisions (append-only)

## D1 — Extend ClickHouse Observe instead of a new plugin (2026-11-17)
v0.10.0 already implements most of Discover on ClickHouse (KQL → SQL with autocomplete, filter pills, field sidebar + stats popover, histogram + breakdown, grid with cell actions, detail drawer, diagnostics). Build Lens and the gaps on top. Spec: `docs/spec/80-blueprint.md`.

## D2 — Frontend-only, queries through grafana-clickhouse-datasource
Keep using `src/data/runQuery.ts` (`getDataSourceSrv().get(uid).query()` with `{rawSql, editorType:'sql', format:1}`). The repo removed its Go backend in 0.4.7. Add a backend only if pattern clustering needs it.

## D3 — Plain React + @grafana/ui, no Scenes migration
Migration cost outweighs the benefit; the app already has its own state + URL sync.

## D4 — Lens rendering
- Bar / line / area (the default auto charts): custom-drawn, generalising `VolumeHistogram.tsx`, because Grafana panels give no one-click "point clicked" callback and the spec requires one-click filter + the multi-dimension "Select filters to apply" chooser.
- Table, Metric/Stat, Pie, Heatmap: `PanelRenderer` (`@grafana/runtime`, public but `@internal`) inside `PanelContextProvider` (`@grafana/ui`, alpha) for table cell filters (`onAddAdHocFilter`) and brush (`onChangeTimeRange`). Isolated in `src/lens/render/` so a Grafana API change touches one place.

## D5 — Deterministic fixture for tests
`default.spec_logs` (`scripts/clickhouse-init/04_spec_fixture.sql`): fixed window 2026-01-01..2026-01-08 UTC, no TTL, 41,520 rows incl. a payments incident on 2026-01-05 09:00–11:00. Tests assert exact counts from `tests/fixture.ts`, never the Kibana numbers in the spec.

## D7 — URL is the shared search context; pinned filters also in session storage (SHARED-STATE)
Every page reads/writes the same URL params (`q, filters, cols, sort, from, to, ds, interval, bd`), like Kibana's `_g`/`_a`, so hand-offs between pages are just links built by `buildAppPageUrl` (`src/state/sharedSearch.ts`). Pinned pills (`FilterPill.pinned`) are also kept in per-tab session storage (`clickhouse-observe.pinnedFilters`), each with the table it was pinned on. The store changes only on explicit transitions (pin, unpin, edit/exclude of a pinned pill, delete of a pinned pill); disable and Clear all are page-only. Pin flags are shown only for conditions in the user's own store (foreign links/saved searches can't plant pins). Pins merge into pages opened without `filters`, loaded saved searches and data view switches — disabled on a view reading a different table. A field breakdown is stored by `FieldModel.id` and resolved once discovery finishes. No React context store was added: LogsExplorer already owns its state and the Lens page will decode the same URL.

## D8 — One autocomplete service for every input (SHARED-AUTOCOMPLETE-01)
`src/autocomplete/service.ts`: `useAutocompleteSources({config, query, timeRange, fieldIndex})` gives `loadValues`/`loadMapKeys` scoped to the time range and the filters on other fields (not the search text, not filters on the field being completed — so typing a new value for a field already in the query offers every value, like Kibana); lookups never reject or throw (failures resolve empty; an unparsable search is dropped from the scope), the scope is compiled once per change, and the cache key distinguishes before/after field discovery. `rankFields(fields, prefix, {allow})` (`src/autocomplete/rankFields.ts`, pure) is the one field ranker: name or display name, prefix-first; the KQL suggestion engine uses it too. New inputs (filter builder, Visualize field pickers, formula editor) must use it — checklist in `docs/spec/30-shared.md`.

## D9 — Dirty state only for the query (DISC-SEARCH-02 / DISC-TIME-02)
Grafana's time picker applies a range immediately (no pending state), so only the KQL bar has a dirty state: when the typed query differs from the committed one, its search icon becomes a primary "Update" button. Matched-term highlighting (`src/sql/kql/highlight.ts`) mirrors the SQL that matched (toSql): fields resolve via `resolveField`, field wildcards expand against discovered fields, an unresolvable `field:value` is a body match on its raw text, wildcard values are one ordered pattern, phrases match on word boundaries; negated/exists/range terms and raw-SQL mode get no highlights. One compiled matcher per column.

## D10 — Action registry (SHARED-ACTION-01)
`src/actions/registry.ts` defines each value/field action once (icon, short tooltip, specific accessible name, compatibility, behaviour): `valueActions(ctx, host, ids?)` → filter for / filter out / copy; `fieldActions` → exists / does not exist. A surface passes an `ActionHost` (`addFilter` omitted = read-only → copy only) and keeps its own layout. Grafana's `IconButton` uses `tooltip` as its accessible name, so icon surfaces use `ActionIconButton` (Tooltip wrapper) to keep names like "Filter for Service: payments". The field list's "filter out rows that have this field" is now a `not_exists` pill (same SQL as the old `= ''`).

## D75 — Padding/spacing polish (R5-PADDING)
- Only tokenize spacing where the value maps to a theme step (0.25 = 2px, 0.5 = 4px, 0.75 = 6px).
  Sub-4px optical nudges (e.g. icon `margin-top: 2px/3px`) and dense-table 1-2px gaps are left as-is.
- `LensChart.tsx` gauge/lone-name styles use a plain object with no theme, so their `8px`/`4px` values were not changed.
- Waterfall `margin-left: 136px` is a column-width alignment and is left as-is.

Deferred: - Inline-style `TraceViewPickerModal.tsx` padding (`8px 12px`, `marginBottom: 4`): not a css/getStyles block, left for a later pass.
- Toolbar gap inconsistencies in LogsTable/FieldStatsTab (1-2px dense-table gaps): left as design density.

## D74 — Rare values: full-range prefix autocomplete + Scan full range (R5-SAMPLING)
User item 15, with both approved changes implemented. Measured on CH 26.3 against `perf_logs_50m`: with `timeout_overflow_mode = 'break'`, an aggregate returns **zero rows** when the time limit fires, with or without GROUP BY. Only `read_overflow_mode = 'break'` returns a partial aggregate. Consequences:
- Autocomplete uses the approved budget (2 s / 20M, both `'break'`). A timed-out lookup returns nothing and only the sampled list shows. On this host a Map-value prefix over all 50M rows took 2–3 s and so returned nothing (`ServiceName` LowCardinality: 1.2 s, found). On a warmer or faster server, or a shorter range, it finds values.
- Stats scan: an explicit click, so its wall clock is **10 s** instead of 2 s. On the perf fixture, reading one Map value column for 20M rows alone takes about 4 s, and a time-limit hit gives no result at all. The row cap stays at 20M. Completeness is decided like this: no row back means the time limit was hit. `scanned ≥ cap`, or an `EXPLAIN ESTIMATE` above the cap, means partial (rows). An estimate within the cap means complete. If the estimate is unavailable (for example, if the Grafana datasource refuses `EXPLAIN`, which I couldn't check without Grafana access), the caption says "completeness unknown". There is no X-ClickHouse-Summary path: the Grafana ClickHouse datasource doesn't expose rows_read in frame meta.
- Exact-but-unbounded aggregates were replaced: top-value counts come from `topK(…, 'counts')`. They are exact while a field has ≤ 10,000 distinct values, and the field is flagged approximate otherwise (or when topK reports an error, or distinct ≥ 65,536 for `uniq`). Numeric distribution: `histogram(20)` re-binned client side into 10 equal-width buckets (approximate). For discrete integers this spreads counts across neighbouring buckets.
- Merge order: full-range matches first (true counts), then sampled-only values. Minimum prefix length is 2 (the brief allowed 1–2), which is lighter on DB load. A KQL wildcard prefix (`pay*`) doesn't trigger a lookup. The prefix lookup reuses the value cache (120 s TTL, key = sampled key with `prefix=<lowercased>`), so `clearValuesCacheForTable` clears it too. Debounce: the KQL bar's existing 250 ms, plus a new 250 ms one on the filter editor's value input.
- Tab scope: the button profiles the current page of fields (≤ 25) and stays on across pages until `Back to sample` or a scope change. It is not persisted in the URL.

Deferred: - Pre-existing, not changed: `suggest.ts` `fieldSqlExpr` falls back to the raw typed field name as the SQL expression for the **sampled** value lookup (`toString(<typed text>)`). The new prefix path refuses such expressions. The sampled path should get the same `isSafeColumnExpr` guard, but that is left to the r5-json agent, who is editing that code.
- The lens/ContextView filter editors get the prefix lookup automatically through the shared service. Lens field pickers don't (they don't list values).
- Real `rows_read` from ClickHouse (X-ClickHouse-Summary) would replace the EXPLAIN-based estimate. It needs datasource support.
- A smarter time budget for the stats scan (a progressive/sliced scan that keeps partial results when the time limit is hit).

## D73 — JSON fields end to end + Map/JSON field markers (R5-JSON)
Kibana-like behaviour where a product choice was needed: an array path matches when any element matches (Elasticsearch multi-value semantics); a value query on a whole object (JSON column) matches nothing, `Payload:*` is "has any path"; a field's type tooltip is shown on hover of its label (the sidebar row keeps its `title` = SQL expression, which existing specs and the row semantics rely on). Dynamic-path types: sampled from the first 1,000 rows read (no ORDER BY, so a few granules) rather than the newest rows, which would read the JSON column of the whole range on servers without lazy materialization; a path with several types, a date / decimal / other type, or not seen in the sample stays a bare `Dynamic` string field (stringified everywhere), so no query can hit the Dynamic restrictions. JSON array paths are type `array` and so, like other containers, not offered in Visualize. The typed expression replaces the bare one in `FieldModel.sqlExpr`; a filter / KQL / URL column using the bare dotted name still resolves to it through the display-name lookup. Root causes: (1) dynamic paths were published as bare `Dynamic` expressions typed 'string', which ClickHouse refuses in GROUP BY / numeric aggregates and casts NULL→0 in `toFloat64`; (2) the KQL bar offered the JSON column itself as a terminal field (`Payload : value` compares a whole object), not a drill-down; (3) the document panel treated any discovery error, including one JSON column's path-lookup failure, as fatal.

Deferred: - Saved Visualize charts / URLs that reference a dynamic path by its old bare expression (`Payload.x`) are dropped by Visualize's field check now that the field reads `Payload.x.:Int64` (Discover filters and KQL still resolve the bare name). A remap in `sanitizeLens` would keep them.
- The `spec_logs` fixture only has the declared `Payload.user.id` (always 0), so e2e covers declared paths only; dynamic-path behaviour is covered by jest and by running the SQL against `otel_logs`. Seeding a few dynamic paths into `04_spec_fixture.sql` would let e2e cover them (fixture change needs a reseed).
- Histogram breakdown by a typed JSON path counts rows without the path under "Other".
- A JSON path with several observed types (e.g. Int64 + String) stays a text field.

## D72 — Shared Discover/Visualize header + Schema button (R5-QUERYBAR)
- Kibana-like: data view picker leads the query row on both pages. Schema lists top-level columns only (not Map keys / JSON paths / tuple elements, which are not schema).
- Accessible names unchanged (`Search logs (KQL)`, `Add filter`, `lens-query-row` testid). New: button `Show schema`, table `Schema columns`, textbox `Filter schema columns`.

Deferred: - Schema modal shows no column comments/default expressions.

## D71 — Empty visualization slots, nav highlight, expanded Inspect SQL (R5-VIZ-STATE)
- The nav highlight bug is fixed by `PluginPage`; the Configuration entry is a Grafana core page (/plugins/<id>) and is not changed by the plugin.
- Raw (macro) form kept in the Visualize Inspector only (one extra block); Discover shows expanded SQL only. Raw-SQL seeding still uses the macro form.
- Adding a metric to an empty bar still adds the time axis automatically (existing rule 3).

Deferred: - Configuration tab highlight inside Grafana's plugin page is core-owned; not reproducible/fixable from the plugin.

## D70 — Resizable Visualize panes, paginated table, breadcrumbs (R5-VIZ-LAYOUT)
- Fields | (workspace | dimensions) uses two nested splitters; widths are fractions (like Discover), min widths 160 px (fields) and 220 px (dimensions).
- Visualize renders without `PluginPage`, so its crumb is the nav entry only; unchanged.
- Kibana-like: tables paginate.

Deferred: - Context / single-document pages keep their own child crumb (distinct names, not duplicates).

## D69 — Stuck Discover tab no longer blocks other tabs (R5-TABS)
R5-TABS (user item 4: "if the first tab in discover is stuck then all others are as well … same with visualize"). Only the active Discover tab is mounted (unchanged), so "inactive tabs must not query or hold results" already held; the gap was that the unmounted tab's in-flight requests kept running. `useAbortOnUnmount` (`src/data/abortOnUnmount.ts`) aborts the latest list / histogram controllers and bumps their run ids when `LogsExplorer` unmounts; `useFieldDiscovery` bumps its run id on unmount so a gone page starts no Map-key samples. Shared, deduped metadata reads (system.columns, JSON paths, skip indexes) are deliberately not aborted: another tab may be waiting on the same promise and they are cheap. Visualize already aborted its chart / layer queries on unmount. Memory was not the cause: one tab's rows are held at a time; the tab list stores URL params only. Not changed: ClickHouse keeps executing an abandoned query (HTTP protocol; probed `cancel_http_readonly_queries_on_client_close` as a query setting and a URL parameter, neither stopped a running `sleepEachRow` query).

Deferred: - Server-side cancellation of abandoned queries (`KILL QUERY` by a tagged `query_id` / `log_comment`; needs the KILL grant).
- On-demand popover queries (field top values, Map keys) and "Search entire time range" take no abort signal; they are LIMIT-sampled and short.

## D68 — Visualize round-3 fixes: percentile rank, pie labels, faster open (R4-VIZ)
R4-VIZ (round 3 Visualize rows 8, 18, 19, 20, 22, 23).

Percentile rank follows Kibana 9.5's `percentile_rank` operation (read from its Lens bundle): `operationParams: value` (number, default 0), number fields only, filterable / shiftable, allowed as a reference (inner metric) — so it is in `BASE_OPS`, except Cumulative sum (Count / Sum only, unchanged). Kibana's `aggSinglePercentileRank` returns the ES percentage / 100 with the serialized format `percent`; we return the same 0–1 share and default the display to percent with two decimals through `formatOf(metric)` (the metric's own format wins; a calculation over a percentile rank also defaults to percent), applied in every renderer and in saved panels (`percentunit`). The formula result keeps the number format (Kibana's formula column has no per-function default). The SQL is the exact share (`avgOrNull(toFloat64(x <= v))`, NULLs skipped, no values → empty), not ES's TDigest estimate: on the fixture `percentile_rank(SeverityNumber, value=9)` is 77.67 % here and 66.25 % in Elasticsearch, whose TDigest interpolates across the many equal values (9.60 % are < 9, 77.67 % are ≤ 9); Kibana's own docs define it as "the percentage of values which are below a certain value" with "greater than or equal to 95 % of the observed values" — the exact ≤ share. `rankValue` lives in `calc.ts` with the other calculation constants (state.ts re-exports it) to keep formula.ts free of a state.ts import cycle.

Pie / Donut: Grafana's piechart has one panel-wide label switch, whole-number percents and no collision handling, so the slices are drawn by `render/PieChart.tsx` like the XY charts and the heat map. Placement: try the label inside the slice (exact box-in-sector test, a few radii for a pie, the ring's middle for a donut; one line, then name / percent on two lines), else outside left / right of the mid-angle with an elbow leader line; outside labels are spread per side top to bottom (forward then backward pass) and, when the height cannot hold them all, the smallest slices lose their label (legend and tooltip keep the numbers). The pie shrinks to leave room for outside labels. The old Grafana-panel path (`pieSpec`, `pieDisplayLabels`) stays for multi-series pies and is what `panelSpec` still describes. Click on a slice uses the existing filter chooser (`onSelect`, x index = slice).

Fresh open: the brief asks for an empty workspace on a fresh open while a reload keeps the chart. A reload keeps the URL (`lens`), so the session draft's only remaining effect was the behaviour being removed; it is deleted (`src/lens/draft.ts`, `visualizeEntry`'s step 4, the save effect) rather than kept as dead storage. A stale `clickhouse-observe.lensDraft` entry in a tab's session storage is simply never read.

Open performance: on perf-50m the 7 queries were `system.columns`, `system.data_skipping_indices`, `distinctJSONPaths(Payload)`, three map-key samples and the chart; the chart waited for columns → skip indexes → JSON paths (three serial round trips; each query is 8–80 ms in ClickHouse, the rest is the Grafana round trip). Now the chart waits for the columns only (`lensFieldsPending`: columns published and, while discovery is still running, every field of the chart already known — `sanitizeLens` would not drop anything), Visualize does not request skip indexes (its search compile never used them: `buildFieldIndex(fields)` without text indexes), and other pages fetch them concurrently with the columns (shared in-flight promise per table). Map-key samples still run (the field list needs them), after the columns and in parallel with the chart. Not measured here (no browser runs): expected about two round trips less before the chart; the remaining ~3 s is Grafana's own boot.

Search suggestions: `commit()` / `onClear()` already closed the list, but the 250 ms debounced value fetch (and a Map-key fetch) of the last keystroke was still allowed to reopen it. Both now bump the request sequence and clear the debounce (`cancelPendingSuggestions`).

Metric tiles: `grid-auto-rows: minmax(110px, 140px)` with the grid's definite height lets the rows grow to 140 px only within the free space, so three rows fit a 428 px area; more rows than fit at 110 px scroll as before.

Deferred: - Saved dashboard pie / donut panels still use Grafana's piechart (whole-number labels, no collision handling); only Visualize draws its own.
- Kibana rotates a thin slice's label along the slice; here it goes outside with a leader line instead.
- Pie legend position / visibility from Style → Legend (XY only today); the pie legend is always shown (right, or below under 420 px).
- Map-key samples: three queries (one per Map column) are kept; merging them into one sample query would save two more requests but changes the shared, per-column cached key sampler.
- Lens's KQL compile does not use the table's text skip indexes (unchanged; Discover does).

## D67 — Dashboards and sharing round-3 fixes (R4-DASH)
- Row 6: paging past 1,000 needs a count or a larger query on every dashboard load; not done. The cap is now visible in the title and the description gives the true count (a snapshot at add time, not live). A live count would need a second target and a frame selector on the table panel.
- Row 7: the confirm already existed in the code (SaveActions); the round-3 script may have hit a state where the baseline was never set (dashboard load pending or failing). Fixed by a URL-at-entry fallback baseline. Could not reproduce without running Observe; verify in the e2e run.
- Row 15: deferred (see Deferred).
- Row 17: only `orgId=1` is dropped (other orgs keep it, so their links still resolve). 41 characters here against Kibana's 35; the rest is Grafana's 14-character uid and `/goto/`.

Deferred: - Row 15 (saved searches listed among dashboards): they are Grafana dashboards by design (folder `Observe saved searches` + tag `observe-saved-search` already group them). Grafana has no hidden or custom object type for the dashboard list. The `(ss_<id>)` suffix in the title guarantees a unique title in the folder (overwrite is off) and is what lookup by id searches, so existing searches depend on it; shortening it would break them. Needs a product decision (e.g. a tag-based id and a migration).
- Row 6 paging past 1,000 and a live row count.

## D66 — Discover round-3 fixes (R4-DISCOVER)
- Row 1: client-side Summary (rows already carry every field via the `SELECT *` fallback), no SQL change. It is not sortable, filterable or removable; adding any column replaces it.
- Row 3: overlay is not resizable any more (the detail splitter and its `detailSplit` localStorage key are gone); width 45 % (min 400 px), 88 % when expanded.
- Row 9: could not run the app. Reading the code, the extra queries with `q=` are (a) windowed search steps (1 h, 6 h, 36 h, full) because a selective search fills the page late, and (b) the key sample retrying wider windows for an empty Map column. Cut step count to 3 and retry only when the first window held no rows (straight to the widest window). The post-discovery reconcile already re-runs only when SQL differs. Expected saving 2 queries; the coordinator should recount (target still above Kibana's 4).
- Row 12: `ret` already holds from/to; if it does not, the link keeps its own from/to. Link is now roughly 120-130 chars with a typical `ret`, not Kibana's 77 (the return context is kept).
- Row 13: widened the default; saved user splits are unchanged.
- Row 14: notice only (data views stay in localStorage).

Deferred: - Query count with `q=` not measured; may still exceed Kibana's 4.
- Documents tab label "Documents (N)" not added; the footer carries the count.

## D65 — Data views without a time field (NO-TIME)
A data view may have no time field (timeless reference tables). There is no time range anywhere: Discover hides the time picker, time shorthand and histogram; Visualize hides its time picker and the metric options Time shift and Reduced time range, and never suggests a metric over time. Every query reads the whole table, so the time field picker shows a short warning when "No time field" is chosen. Numbers stored as text in Map columns are not converted at query time (round-2 #14, won't fix): users add a typed MATERIALIZED column instead.

## D64 — Visualize chart types: bar horizontal, donut, heat map, gauge (R3-CHARTS)
R3-CHARTS (Kibana comparison round 2, #15). Four types only, each chosen for root-cause work on logs; Treemap / Mosaic / Waffle (part-of-whole variants Pie and Bar percentage already cover), Tag cloud (no core Grafana panel, poor for log values), Region map (no geo data) and Legacy metric (deprecated) are not offered. **Bar horizontal** is a switcher entry over the existing `style.orientation` flag rather than a new `ChartType`: the custom XY chart already drew horizontal bars and the export already set `orientation`, and one flag keeps the switcher and Style → Bar orientation consistent (`chartKind` / `switchKind` in `suggest.ts`). Kibana 9.5 itself lists Bar once (orientation in Style) and Pie once (donut in its options); separate entries make both findable from the search box. **Heat map** is custom-drawn (`render/HeatmapChart.tsx`) instead of PanelRenderer + Grafana `heatmap`: Grafana's heatmap needs a numeric / time X and numeric Y buckets (categories become ordinals in name order), and PanelRenderer has no cell-click callback; the custom grid gives rank-ordered rows, theme ramps, empty-vs-zero and the XY filter chooser. Dashboards get Grafana's heatmap for time X (rows re-ordered with `organize.indexByName` from the series Visualize showed) and a colour-background table matrix for category X. Ramps are single-hue blue (light → dark on light themes, dark → bright on dark), linear from min(0, lowest); linear keeps the incident row dominant, which is the RCA question. **Gauge** uses Grafana's `gauge` / `bargauge` through PanelRenderer; arc gauges are drawn one PanelRenderer per cell in an even grid because Grafana's repeater enlarges the last row's gauges (the same value looked bigger), and a lone bar gauge is bullet-sized under the metric name. Max per gauge: Maximum value metric (per row; export `rowsToFields` with a `max` mapping, or `configFromData` on the same query for one row — both checked on a Grafana 13 dashboard), else typed, else a round number above the largest value (Kibana suggests 1,500 for 1,292; ours 1,500 too). Colour bands are percentage thresholds at 70 / 90 % (low-is-good for error rates vs an SLO, or mirrored). Donut has no centre total: Grafana's piechart has no centre label and the legend width needed to place an overlay is not exposed. Metrics a target can't show are now parked like buckets (`parked.metrics`), which also makes Pie → Bar restore the hidden metrics.

Deferred: - Donut total in the centre (no Grafana piechart support).
- Heat map cell value labels and a log colour scale (not needed for the RCA case; Kibana has both as options).
- Gauge goal value (Kibana's third gauge metric); vertical bullet shape.
- Dashboard export of a heat map with categories on X is a colour-coded table, not cells.

## D63 — Visualize metric functions and calculations (R3-FUNCTIONS)
LENS-CALC-01 (Kibana comparison round 2, #15). Semantics mirror Kibana 9.5's datatable functions, read from its bundles (`cumulativeSumFn`, `derivativeFn`, `movingAverageFn`, `counterRateFn`, `overallMetricFn`): cumulative sum carries the running total over empty values; differences is empty when the current or previous value is empty (a gap breaks the chain); moving average is the mean of the last *window* non-empty values before the current one (current excluded, empty values skipped, empty when the current value is empty); counter rate is the difference, or the new value when it dropped (reset), divided by the bucket length (Kibana's mandatory time scale, default per second; partial edge buckets are not scaled down); overall_* ignore empty values and are per series, where the series is defined by the date histogram / intervals and split by top values / filters, over all rows when neither exists (Kibana's docs). Cumulative sum's inner metric is Count or Sum only (Kibana's restriction). Time-series functions require a date histogram (Kibana: "To use this function, you need to configure a date histogram dimension as well"); overall_* do not. Formula `counter_rate` is per bucket ("uses the current interval when used in Formula"); converting a quick Counter rate to a formula keeps per second through Normalize by unit. Computation is SQL window functions over the grouped query rather than client-side, so Visualize, the Inspector's rows and saved dashboard panels show the same numbers; gap filling moves into SQL (WITH FILL) for these charts because the calculations must see empty buckets (count / sum / unique = 0, other aggregates empty via `-OrNull`). Drop partial intervals filters before the window in app mode (saved panels ignore it, as before). Ranking top values by a calculation is not offered (no single value per series), except Cumulative sum, whose total is its inner metric's total. Window functions cannot be nested or used inside an aggregation. Last value skips documents without the field (Kibana's `exists` filter) and is numeric only.

Deferred: - Last value of string / date fields (Table / Metric only) — numeric only for now.
- Counter rate scaling of partial edge buckets (Kibana scales the first / last bucket by the part the time range covers).
- Percentile rank, and Kibana's `normalize_by_unit()` / `interval()` / `time_range()` formula functions.
- Drop partial intervals in saved panels (ignored there, as before this change).
- A per-dimension error marker in the dimension list (the chart area explains the error).
- `src/lens/render/LensChart.tsx`: one line — a missing time bucket is 0 only for count series (PanelRenderer frames), so calculation gaps are not drawn as 0.

## D62 — Visualize query row (R3-QUERYBAR)
The row is `src/lens/QueryRow.tsx`, composing `AddFilterPopover`, `QueryMenu` and `SearchBar` like `LogsExplorer`; `SearchBar` reads fields from `FieldsContext`, so the page wraps it in the provider with its own discovery result. Submits push a history entry (`replace: false`), as filter changes already do. `invalidQuery` is the bar's parse error, `urlQueryError` re-parses `q` from the URL; either one stops the chart query and layer queries, and disables Save. Clear all and a loaded saved query are single URL updates.

Deferred: - Refresh interval / time shorthand input are not added to Visualize's toolbar.
- Pins: Clear all removes every filter from the URL like Discover; pinned filters return from storage on the next entry.

## D61 — Saved searches: tab title, id in the URL, optional time, own folder (R2-SAVED)
R2-SAVED. Supersedes the folder deferral in D50. Folder: documented API is `/apis/folder.grafana.app/v1/namespaces/{namespace}/folders` (Grafana 12+, the plugin requires 13; the legacy `/api/folders` is not in the current docs). The folder has a fixed uid (`observe-saved-searches`, the `metadata.name`), so it is found with GET by uid (no folder listing right needed), created with POST when missing (409 counts as found), the namespace is `config.namespace`. Any failure (read, create, or writing the dashboard into it) falls back to General, so users who cannot create folders behave exactly as before; only a success is cached. Listing is unchanged (tag search across folders). `ss` URL param: the id is validated against the generated shape (`ss_<ms>_<random>`) because the URL is untrusted. A link with `ss` and no query of its own (no q/filters/cols/sort) reopens the saved search (time from the link if present, else the stored one); a link with a query is trusted as is, and the lookup (title search by id, one dashboard read) only names the tab. The id is cleared by comparing search, filters (ignoring ids), column ids and sort to a baseline taken from the first state after the open; the time range is not part of it. Store time: default on to keep the earlier behaviour (Kibana defaults to off, but a saved search used to always carry its range and existing users expect it); off omits `timeRange`, and opening such a search keeps the current range.

DECISIONS: R2-SAVED. Supersedes the folder deferral in D50. Folder: documented API is `/apis/folder.grafana.app/v1/namespaces/{namespace}/folders` (Grafana 12+, the plugin requires 13; the legacy `/api/folders` is not in the current docs). The folder has a fixed uid (`observe-saved-searches`, the `metadata.name`), so it is found with GET by uid (no folder listing right needed), created with POST when missing (409 counts as found), the namespace is `config.namespace`. Any failure (read, create, or writing the dashboard into it) falls back to General, so users who cannot create folders behave exactly as before; only a success is cached. Listing is unchanged (tag search across folders). `ss` URL param: the id is validated against the generated shape (`ss_<ms>_<random>`) because the URL is untrusted. A link with `ss` and no query of its own (no q/filters/cols/sort) reopens the saved search (time from the link if present, else the stored one); a link with a query is trusted as is, and the lookup (title search by id, one dashboard read) only names the tab. The id is cleared by comparing search, filters (ignoring ids), column ids and sort to a baseline taken from the first state after the open; the time range is not part of it. Store time: default on to keep the earlier behaviour (Kibana defaults to off, but a saved search used to always carry its range and existing users expect it); off omits `timeRange`, and opening such a search keeps the current range.

## D60 — Discover grid: compact rows, totals in the pager (R2-GRID)
R2-GRID. Row density: only the default changed (`DEFAULT_GRID_DISPLAY` = normal density, 1 body line); the Display options and the localStorage choice are untouched, so anyone who picked a value keeps it. Grafana's own side menu docking (300 px) is a Grafana user preference and is deliberately not touched by the plugin. Total: `knownTotal()` (`_docNav.ts`) reuses the histogram's summed count, and only when the view has a time field, the query is not raw SQL, the histogram is not loading, and the count is not below the rows already loaded (stale); otherwise the UI keeps the old loaded-rows wording. The count is not clamped into `hasMore`: a slightly stale total never stops loading. Load-more chunk is `max(needed - loaded, 200)`; "Load all" requests enough pages to cover the total and is offered up to 5,000 documents. There is still no "Last page" button for large totals (it would fetch the whole result).

CHANGELOG bullets: - Discover grid: the default row is now one line of message with an ellipsis (about 40 px instead of 83 px; "Body cell lines" default 3 -> 1). A saved Display options choice still wins. The histogram is 104 px tall (was 128) with a tighter header, so more rows fit above the fold.
- Discover pager: shows the number of matching documents (the histogram's count, no extra query): "200 of 1,207 loaded", and the document panel reads "1 of 1,207". Paging past the loaded rows fetches at least 200 rows per request (was exactly the missing page, 50). A "Load all N" button appears when at most 5,000 documents match. Raw SQL and views without a time field keep "200 rows loaded+".

DECISIONS paragraph: R2-GRID. Row density: only the default changed (`DEFAULT_GRID_DISPLAY` = normal density, 1 body line); the Display options and the localStorage choice are untouched, so anyone who picked a value keeps it. Grafana's own side menu docking (300 px) is a Grafana user preference and is deliberately not touched by the plugin. Total: `knownTotal()` (`_docNav.ts`) reuses the histogram's summed count, and only when the view has a time field, the query is not raw SQL, the histogram is not loading, and the count is not below the rows already loaded (stale); otherwise the UI keeps the old loaded-rows wording. The count is not clamped into `hasMore`: a slightly stale total never stops loading. Load-more chunk is `max(needed - loaded, 200)`; "Load all" requests enough pages to cover the total and is offered up to 5,000 documents. There is still no "Last page" button for large totals (it would fetch the whole result).

TESTING rows: | Area | Test | Where |
| --- | --- | --- |
| Grid default | default display is normal/1 line, saved choice wins | `LogsTable.grid.test.tsx` |
| Pager | loaded label with/without total, Load all button | `PaginationBar.test.tsx` |
| Doc panel | label uses known total; `knownTotal` guards; chunk 200 | `parity_grid.test.ts` |
| e2e | document panel "50 of 41,520" etc.; pager text `/ loaded/` | `tests/features/parity-grid.spec.ts` |

## D59 — Filter builder: OR / AND condition groups (R2-FILTER-GROUPS)
R2-FILTER-GROUPS (Finding 7). The builder's compound filter is stored on the pill itself, not as a new pill type: `FilterPill.cond` is a tree `{ join: 'or' | 'and', items: [leaf | group] }` whose leaves have the same `field/op/value/values` shape as a plain pill, and `negate` flips the whole pill (`NOT (...)`). The pill keeps `field: ''`, `op: '='` as placeholders so every consumer that only reads those still works; a tree with a single condition is saved as a plain pill (the builder collapses it), so old URLs, saved searches and pinned pills stay valid and no migration exists. SQL: `buildFilterClause` dispatches on `cond` and compiles each leaf through the existing per-condition compile (quoting and range validation unchanged), then wraps every item and group in parentheses (`((a) OR ((b) AND (c)))`, `NOT (...)` for negate), so precedence cannot leak and a compound pill can still sit inside a D48 pill-level OR group. Untrusted input: `sanitizeFilterPills` rebuilds the tree field by field (`sanitizeCondGroup`): known join, 1 to 20 items per group, at most 3 levels and 40 leaves, leaves validated like pills (known op, string field/value/values, unknown keys stripped); any malformed tree drops the whole pill, because dropping a single leaf would silently widen an AND or narrow an OR. `negate` is kept only with `cond`. Builder: rows are a draft tree (`TreeGroup`, generic helpers `addCondition` / `removeCondition` / `canAddCondition` in `sql/filters.ts`): "OR"/"AND" next to a row appends to its group when the join matches (or the group has only that row), otherwise the row becomes a nested group, disabled at the depth cap. `samePill` compares trees so two different compound pills do not dedupe. Not done: "Edit as Query DSL" and an "Edit as SQL" escape hatch (no DSL in ClickHouse; free SQL would bypass the escaping), and drag and drop of conditions.

DECISIONS: R2-FILTER-GROUPS (Finding 7). The builder's compound filter is stored on the pill itself, not as a new pill type: `FilterPill.cond` is a tree `{ join: 'or' | 'and', items: [leaf | group] }` whose leaves have the same `field/op/value/values` shape as a plain pill, and `negate` flips the whole pill (`NOT (...)`). The pill keeps `field: ''`, `op: '='` as placeholders so every consumer that only reads those still works; a tree with a single condition is saved as a plain pill (the builder collapses it), so old URLs, saved searches and pinned pills stay valid and no migration exists. SQL: `buildFilterClause` dispatches on `cond` and compiles each leaf through the existing per-condition compile (quoting and range validation unchanged), then wraps every item and group in parentheses (`((a) OR ((b) AND (c)))`, `NOT (...)` for negate), so precedence cannot leak and a compound pill can still sit inside a D48 pill-level OR group. Untrusted input: `sanitizeFilterPills` rebuilds the tree field by field (`sanitizeCondGroup`): known join, 1 to 20 items per group, at most 3 levels and 40 leaves, leaves validated like pills (known op, string field/value/values, unknown keys stripped); any malformed tree drops the whole pill, because dropping a single leaf would silently widen an AND or narrow an OR. `negate` is kept only with `cond`. Builder: rows are a draft tree (`TreeGroup`, generic helpers `addCondition` / `removeCondition` / `canAddCondition` in `sql/filters.ts`): "OR"/"AND" next to a row appends to its group when the join matches (or the group has only that row), otherwise the row becomes a nested group, disabled at the depth cap. `samePill` compares trees so two different compound pills do not dedupe. Not done: "Edit as Query DSL" and an "Edit as SQL" escape hatch (no DSL in ClickHouse; free SQL would bypass the escaping), and drag and drop of conditions.

## D58 — Dashboard flow: one-click Save and return, guarded Cancel, Explore in same tab (R2-DASH-FLOW)
Dashboard flow (R2-DASH-FLOW). Save and return calls `saveAndReturn` directly from the toolbar with the panel's own title / description (`panelTitle || defaultTitle`), still with `overwrite: false` so Grafana's version check reports a concurrent change; on any failure the SaveLensModal opens with that error (`initialError`), where Save as new / retry are available. Cancel compares the chart's URL state (`lens`, `q`, `filters`, `ds`; time excluded) with the state captured when the dashboard panel finished loading, and shows a ConfirmModal only when they differ. Explore in Discover keeps its `href` (with the sub-path, so modified clicks open a new tab) but a plain click does `locationService.push`, so the state stays in the URL and Back returns to the chart. Only one Explore entry point exists in Visualize (the toolbar link).

CHANGELOG bullets: - Visualize opened from a dashboard panel: "Save and return" is now one click (no confirm dialog); the panel keeps its title and description. A concurrent dashboard change is still reported (the dialog opens with the reason) and nothing is overwritten.
- "Cancel" asks "Leave with unsaved changes? / Discard changes" only when the chart differs from the panel it was opened from; no prompt when nothing changed.
- Visualize "Explore in Discover" opens in the same tab (browser Back returns to the chart); Ctrl/middle-click still opens a new tab.
- Share dialog short-link hint: "anyone who can open this Grafana can use it" (links work anonymously when anonymous access is on).

DECISIONS: Dashboard flow (R2-DASH-FLOW). Save and return calls `saveAndReturn` directly from the toolbar with the panel's own title / description (`panelTitle || defaultTitle`), still with `overwrite: false` so Grafana's version check reports a concurrent change; on any failure the SaveLensModal opens with that error (`initialError`), where Save as new / retry are available. Cancel compares the chart's URL state (`lens`, `q`, `filters`, `ds`; time excluded) with the state captured when the dashboard panel finished loading, and shows a ConfirmModal only when they differ. Explore in Discover keeps its `href` (with the sub-path, so modified clicks open a new tab) but a plain click does `locationService.push`, so the state stays in the URL and Back returns to the chart. Only one Explore entry point exists in Visualize (the toolbar link).

TESTING rows: | Area | Test | Where |
|---|---|---|
| Save and return one click | one click saves, no dialog, panel title kept | ParityDashboards.test.tsx (jest) |
| Save and return conflict | version-mismatch shown in the dialog, no navigation | ParityDashboards.test.tsx; parity-dashboards.spec.ts "reports a concurrent change" |
| Cancel | no prompt unchanged / time-only change; prompt after a chart change | ParityDashboards.test.tsx; parity-dashboards.spec.ts (two Cancel tests) |
| Explore in Discover | same tab, bucket columns, Back returns to chart | lens-interact-02.spec.ts IT-H |

## D57 — Visualize polish: pinned editor footer, pie labels, time axis (R2-VIZ-POLISH)
R2-VIZ-POLISH. (1) **Pinned editor footer**: the dimension editor footer is `position: sticky; bottom: 0` inside the scrolling Dimensions column (all editors share `DimensionEditor`), with an opaque background and a top border. (2) **Pie labels**: Grafana 13's piechart options (`displayLabels` name / percent / value, legend `values` percent / value, `pieType`, `sort`) have no label rotation, no per-slice label switch and no decimals for the percent. So `pieDisplayLabels` returns `[]` for the whole pie when any non-empty slice is under 5% (`PIE_LABEL_MIN_SHARE`), else `['name','percent']`; the legend always has `['value','percent']`. Kibana's two-decimal percent stays unreachable (Grafana's own formatting). (3) **Time ticks**: tick labels are left-anchored at the tick, so `fitTimeTicks` drops ticks whose estimated label width (6.5 px per character + 3 px) passes the chart's right edge (the date row moves to the next tick if the first one is dropped); rotated labels (end-anchored) are not filtered. (4) **Partial edge buckets for Line / Area**: a partial first / last bucket in which every plotted series is 0 (a zero-filled sliver, for example a picker range ending 1 s past a round hour) is not drawn, so the line ends on the last bucket with data; a partial bucket with real data is still plotted at its actual value and shaded, as Kibana does. Bars are unchanged.

CHANGELOG bullets: - Visualize: the dimension editor's footer (Remove dimension / Close) is pinned to the bottom of the side panel, so it stays visible when the editor (for example Top values) is taller than the viewport; only the body scrolls.
- Visualize pie: when a slice is under 5% of the total the on-slice labels are dropped (they overlapped, "warn 8%" over "debug 6%") and the legend shows value and percent for every slice.
- Visualize time axis: the last tick label is no longer clipped at the right edge (a tick whose label would not fit is dropped, so an 8 h range ends on 13:00), and Line / Area no longer slope down to 0 over an empty partial edge bucket.

DECISIONS (append to D49 / D47 area): R2-VIZ-POLISH. (1) **Pinned editor footer**: the dimension editor footer is `position: sticky; bottom: 0` inside the scrolling Dimensions column (all editors share `DimensionEditor`), with an opaque background and a top border. (2) **Pie labels**: Grafana 13's piechart options (`displayLabels` name / percent / value, legend `values` percent / value, `pieType`, `sort`) have no label rotation, no per-slice label switch and no decimals for the percent. So `pieDisplayLabels` returns `[]` for the whole pie when any non-empty slice is under 5% (`PIE_LABEL_MIN_SHARE`), else `['name','percent']`; the legend always has `['value','percent']`. Kibana's two-decimal percent stays unreachable (Grafana's own formatting). (3) **Time ticks**: tick labels are left-anchored at the tick, so `fitTimeTicks` drops ticks whose estimated label width (6.5 px per character + 3 px) passes the chart's right edge (the date row moves to the next tick if the first one is dropped); rotated labels (end-anchored) are not filtered. (4) **Partial edge buckets for Line / Area**: a partial first / last bucket in which every plotted series is 0 (a zero-filled sliver, for example a picker range ending 1 s past a round hour) is not drawn, so the line ends on the last bucket with data; a partial bucket with real data is still plotted at its actual value and shaded, as Kibana does. Bars are unchanged.

TESTING rows: | Area | Test |
|---|---|
| fitTimeTicks drops the clipped last tick (14:00 to 13:00), keeps date row | `src/lens/__tests__/vizPolish.test.ts` |
| pieDisplayLabels hides labels for slices under 5% | `src/lens/__tests__/vizPolish.test.ts` |
| e2e: no time tick label past the chart's right edge | `tests/features/parity-xychart.spec.ts` (time axis) |
| e2e: pie legend shows percent | `tests/features/parity-charts2.spec.ts` (pie) |
| Manual (not automated): at 1440x860 the Top values editor keeps Remove / Close visible | Visualize, click a Top values bucket |

## D56 — Round 2 fixes: healthcheck, stale histogram, dashboard panels, tooltip, intervals, JSON times (R2-FIXES)
Round 2 #3: Grafana's table footer "Count" counts the rows the panel received, so with a row-capped query it read as the number of matches. Removed; the cap (1,000, `EXPORT_TABLE_LIMIT`) is in the panel description and the table paginates (`enablePagination`, Grafana 13 table option). A true total would need a second query per refresh; Open in Discover gives it. Round 2 #10: `$__timeInterval` follows the query's interval, which Grafana derives from the panel's max data points (default: panel width in px, ~1,000+), giving 1–4 events per bar; 60 matches Discover's auto interval (3 h on 7 days, 5 min on 4 h). Round 2 #16 (Other in two passes) stays deferred per D52: the top-N CTE is needed with or without Other, and Other measured no extra cost at 50M rows.

DECISIONS: Round 2 #3: Grafana's table footer "Count" counts the rows the panel received, so with a row-capped query it read as the number of matches. Removed; the cap (1,000, `EXPORT_TABLE_LIMIT`) is in the panel description and the table paginates (`enablePagination`, Grafana 13 table option). A true total would need a second query per refresh; Open in Discover gives it. Round 2 #10: `$__timeInterval` follows the query's interval, which Grafana derives from the panel's max data points (default: panel width in px, ~1,000+), giving 1–4 events per bar; 60 matches Discover's auto interval (3 h on 7 days, 5 min on 4 h). Round 2 #16 (Other in two passes) stays deferred per D52: the top-N CTE is needed with or without Other, and Other measured no extra cost at 50M rows.

## D55 — Performance: no repeated queries for links with q= (PERF-URLQ)
PERF-URLQ. Root cause: the one-shot "reconcile" effect in LogsExplorer (added so a search naming a Map key / JSON path still resolves after discovery) re-issued fetchLogs and fetchVolume whenever the page opened with a search or filters, whatever they contained. The first list run was a newest-first windowed search (1 h, 6 h, 30 h windows when few rows match), so the re-run cancelled it mid-widening and repeated every window: 15 requests (6 list, 2 histogram) with `q=SeverityText : error` against 9 without. Fix: fetchLogs/fetchVolume record the SQL they issued; the reconcile compiles both queries with the discovered index and re-runs only the one whose SQL differs (`src/pages/_discoveryReconcile.ts`). The first query is never delayed; results are unchanged because an unchanged SQL string yields identical rows. Note the list may still send several requests per load by design (windowed search widening until 200 rows), each window once. Visualize already waits for discovery (`fieldsLoading`) and keys its effect on the query inputs, so a chart opened with `q=` + a lens sends exactly one chart query; pinned by the e2e spec.

DECISIONS: PERF-URLQ. Root cause: the one-shot "reconcile" effect in LogsExplorer (added so a search naming a Map key / JSON path still resolves after discovery) re-issued fetchLogs and fetchVolume whenever the page opened with a search or filters, whatever they contained. The first list run was a newest-first windowed search (1 h, 6 h, 30 h windows when few rows match), so the re-run cancelled it mid-widening and repeated every window: 15 requests (6 list, 2 histogram) with `q=SeverityText : error` against 9 without. Fix: fetchLogs/fetchVolume record the SQL they issued; the reconcile compiles both queries with the discovered index and re-runs only the one whose SQL differs (`src/pages/_discoveryReconcile.ts`). The first query is never delayed; results are unchanged because an unchanged SQL string yields identical rows. Note the list may still send several requests per load by design (windowed search widening until 200 rows), each window once. Visualize already waits for discovery (`fieldsLoading`) and keys its effect on the query inputs, so a chart opened with `q=` + a lens sends exactly one chart query; pinned by the e2e spec.

## D54 — Performance: map-key samples from the latest hour (PERF-SAMPLES)
PERF-SAMPLES. `buildDiscoveryWindows` now yields ordered windows: `recent` (last 1 h before `$__toTime`, with a 25 h coarse-partition bound), `range`, `wide` (7 d); windows the range already covers are skipped. `fetchMapKeys` walks them only while the sample found no keys AND is not full (`total < 500`); the key query emits a `''` sentinel key so `total` is visible for a sample that has rows but no keys, which is how "empty column" is told apart from "window had no rows". Measured (docker ClickHouse, medians of 3, 7 d range, `ORDER BY Timestamp DESC LIMIT 500`): perf_logs_50m before/after ResourceAttributes 404 -> 30 ms, LogAttributes 353 -> 26 ms, ScopeAttributes 329 -> 19 ms; perf_logs_1m 43/30/24 -> 15/20/14 ms; spec_logs 12/13/10 -> 9/9/10 ms. Same keys found on all three tables (3/4/0 on perf, 3/3/0 on spec_logs). No-ORDER-BY was measured too (24-28 ms warm) but rejected: with ORDER BY (ServiceName, ...) it returns the first service's oldest rows, biasing the key set. SAMPLE was not used (no sampling key on these tables). Trade-off: a sparse key present only in rows older than the latest hour of a full (500-row) recent sample is not discovered by the page-load sample (it still shows in the per-column popover, which uses the page filters and range); a column whose recent window is full of empty maps is treated as empty. Deferred: remember per-table "empty column" across time-range changes.

DECISIONS (paragraph): PERF-SAMPLES. `buildDiscoveryWindows` now yields ordered windows: `recent` (last 1 h before `$__toTime`, with a 25 h coarse-partition bound), `range`, `wide` (7 d); windows the range already covers are skipped. `fetchMapKeys` walks them only while the sample found no keys AND is not full (`total < 500`); the key query emits a `''` sentinel key so `total` is visible for a sample that has rows but no keys, which is how "empty column" is told apart from "window had no rows". Measured (docker ClickHouse, medians of 3, 7 d range, `ORDER BY Timestamp DESC LIMIT 500`): perf_logs_50m before/after ResourceAttributes 404 -> 30 ms, LogAttributes 353 -> 26 ms, ScopeAttributes 329 -> 19 ms; perf_logs_1m 43/30/24 -> 15/20/14 ms; spec_logs 12/13/10 -> 9/9/10 ms. Same keys found on all three tables (3/4/0 on perf, 3/3/0 on spec_logs). No-ORDER-BY was measured too (24-28 ms warm) but rejected: with ORDER BY (ServiceName, ...) it returns the first service's oldest rows, biasing the key set. SAMPLE was not used (no sampling key on these tables). Trade-off: a sparse key present only in rows older than the latest hour of a full (500-row) recent sample is not discovered by the page-load sample (it still shows in the per-column popover, which uses the page filters and range); a column whose recent window is full of empty maps is treated as empty. Deferred: remember per-table "empty column" across time-range changes.

TESTING rows: | Area | Case | How |
|---|---|---|
| Unit | recent/range/wide window SQL, window list skips covered windows | perfMetadata.test.tsx |
| Unit | full sample with no keys is not retried (one sample for an empty column) | perfMetadata.test.tsx |
| Unit | sparse sample (no rows) widens range -> 7 d | perfMetadata.test.tsx |
| E2E | perf-metadata.spec.ts: map-key samples still time-bounded (now matched on `mapKeys(m)`) | playwright (coordinator) |

## D53 — Performance: newest-first windowed document search, n-gram text index for wildcards (PERF-SEARCH)
PERF-SEARCH (issues #4, #7). Windowing is done by narrowing the time range rather than rewriting SQL: a window is always a suffix of the range, so "window returned `limit` rows" proves they are the newest `limit` rows of the range (also with OFFSET, since the window then holds at least offset+limit rows); fewer rows means widen. Windows 1 h x6 up to 4 queries total with the full range as the last, collapsing when a window would cover half the range or more. Load-more starts from the width that last filled a page. The windows re-scan their overlap (geometric, so at most about 1.2x the final window) in exchange for needing no de-duplication at window edges. Not windowed: non-time and ascending-time sorts, raw SQL, no time field. First window size from the histogram buckets was not done: the histogram runs in parallel and its result is not available when the list starts, and waiting on it would delay the first rows. Text index: only `ngrambf_v1` on exactly `lower(col)` is used, because it is the one form that is row-for-row the same as the current case-insensitive substring match. `hasToken` / `tokenbf_v1` / `text` match whole tokens (`*Timeout*` must also match `ReadTimeoutError`), and an index on the plain column serves case-sensitive LIKE only; both would change results, so they are parsed but unused. The same rewrite applies to bare unquoted terms (also ILIKE substring). Indexes are never created by the plugin.

Deferred: - First window sized from histogram bucket counts (the histogram is not available when the list starts).
- Ascending time sort windowed from the oldest end.
- `tokenbf_v1` / `text` index forms (`hasToken`, `multiSearchAny`) for whole-word searches; they are not equivalent to the substring match, so would need a distinct whole-word operator.
- Index detection is not threaded into dashboard panel export / Visualize / alert SQL (they keep ILIKE).

## D52 — Performance: ClickHouse dev memory config that recovers, chart result reuse, windowed surrounding documents, histogram axis numbers (PERF-QUERIES)
**#1 ClickHouse memory (config only; the running container keeps its hand-set 3.5 GiB / 4 GiB until recreated).** Research basis (ClickHouse 26.x behaviour from the docs and source as I know them; not re-verified against the 26.3 image, docker was off limits): the server-wide memory tracker compares `max_server_memory_usage` with the larger of its own tracked allocations and the process RSS, refreshed by the asynchronous-metrics thread, so memory that is resident but no longer tracked still counts. jemalloc keeps freed pages as dirty / muzzy pages and returns them after `dirty_decay_ms` / `muzzy_decay_ms` (image default 5 s, background thread on), so RSS lags tracked memory and an interrupted heavy query leaves it above the cap; with a 2 GiB cap and a 2.28 GiB RSS every allocation, including the healthcheck's, was refused. `mmap_cache_size` is a file count (256), not bytes, and the uncompressed cache is 0, so neither explains the drift; the userspace page cache is off by default; the mark / index caches are already capped (about 0.45 GiB together). `max_server_memory_usage_to_ram_ratio` (0.9) only lowers the cap when the cap is 0 or above ratio times the RAM the server sees (cgroup limit), so it is pinned explicitly. Chosen: steady RSS (about 1 GB, 2.3 GiB seen after a reaped run) < cap 3.5 GiB < `mem_limit` 4 GiB, so drift cannot cross the cap and the kernel OOM line sits above it; 0.5 GiB headroom for untracked memory (stacks, jemalloc metadata). `MALLOC_CONF=background_thread:true,dirty_decay_ms:1000,muzzy_decay_ms:1000` (jemalloc merges it over the image's built-in options) makes idle RSS track tracked memory faster. Safety net: Docker never restarts an `unhealthy` container, so `restart: unless-stopped` alone would not help; the healthcheck exits with the client's code and, only on 241 (MEMORY_LIMIT_EXCEEDED), also runs `kill 1`, which ends the server and lets the restart policy bring it back (data is on the volume; startup failures, refused connections and other errors only report unhealthy; `start_period: 30s`). Unverified, to check when the stack is next recreated: the client really exits 241 for that error, and `kill 1` is permitted for the healthcheck user.

`docs/dev/CONTEXT.md` (not edited by this agent, per the rules) should replace its "ClickHouse gotcha" bullet and the `.e2e-lock` restart wording with: the cap is now 3.5 GiB under a 4 GiB container limit with auto-restart on MEMORY_LIMIT_EXCEEDED; a manual `docker restart clickhouse-observe-grafana-dev-clickhouse-1` is only needed for a container that predates this compose file (recreate it with `docker compose up -d clickhouse`).

**#5.** The cache holds raw rows, not shaped data, so Bar / Line / Area (same SQL, different shaping) share an entry while anything that changes the SQL (dimensions, metrics, filters, search, time range, datasource) misses. Module-level LRU (`src/lens/resultCache.ts`, 8 entries, 60 s TTL), so it also survives leaving and re-entering Visualize within the minute. An absolute time range keeps the same key; a relative one that resolves to a new `now` is a new key, so stale data is not served for it. Refresh (a nonce in the effect deps) skips the lookup and overwrites the entry. Errors are never cached. The "keep drawing the previous chart while the new one loads" path is unchanged.

**#6.** The old query bounded only one side of the anchor (`>=` for newer), so ClickHouse could still scan every later part. A two-sided window on both the time column and the partition column lets it prune parts and granules. Widening is client side in `useSurrounding` (`src/pages/ContextView.tsx`): it stops at the first window that returns the requested count, so sparse tables cost up to five cheap queries, dense ones one. Order and the tuple cut are unchanged, so results equal the unbounded query's. The anchor point lookup is unchanged. Not measured at 50M rows (no docker); expected cost is proportional to the window, not the table.

**#8 not implemented.** A single pass (aggregate by date x term once, rank in an outer query or `WITH TOTALS`) is not correct in general: the top-N is ranked on the whole filtered set by the chosen metric (count, or any metric: unique count, average, percentiles, last value), and the Other bucket must re-aggregate every non-top term per date bucket. That is only possible from (date, term) partials for additive metrics (count, sum, min, max); averages, unique counts and percentiles would need aggregate-state columns (`-State` / `-Merge`) and change the row shapes that `shapeLensRows`, WITH FILL and the legend ordering depend on. `WITH TOTALS` yields one grand total row, not a per-term global rank, so it cannot pick the top N. A single pass also groups by date x term for all terms at once (memory grows with term cardinality x buckets), which the CTE form avoids by restricting the main scan to N terms when Other is off. The CTE scan reads one column of the same table, so it is mostly page-cache warm for the second pass. A future additive-only fast path (count / sum) is possible but doubles the compile branches for a saving of at most the CTE time; deferred.

**#9.** The formatter moved to `src/utils/axisNumber.ts` (re-exported from `XyChart.tsx`, so existing imports keep working) and `VolumeHistogram` uses it for the y-axis ticks. Tooltips keep their existing compact format.

Deferred: - #8 single-pass Top values (see Decision).
- #5 / #6 timings at 50M rows were not measured (no docker).
- Tooltips of the Discover histogram still use the compact format.

## D51 — Performance: shared metadata cache, no duplicate or default-view schema queries, time-bounded map-key samples, lazy trace probe (PERF-METADATA)
PERF-METADATA. One metadata layer (`src/sql/metadataCache.ts`): an in-flight promise cache keyed by datasource + database + table + kind (+ JSON column), 10 min TTL, rejections never cached, `invalidateMetadata` on refresh. Cause of the duplicates: App.tsx ran a full `useFieldDiscovery` for the active view for the prune-column detection while LogsExplorer / LensPage ran the same discovery again (two independent per-hook caches that raced; map keys were also keyed by a time bucket that differed between the two). App now calls it with `columnsOnly` (columns + prune detection, no JSON/Map, no re-run on time change) and the page owns the field lists; both share one `system.columns` through the metadata layer. App's initial active view honours a `ds` URL param that names a known view, so the default view's schema is never fetched first. `SELECT '' AS traceID` is the probe that reads the "View trace" data-link template the ClickHouse datasource attaches to a column named `traceID`; it is needed only to build trace links in the detail drawer, so it is now lazy (first `getTraceHref` call). JSON paths were deliberately left unfiltered: `buildJsonPathsQuery` relies on ClickHouse 25.12+ answering `distinctJSONPaths` from part metadata only when the query has no WHERE (a filter was measured 5x slower), so bounding it would trade a fast path for a slow one on current servers; the duplicate is removed instead (2 -> 1).

Deferred: - JSON-path discovery stays unbounded (see Decision); a time-bounded variant needs a measurement on a pre-25.12 server and on perf-50m.
- `CreateDataViewModal` / `TimeFieldSelect` still issue their own `system.columns` (wizard-only, not part of page load).

## D50 — Kibana parity: shared saved searches, breakdown back to Discover, Copy column (PARITY-MINORS)
Shared store: Grafana dashboards tagged `observe-saved-search`, payload in a custom top-level `observeSavedSearch` field, in the General folder. Chosen over plugin jsonData (needs admin to write), over a folder (creating folders needs more rights than creating a dashboard, and a fixed folder uid would have to be bootstrapped) and over user preferences/localStorage (not shared). Tag search (`/api/search?tag=`) lists them with the viewer's own permissions, so access control, audit history and delete rights are Grafana's. Cost: one GET per shared search on menu open (capped at 100). Legacy local searches are listed together, not migrated automatically (migration would publish private searches without consent). Title includes the generated id so equal names never collide (`name-exists`). Breakdown handoff: first terms bucket whose field is a `col:` field; map keys/expressions get none.

Deferred: - Editing/renaming a shared search in place; "migrate local searches to shared" action.
- Folder/permission choice for shared searches (General folder only).

## D49 — Kibana parity: pie, metric and table polish, Other by default, editor layout, export colours, Inspector (PARITY-CHARTS2)
Pie is drawn by Grafana's piechart with one field per slice so each gets a fixed colour; Grafana's percent label has no decimals option, so "NN.NN%" is "NN%". Export colours use the series of the chart on screen at save time (names are data, unknown to the pure builder).

Deferred: - Pie percent with 2 decimals (Grafana label limitation); pie panels in dashboard export are not coloured per slice.
- Row-number column (none is drawn).

## D48 — Kibana parity: map keys as fields, empty and invalid states, filter groups, field statistics, unknown-field warning (PARITY-FIELDS)
PARITY-FIELDS. (1) **Map keys published into `fields`** (reversing the earlier "keys stay on demand" rule): a separate Phase D in `useFieldDiscovery`, after columns / tuples / JSON, never blocking, unfiltered latest-500-rows sample so the list does not change with the search; sorted then capped (100 per column, 6 columns). Bare-name resolution still excludes Map fields (`byName`), so KQL needs the `Column.key` form as before. The container row and the filter-scoped key popover stay. (2) **Groups are one level**: a pill field `group` + `groupOp`, not a tree; OR groups combine into one condition at the position of the first enabled member; AND groups are display-only. Members are kept adjacent by the helpers, so rendering is a run of same-group pills. Grouping is done from the pill menu ("Group with next filter") rather than drag and drop. (3) **Stale results**: a failed list query clears `rows`; a syntax error refused by the search bar sets `invalidQuery` and the grid is replaced by the error (rows are kept underneath and return when a valid query is committed). The histogram is not marked stale. (4) **Entire time range** ends 1 s after the latest event (picker precision). (5) **Blank values**: only for real columns; for Map keys ClickHouse returns `''` for an absent key so "empty" stays "missing".

Deferred: - Mark the histogram stale after an invalid query; drag-and-drop grouping; nested groups.
- Map-key fields are an unfiltered sample: keys absent from the latest 500 rows are not listed (typing `Col.key` still resolves).

## D47 — Kibana parity: Visualize tooltip, Line unstacked, brush across bars, stable colours, axes, number format, legend colours (PARITY-XYCHART)
PARITY-XYCHART (Kibana 9.5 side-by-side comparison of the Visualize XY chart). (1) **Line has no stacking**: rather than make Stacked work for lines, Line follows Kibana — no sub-type control, always unstacked in the chart, `panelSpec` and panel export. The stored `subType` is kept (not cleared) so Line → Bar / Area restores it and old `line` + `stacked` URLs load unchanged; `chartTitle` never adds a sub-type to Line. (2) **Colours by value**: each breakdown series' colour key (`seriesColorKey`: its name, synthetic Other / (missing) prefixed so a real value spelled "Other" differs) hashes with FNV-1a to one of the palette's first 10 colours (`assignColorSlots`); series are placed in legend order, so on a collision the larger series keeps its colour and the next takes the next free one, beyond 10 the rest of the palette. A value alone (after a click-filter) always gets its own hash slot. Series without a breakdown keep their position colours (metric order is the user's). Precedence: legend choice (`style.colors[name]`) > metric colour (non-breakdown series) > automatic. The dashboard export still uses Grafana's palette by position (no per-value override yet). (3) **Order**: `orderSeries` in `shapeLensRows` sorts a Top values breakdown by its rank (count total of the first metric, the rank metric's total for Custom metric, alphabetical for Alphabetical, in the rank direction), synthetic series last, several metrics of one value kept together; other breakdown kinds keep the query's order. It changes `LensResult.series` order for everything that reads it (XY, the click / legend handlers index into the same array, so they stay consistent). (4) **Ticks**: d3-style `tickStep` (span / count rounded to 1 / 2 / 5 / 10 × 10ⁿ, `integer` floors the step at 1 when every plotted value is whole) with about five ticks (fewer on a short plot); `valueDomain` rounds outward to that step in two passes. Custom bounds keep their exact ends. (5) **Time ticks**: local-time round steps chosen so ticks are ≥ 80 px apart; positions on bucket starts (the band's left edge) like Kibana; the date row under the first tick and at each date change. The automatic bottom-axis title is empty for a date histogram X (`autoAxisTitles`), so Style → Auto stays "the automatic title" and Custom still works; exported time-series panels had no category-axis title anyway (D40). Partial buckets: the first bucket starting before `from`, the last ending after `to` (bucket width from the query's interval). (6) **Brush**: the mousedown handler moved from the background rect to the `<svg>`, so a press on a bar starts it too; it only becomes a brush after 4 px of movement, and the click that ends a brush is swallowed (flag cleared on the next tick). (7) **Tooltip**: state `{xi, si, px, py}` from pointer position (band index; the bar segment containing the pointer, or the nearest line point within 24 px), rendered as an absolutely positioned `role="tooltip"` div with `pointer-events: none`, flipped to the left in the right half; focus / blur of a mark drive the same state. The native `<title>` on marks was removed (annotations / reference lines keep theirs). (8) **Numbers**: `formatNumber` (`en-US` grouping, up to 3 decimals, Kibana's `0,0.[000]`) for values and accessible names; `formatAxisNumber` abbreviates only ≥ 1M. A metric's own value format still wins. (9) **Type switch flash**: `LensPage` keeps the last result with the state it was shaped for and a `baseKey` (the query key without chart type / sub-type); while a new query runs and the base key matches, it draws the old chart (`data-testid="lens-chart-stale"`, `aria-busy`, not interactive) instead of the spinner. Any other change (fields, filters, time) still shows the spinner, so tests that wait for new data are unaffected.

Deferred: - **Dashboard export colours**: exported Grafana panels still colour series by position (Grafana's classic palette); per-value overrides (`fieldConfig.overrides` by name) for the stable colours and the legend choices would make dashboards match. Easy follow-up in `src/lens/panelExport.ts` using `assignColorSlots`.
- **Pie / Metric / Table** don't use the stable colours yet (Pie goes through Grafana's piechart by position): reuse `assignColorSlots` + `seriesColorKey` from `src/lens/render/seriesColors.ts`.
- Tooltip on touch devices (no hover); the tooltip lists at most 20 series ("+N more").
- Kibana's multi-layer time axis shows the date row under every day boundary of the visible range; ours does the same only at tick positions (the first tick of a new day).
- Partial-bucket shading uses the query's bucket width; calendar months / years use the approximate width (`bucketMs`).

## D46 — Kibana parity: Save and return, Discover dashboard export, Share in Visualize, short links (PARITY-DASHBOARDS)
PARITY-DASHBOARDS (Kibana 9.5.6 comparison, user request 2026-11-19). **Save and return:** the panel-menu link adds the dashboard uid, panel id and the dashboard's time (`dash`, `panel`, `dfrom`, `dto`) to the Visualize URL, validated in `readDashboardReturn` / `editInVisualizePath`; nothing else about the session changes (they are not part of the remembered search context or the share link). Visualize loads the dashboard once on entry (`loadReturnTarget`): its panel title / description prefill the dialog and its `version` is the optimistic lock — the save replaces the panel by id in the JSON loaded at entry (`replacePanelInDashboard`, rows included) and posts it with `overwrite: false`, so Grafana answers `412 version-mismatch` if the dashboard changed since; we explain it rather than merging. The dialog is kept (Kibana saves directly) so the title can still be changed; `Save as new` is the old flow. A library-panel reference replaced this way becomes an inline panel (updating the library element would change every dashboard using it). **Discover → dashboard:** a new dashboard gets Discover's range (relative strings kept); existing dashboards keep theirs. The logs panel stays a Grafana `table`: the `logs` panel shows one text line per document and hides the other fields behind a details toggle, so Discover's chosen columns can't be shown side by side; the table gets Discover's columns through one `organize` step over the grid projection, fixed widths for Time / Level / Service / Trace, wrapped Message and a footer row count (of the rows shown — the panel keeps Discover's 200-row limit, so it is not the total hit count). "Open in Discover" uses the same panel-menu extension pattern as Edit in Visualize (`observeDiscover` on the target, the Discover URL parameters minus time, filtered and capped; Discover sanitizes them as a shared link). **Legends:** Grafana's `partitionByValues` labels each series field with the split value and names it `<field> <value>`; a rename before partitioning didn't survive in the comparison Grafana, so split time series keep the metric aliases and set `displayName` by override (`byName m<i>` → `${__field.labels.b1}`, or `… · <metric>` with several metrics); per-metric appearance overrides match the alias in that case. The volume panel does the same with `${__field.labels.level}`. **Empty buckets:** Grafana fills nothing for a table-format query and `insertNulls` needs a fixed interval, so count-only charts gap-fill in SQL with `WITH FILL`, the breakdown columns leading so ClickHouse fills per breakdown value (`use_with_fill_by_sorting_prefix`, default on since 23.x); other metrics keep gaps. **Short links:** Grafana's `/api/short-urls` with the path relative to the root; the dialog shows the full link until the short one arrives and falls back to it on any error. **Saved searches button:** secondary + folder icon + caret, no tooltip.

Deferred: - Kibana's direct (no-dialog) Save and return, and updating a library panel's element on Save and return.
- A total hit count on the exported logs panel (needs a second query / a stat panel); the footer counts the rows shown.
- Legend names for category charts with a breakdown and several metrics (`joinByField` path) — unchanged.
- Gap filling for non-count metrics in saved panels (Grafana `insertNulls` only with a fixed interval).
- Storing the time range when adding to an existing dashboard (Kibana's "Store time with dashboard" option).
- Short-link expiry / cleanup (Grafana's own policy applies).

## D45 — Kibana parity: document paging, column resize and menu, sidebar, sort tie-break, context view, single-document link (PARITY-GRID)
PARITY-GRID (Kibana 9.5 comparison, grid / document panel / context view / field popover). Document navigation walks the loaded rows (`rows`, 200 initially) rather than the grid page, like Kibana's flyout over its sample; stepping past the last loaded row calls the grid's own `ensureRows` and the grid page follows the open document (`src/pages/_docNav.ts`). Keyboard: ←/→ (Kibana's flyout keys), ignored in text inputs and for events from portalled popovers; Escape closes; the panel focuses itself on mount, and the grid returns focus to the row's button when the selection clears and focus would otherwise land on `<body>`. Column widths are part of `SelectedColumn` (`width?`), so they travel with `cols` and saved searches like order does; the queries use `stripColumnWidths` behind a string-keyed memo, so a resize never re-runs anything. Widths are applied as width/min/max on the header and cells plus a capped content box (table cells treat width as a hint). The header name opens a menu (not a sort): sort direction is explicit (`SET_SORT` gained `dir`), which made the header-click toggle unnecessary. Non-time sorts add `, <time> DESC`. `ADD_COLUMN` refuses a column whose expression is already shown, except the core time column (a converted time field shows a converted value). The sidebar min width (200 px) and `min-width: 0 !important` on the results / table panes override `useSplitter`'s inline `min-width: min-content`, which was what let a wide grid push the sidebar to its 60 px floor. "View single document" reuses the surrounding-documents anchor (epoch-ns timestamp + `cityHash64` row id) instead of inventing a second identity; the page navigates in the same tab (an async anchor lookup before `window.open` would be popup-blocked). The JSON tab converts only the mapped time column and `__timestamp` (epoch ms → ISO; ClickHouse DateTime text keeps its fractional digits). Map keys: one click from the opened key list (a per-key ⊕), not from the sidebar row itself — keys are only known after the on-demand query, and another agent may flatten Map keys into the field list. Popover caption: "sample records" only when the sample reached its cap (5,000 stats / 500 keys).

Deferred: - Item 10 (chart caption overlap in the detail panel) — handled by another agent.
- Map keys as one click directly from the sidebar row: needs the keys in the field list (another agent may flatten Map keys); here it is one click from the opened key list.
- Header menu: Copy column (all values) and Edit data view field; header line limits.
- The document panel's width is the existing splitter (persisted per viewer), not a separate drag handle on the panel edge.
- "View single document" opens in the same tab (Kibana: new tab).

## D44 — Kibana parity: histogram brush, inclusive counts, intervals and axis, refresh off, no default breakdown (PARITY-HISTOGRAM)
Kibana parity for the Discover histogram and time (comparison against Kibana 9.5.6 on the same fixture, 2026-11-19). (1) **Brush:** `brushRange` (`src/components/_histogramInterval.ts`) maps the dragged pixels to time inside each bar slot (bar `i` plus a fraction of its width; linear for fixed-width buckets), clamps to the drawn extent, rounds outwards to whole seconds and enforces a minimum width of max(1 s, one pixel of time). Whole seconds because the ClickHouse datasource's `$__fromTime` / `$__toTime` are second precision (`toDateTime(intDiv(ms, 1000))`): a millisecond `to` would silently drop up to 999 ms of rows while the caption claimed them. Switching every query to the `_ms` macros was not done here (wide SQL churn: Discover, Lens, alerts, panel exports). The Visualize XY brush (`src/lens/render/XyChart.tsx`) has its own linear pixel→time mapping (no snapping) and shares no code with this one; it still emits millisecond times. (2) **Inclusive end:** SQL was already `<= to`; `fillEmptyBuckets` now keeps any bucket the query returned, including one starting at `to`, and still adds no empty filler there. Counts that change: a range whose end instant holds a row gains it (e.g. a one-day window on the fixture, midnight to midnight, is 5,761 rows, not 5,760; whole-fixture counts are unchanged because the last fixture row is 23:59:45). (3) **Intervals:** auto steps gained 15 min, 3 h, 12 h; `resolveInterval` scales a fixed second/minute/hour/day interval above `MAX_BUCKETS` (1,000) to the smallest auto step that is a multiple of the unit and fits, returned as `SECOND × n` with `scaledTo`; week/month/year are calendar widths and never scaled. The Visualize hand-off still carries the chosen unit (Lens applies its own interval rules). (4) **Ticks:** `timeTicks` (`src/components/_histogramTicks.ts`) picks the finest round step whose labels fit (≥ 80 px apart and label width + 16 px), aligned in the browser's zone (days step by calendar days so DST can't move midnight ticks); second lines at most one per ~100 px. Calendar-unit buckets keep index-based date labels. (5) **Partial buckets:** `isPartialBucket(start, width, range)` = starts before `from` or ends after `to` (a bucket ending exactly at `to` is whole). (6) **Defaults:** breakdown default is `none` (derived; `bd` wins); auto-refresh default paused, URL `refresh` validated, encoded only when on. (7) **`bd` normalisation:** `resolveBreakdownField` accepts the exact id or `col:<id>`; once discovery has settled for the URL's own view (`fieldsFor === discoveryKey(config)`, not loading, fields present) an unresolved id is cleared, which drops it from the URL; junk never decoded in the first place.

Deferred: - Millisecond-precise time bounds (`$__fromTime_ms` / `$__toTime_ms` everywhere). Brush and click ranges are whole seconds, so nothing is lost today; sub-second ranges typed in the picker are still truncated to the second by the datasource macros.
- Kibana's red "now" line on the histogram.
- Visualize XY brush: not touched (owned by the XY-chart work); it maps pixels to milliseconds without snapping, so it doesn't have the snapping bug, but its times are not rounded to whole seconds.
- A scaled interval is not carried into Visualize as the scaled width (Explore in Visualize passes the chosen unit; Lens decides its own buckets).
- The field popover's "sample records" wording when every row was used (finding in the same comparison; belongs to the field-popover work).

## D43 — Kibana comparison fixes: Edit in Visualize, parked dimensions, default time range (COMPARE-FIXES)
Kibana comparison fixes (user requests, 2026-11-19). (1) **Parked dimensions:** `LensState.parked` = `{ chartType, subType?, buckets, style?, layers? }`, written by `switchChart` for whatever the target can't show (a dropped date histogram always; other buckets only when the target is Metric / Pie) and read back on the next switch (a parked date returns to X, other buckets after the visible ones; Style / layers only on XY). `chartType` is the last chart that could show them, so a time field dropped on Metric goes back there (`addTimeBucket`, used by both the workspace drop and bucket slots). Parked state rides in the `lens` URL param: `cleanParked` keeps known chart types, at most 8 buckets through the same `cleanBuckets` as visible ones, and `cleanStyle` / `cleanLayers`; `sanitizeLens` drops parked buckets and computed lines on fields the view lacks; `queryShape` strips it, so parking never re-runs the query. (2) **Edit in Visualize:** the panel keeps its Visualize state as URL parameters on its query target (`observeVisualize`), not a separate store, so it survives dashboard export / import and needs no backend; a `grafana/dashboard/panel/menu` link extension (declared in plugin.json) shows only when a target has it. Dashboard JSON is untrusted: `editInVisualizePath` passes only `lens`, `q`, `filters`, `ds`, caps the value at 16,000 characters, always builds the path under the plugin's own route, and Visualize decodes / sanitizes it like a shared link. Time comes from the dashboard, as in Kibana. (3) **Default time range:** `jsonData.defaultTimeRange` (admin config), cleaned by `cleanDefaultTimeRange` (strings ≤ 64, both parse with Grafana dateMath, from < to, else the last hour) and provided by App through `DefaultTimeRangeContext`. Kibana's comparison stack opening on the data was its `timepicker:timeDefaults`, not an automatic data-range search, so the equivalent here is the same kind of setting. (4) The Visualize toolbar's `database.table` label is gone; the active table is in the picker's `title`.

Deferred: - Kibana's "Save and return" from Visualize back to the dashboard (replacing the original panel in place); Edit in Visualize opens a fresh Visualize session and saving adds a new panel.
- An automatic "time range with data" when the default range is empty (Kibana doesn't do it either; its Discover offers a "search entire time range" action, not implemented).

## D42 — Keyboard and accessibility (SHARED-A11Y-01)
SHARED-A11Y-01 (#33). Grafana's own components (Modal, Drawer, Dropdown / Menu, Combobox, Toggletip) already trap or manage focus and close on Escape, so they are kept as they are; only Toggletip gets a `role="dialog"` wrapper because it sets no role. The plugin's custom Portal popovers share one hook, `usePopoverDialog` (`src/components/a11y/dialog.tsx`): role dialog, the Kibana hint as `aria-describedby`, Escape inside (respecting an Escape a child already used, e.g. an open Combobox list — downshift calls `preventDefault`) and on the page while focus is still outside, focus into the popover on the next frame unless a child focused something, and focus back to the opener (or a given element, e.g. the pill button) on close only when focus would otherwise be lost (on `<body>`), so a click on another control keeps its focus. The opener is captured during the first render, before any child effect can move focus. The inline dimension editor only reacts to Escape from inside (`escapeFromPage: false`), so Escape in another popover or the Inspector drawer does not also close it. Menus use `role="menu"` / `menuitem` with arrow-key movement (`moveMenuFocus`); the filter pill menu's buttons became menuitems (e2e page object updated). Keyboard drag and drop (`src/lens/keyboardDnd.ts`) follows Kibana: a separate focusable handle per field (the row stays the mouse drag source), targets computed from the current chart on every key (same set as the mouse drop zones, same `onAdd` / `addToGroup` calls), focus stays on the handle while lifted, blur cancels, messages through a polite live region. Discover keeps its button alternatives instead of a keyboard drag mode: Add as column (field → grid), Move left / right (column reordering) and the tab menu's Move left / right (tab reordering). The grid keeps DOM focus on the grid element (D12) and points `aria-activedescendant` at the cursor cell; cells stay `td` (role cell) because e2e selects them that way.

Deferred: - A keyboard drag mode on Discover (field → grid column, column / tab reordering): the button alternatives cover the same actions.
- Moving dimensions between Visualize groups by drag (mouse or keyboard): still deferred from LENS-DIM-01.
- Focus trapping inside the custom popovers (Kibana traps; ours are non-modal, Tab may leave them; menus close on Tab).
- Grid cells as `gridcell` with row / column counts (`aria-rowcount`), and a ⌨ Keyboard shortcuts help popover (DISC-TABLE-01 toolbar).
- A full screen-reader pass (NVDA / VoiceOver) and an automated axe scan in e2e.

## D41 — Visualize reference line and annotation layers (LENS-LAYER-01)
LENS-LAYER-01 (#28). Extra layers are one optional list on the chart, `LensState.layers` (`src/lens/layers.ts`): `referenceLine` layers hold lines (static `value` or `computed: {op, field}`), `annotations` layers hold manual (`time`, optional `end`) or query (`query` KQL) annotations; at most 5 layers × 10 items. Untrusted input (URL, draft) goes through `cleanLayers` in `decodeLens`: known kinds and keys only, finite numbers, times within 1970–2200, an `end` only after its start, `#rrggbb` colours, labels capped at 120 characters (rendered as SVG text, never markup), queries capped at 1,000 characters, computed ops from a fixed list, ids `[A-Za-z0-9_-]{1,64}` (bad or repeated ids are replaced). The editors build every change through `cleanLayers` too, and the KQL / number / date inputs validate before applying. `sanitizeLens` drops computed lines whose field is not a discovered field (same rule as dimensions). Layers are display-only for the chart query (`queryShape` strips them); computed values and annotation events come from two separate queries (`useLayerData`, keyed on their own inputs, op `lensLayers`, so the Inspector's chart requests stay the chart's), and a failure just leaves those lines / markers out. Query annotations ignore the chart's own query and filters (Kibana's default "ignore global filters") and use the standard time conditions. Rendering stays in `XyChart`: lines on their value axis (the left one when no series uses the right), annotation markers only on a time X axis of a vertical chart, positioned within the buckets like the brush. Switching between XY types keeps layers; Metric / Table / Pie drop them. Export (`render/layerConfig.ts`): static left-axis lines → `fieldConfig.defaults.thresholds` with `custom.thresholdsStyle` (`line`, `dashed` when every line is dashed / dotted, `+area` when every line fills above); labels, computed lines, right-axis lines (when the chart has a right axis) and annotations have no panel-level Grafana equivalent and are not exported.

Deferred: - **Extra Visualization layer** (another series set with its own data view / chart sub-type): needs multi-query compilation, a second dimension editor and per-layer series merging in `XyChart`; the menu shows it disabled.
- **Layer settings ⚙ (random sampling)** for the data layer.
- Annotation extras from Kibana: "ignore global filters" toggle (always on), text / tooltip fields from the matched documents, icons and line width; grouping of dense query markers.
- Reference line extras: icon, text position, line width; a computed line with Filter by / percentile.
- Dashboard export of annotations (Grafana annotations are dashboard-level queries or stored events) and of computed / labelled reference lines.
- Annotations on horizontal bars with a date axis.

## D40 — Style and Legend panels (LENS-STYLE-01)
LENS-STYLE-01 (#27). Style is one optional chart-level object, `LensState.style` (`src/lens/style.ts`), display-only and separate from the per-metric appearance (format, colour, axis side — LENS-DIM-02). Axes are stored **by role**: `left` = the value axis, `bottom` = the category axis, `right` = the right value axis; horizontal bars draw the value axis at the bottom and the panel relabels the sections accordingly, so flipping orientation never moves settings between axes. Untrusted input (URL, saved chart, draft) goes through `cleanStyle` in `decodeLens`: only known keys with known values survive, numbers must be finite, custom bounds must be ordered (an inverted pair is dropped), the custom title is capped at 120 characters and rendered as SVG text (never markup), and a legend alignment must match its position (an inside corner is not an outside side). The panel builds every change through `cleanStyle` too, and bound inputs validate against each other before applying, so the UI can't store what the decoder would drop. Defaults reproduce the old chart except Kibana's automatic axis titles and Auto legend. Rendering stays in the custom `XyChart` (click / brush interactions); value scales (`scalePos`, `valueDomain`, `valueTicks`) are pure and unit-tested; marks are clipped to the plot so custom bounds can't draw over the axes. Log scales need a positive domain: values ≤ 0 sit at the bottom and a domain starting at 0 starts at 1. Grafana mapping (`render/styleConfig.ts`, used by panel export and `panelSpec`) degrades where Grafana has no equivalent: legend top / left → bottom / right, inside → bottom, grid → list, square-root scale → linear, Data bounds → Grafana's auto range, category-axis title / ticks on time series not configurable. Brushing is off for horizontal bars (no time axis along x). Switching between XY chart types keeps the style; switching to Metric / Table / Pie drops it.

Deferred: - Legend extras from Kibana (truncate / max lines, show values in legend, legend width).
- Per-series line style (curve, points, line width) and fill opacity.
- Category-axis label truncation settings.

## D39 — Table and Metric chart specifics (LENS-CHART-01)
LENS-CHART-01 (#26). Chart-specific roles are flags on the existing dimension lists, not new lists: a bucket's `pivot: true` puts it in *Split metrics by* (Table), a metric's `role: 'max'` puts it in *Maximum value* (Metric chart). `dimensionGroups` filters by the flag, a group's `tag` sets it when adding, and `switchChart` strips the flags when leaving the chart type that gives them meaning. This keeps compile.ts untouched: the SQL groups by every bucket and aggregates every metric exactly as before, and the pivot happens on the shaped rows (`tableColumns`, `src/lens/tableChart.ts`). Summary row / colour by value map to Grafana table field-config overrides matched by column name (`custom.footer.reducers`, `custom.cellOptions`), so sorting and resizing stay Grafana's. The Metric chart is drawn by `MetricTiles` (`src/lens/render/MetricTiles.tsx`) because Grafana's Stat panel has no secondary value or per-tile progress against another metric. Not done (deferred): the trend line under a tile (needs a second, date-bucketed query), filter-for/out actions on table cells (the Inspector's Data view has them), pivot in exported dashboard panels (Grafana's grouping-to-matrix transform handles one column field and one value only), summary label text.

## D38 — Share, CSV export, new session, alert rule (DISC-SESSION-01)
DISC-SESSION-01. Share builds the link from the current address bar (Discover keeps it in sync with `encodeLogsState`) restricted to the codec's own parameter names, so one-shot parameters (trace hand-off) and anything else on the URL are never shared; "absolute" only rewrites `from` / `to` to the epoch-ms bounds the page shows. "Unsaved changes" has no session-object to compare against (saved searches are the sessions), so it means "no saved search of this view has the same search, filters (ids ignored), column choice and sort"; the comparison uses the user's raw column choice (`[]` = view defaults), as Saved searches store it. CSV export re-runs the grid query (grid projection, same columns and sort) with a 10,000-row limit instead of dumping the 200 loaded rows — Kibana exports the whole search up to a limit; cells follow the grid formatting (ISO time, JSON for maps / objects) and carry the OWASP formula guard. Create alert rule uses Grafana's own `/alerting/new/alerting?defaults=` hand-off (same as a panel's "New alert rule"), with a single-number count query (`SELECT count() AS value … WHERE <Discover conditions>`) so the threshold reads it without a reduce step; the query keeps `$__fromTime` / `$__toTime`, which the datasource fills from the rule's relative time range. New session is a full navigation to the Discover path with only `ds`, so every piece of page state starts fresh (no partial reset to keep in sync with the reducer). The menu lives in `SqlInspectorBar` beside Saved searches / Add to dashboard; LogsExplorer only passes one `session` prop.

Deferred: Save split button with `Save as` / `Reset changes` (belongs with the Saved searches menu, PLAN #30), `Open session` (the Saved searches menu already opens one), `Background searches` (no async search in this plugin; see SHARED-PERF-01), `Inspect tab` requests/responses (the diagnostics drawer covers timing and SQL). Pre-existing, not changed: Discover's "Add to dashboard" table/histogram panels don't escape `$` inside literals (Lens's export does).

## D37 — Discover session tabs (DISC-NAV-01)
DISC-NAV-01. A tab IS the Discover URL state of one exploration (the same params a shared link carries), so tabs reuse the URL codec and every existing URL behaviour instead of a second state model. `DiscoverTabsHost` (`src/pages/DiscoverTabsHost.tsx`) is the `logs` route: it owns the tab list (session storage `clickhouse-observe.discoverTabs`, per browser tab like pinned filters and the last search), reads the active tab from `_tab`, and renders `LogsExplorer` keyed by the tab id — LogsExplorer decodes its URL once at mount, so a tab switch is a navigation to the target tab's params plus a remount. LogsExplorer itself only gained two props: `tabId` (kept as `_tab` in every URL it writes) and `tabStrip` (rendered above the toolbar); every URL write is saved back into the active tab, so the last search context (#16c) and the shared search state follow the active tab without changes. Stored tabs are untrusted: on load each tab's params are decoded and re-encoded through `decodeLogsState` / `encodeLogsState` (filters through `sanitizeFilterPills`, columns later through `sanitizeColumns` in LogsExplorer, unknown views and params dropped, inbound-only trace params dropped), ids must match `^[a-z0-9]{4,24}$`, titles are stripped of control characters and capped at 80 chars (rendered as text), and list sizes are capped. Not built: tab ⋮ "Inspect" (Diagnostics is already one click away in the toolbar) and "Switch to ES|QL" (ES|QL out of scope); tabs are per browser tab (session storage), not synced across browser tabs or devices.

## D36 — Visualize Inspector (Data / Requests) (LENS-INSPECT-01)
LENS-INSPECT-01. Visualize gets its own Inspector rather than the Discover Diagnostics drawer: the spec's Data view (the chart table with filter actions and CSV) has no Diagnostics counterpart, and the Requests view only needs Visualize's chart query. The Requests view reads the tracer (`useDiagnostics`, roots of kind `lens`) instead of new state in LensPage, so the chart query effect is untouched and the server statistics come from the existing `system.query_log` enrichment. Kibana's "Clusters and shards" tab has no ClickHouse equivalent and is left out; its read rows / bytes / memory are in Statistics instead. Cell filter values follow compile.ts's `termCell` labelling: a cell equal to an enabled synthetic label is not filterable, and the `" (value)"` spelling of a clashing real value maps back to the value. A real value literally spelled `Other (value)` while "Other" is on would map to `Other` (labels are ambiguous there; same limitation as the legend filter). Date-bucket cells get no filter action (a bucket is a range; the chart's own brush / bucket menu sets the time). Files: `src/lens/Inspector.tsx` (UI), `src/lens/inspectorData.ts` (pure helpers; not `inspector.ts` — Windows file names are case-insensitive), LensPage wiring (button + drawer, no query changes).

## D35 — Query menu: apply to all, saved queries (DISC-SEARCH-03)
DISC-SEARCH-03. A saved *query* is a separate, lighter object than the existing saved *search* (the SQL bar's "Saved" menu, which also stores columns, sort and time and belongs to DISC-SESSION-01): Kibana keeps the two apart the same way. Storage is per browser (localStorage), scoped to the data view like saved searches. Everything read from storage is untrusted (`src/data/savedQueries.ts`). "Apply to all" is pure (`src/state/queryMenu.ts`) with a separate pin-store mirror so pins follow D7: pin stores each newly pinned condition on the active table, unpin removes, invert replaces the stored condition. Clear all is page-only like the pill bar's Clear all (stored pins stay; they return on the next page). Lucene is listed but disabled — the query language is KQL only (ES|QL / Lucene out of scope). The menu reuses Grafana's `Dropdown` + `Menu` (sub-menus open on hover / ArrowRight).

## D34 — Metric advanced options (Filter by, Time shift, Reduced time range, Normalize) and appearance (LENS-DIM-02-ADV)
LENS-DIM-02-ADV (PLAN 16g).

**Options are stored on `MetricDim`, validated on decode.** The options live on `MetricDim` (`MetricOptions` in `src/lens/metricOptions.ts`). `decodeLens` now rebuilds every metric from known keys only: before this, quick-function metrics passed through with any extra keys. `cleanMetricOptions` validates each option:
- shift and reduced range must parse as `<1–99999><unit>` within 10 years, and are stored canonical;
- the colour must be `#rrggbb`;
- enums are checked, and a custom pattern must match the numeral grammar.

**SQL is printed only from parsed values.** SQL uses only the parsed integer and a fixed unit keyword (`chInterval`), never the text. Filter by goes through `kqlToSql`, which escapes values and resolves fields. In dashboard mode a `$` in a Filter by becomes `\x24`, as for formula `kql=`.

**Time shift is one query (ARRAY JOIN), not one query per shift.**
- `compileLens` swaps the standard time condition (and its coarse partition bound) for two things: a prefilter that ORs the main window with each shifted window, and an exact check on the shifted time.
- Date buckets use the shifted time. In dashboard mode that is the explicit `toStartOfInterval(…, $__interval_s)` form, not `$__timeInterval`.
- Each metric's aggregate is conditioned on `__s = k`. Formula metrics get `__s = 0` through the new `FormulaSqlContext.rowCond`, which every aggregate in the formula ANDs with its own `kql=`.
- Ranking by count uses `countIf(__s = 0)`.
- A top-values CTE still ranks over the unshifted window.

**Filter by, shift and reduced range don't apply to formulas.** Formulas have their own `kql=` argument, and `shift=` remains deferred. The editor points users to the arguments.

**A metric's Filter by also applies when a top-values bucket ranks by that metric.**

**Appearance:**
- XY charts are custom SVG, so `XyChart` applies the format, the colour (only without a breakdown) and a right axis. Stacked charts keep one axis, since stacks are per axis in Kibana and mixing them is confusing.
- PanelRenderer charts and exported panels use one shared mapping, `withMetricAppearance`. With one metric the options go in field defaults; with several, each metric gets a `byRegexp` override on its label.

**Function changes keep the options.** `withOp` and `formulaMetric` carry them over, so a switch never loses them.

Deferred: - Time shift and reduced range inside formulas (`shift=` / `reducedTimeRange=` arguments).
- Value format on the date histogram axis and in Discover-style number fields.
- Right axis on stacked charts.
- A colour picker with Grafana's palette (a native colour input is used).

## D33 — Date histogram custom interval and advanced options; Intervals and Filters bucket functions (#16e/#16f) (LENS-DIM-05)
LENS-DIM-05 (PLAN 16e / 16f). (1) The interval text is untrusted (URL, saved charts): `src/lens/interval.ts` parses it with a strict grammar `^[1-9][0-9]{0,3}(ms|s|m|h|d|w|M|y)$` into a number and a unit from a fixed table; SQL is built only from those (`INTERVAL <n> <UNIT keyword>`), and `decodeLens` drops a date histogram whose interval does not parse. (2) "Minimum interval" semantics as in Kibana: over `LENS_MAX_BUCKETS` (500) the count is multiplied up in the same unit, so calendar units stay calendar; auto keeps the Discover auto interval (~60 buckets, unchanged SQL). (3) Sub-second buckets use `toStartOfInterval(toDateTime64(x, 3), INTERVAL n MILLISECOND)`; everything else keeps the whole-second form. (4) Empty rows / partial intervals are applied when shaping (app mode), stepping from a real bucket start returned by ClickHouse (calendar-exact for months / years in UTC), so generated buckets line up with the query's; saved dashboard panels leave gap filling to Grafana and do not drop partial buckets. (5) Default change: Include empty rows now fills the whole picker range (Kibana's extended bounds) instead of only between the first and last bucket with data. (6) Intervals (automatic) compute the width once in a CTE (`exp10(ceil(log10(span / target)))`, target 5…500 by granularity) and return it as `w<i>` for labels; custom ranges and Filters return the index of the matching range / query (`multiIf` / `arrayJoin(arrayFilter(...))`), labels are attached in the page, and saved panels get the labels as escaped literals (`transform`, `$` → `\x24`). Range bounds are numbers we validated (finite), Filters queries go through the search bar's KQL compiler (`kqlToSql`), an unparsable query matches nothing. (7) Filters buckets have no field (`field: ''`), so `sanitizeLens` keeps them; their queries resolve fields like the search bar.

## D32 — Formula editor (LENS-DIM-03)
LENS-DIM-03. A formula is a metric with `op: 'formula'`, `formula` (text) and `formulaFields` (name as written → `{ expr, numeric }`, only the fields it uses). The URL carries both; `decodeLens` keeps only well-formed entries and `sanitizeLens` drops a formula that does not parse / validate or names a field expression outside the discovered fields. `compileLens` re-parses and compiles the AST (`src/lens/formula.ts`); anything invalid compiles to `NULL`, never to its text. KQL filters per aggregation use ClickHouse `-If` combinators (`countIf`, `avgIf`, `quantileIf(q)(x, cond)`), compiled with the page's field index (new optional `index` argument of `compileLens`; saved panels compile without it, like their search conditions). Deferred: Monaco editor with positioned red squiggles (a plain monospace text box lists errors with their character position instead), `shift=` (time shift; reported as "not supported yet"), `reducedTimeRange`, `lucene=`, `last_value`, `counter_rate` / time-series functions (`cumulative_sum`, `differences`, `moving_average`), formula value formatting.

## D31 — Loading and sampling cues (SHARED-PERF-01)
SHARED-PERF-01 (#25). Verified against spec 30-shared.md: per-panel spinners already existed (Discover refetch overlay, histogram, Lens chart and field list); the field statistics popover already said "Calculated from 5,000 sample records." Built: one shared `QueryProgress` component (`src/components/QueryProgress/`) for the global bar and the slow-query chip; Discover cancel = bump both run ids + abort both controllers, so the aborted calls' catch/finally blocks are no-ops (no error, no stale loading state). Not built, by design: "Refresh shows Update when stale" (search, filters and time apply live here, there is no unapplied state; raw SQL already has its own Run); "Probability used: N%" (no query uses ClickHouse SAMPLE; the Diagnostics drawer already flags one if a raw query does); ES|QL status line (ES|QL out of scope). Deferred: "Send to background" / background searches (needs stored server-side searches); Cancel on Visualize (a cancelled chart needs its own empty state; the bar and "Still running" chip are there, without Cancel); real server-side cancel (`KILL QUERY` by query_id). Known gap: cancelling the very first Discover load leaves the grid's empty state ("No logs found…") under the "Query cancelled" notice.

## D30 — Field statistics tab (DISC-FIELDSTATS-01)
DISC-FIELDSTATS-01 (#22). One query per page of 25 fields (`buildFieldStatsBatchQuery`, `src/sql/fieldStats.ts`): the sample (most recent `STATS_SAMPLE_SIZE` = 5,000 matching rows, as in the popover) is read once; per field `sumMap` builds value → count (empty, `'{}'`, `'[]'`, `'null'` excluded like `buildFieldTopValuesQuery`), from which documents, distinct values and the top 10 come; numbers also collect `groupArray` of `toFloat64OrNull` values for min / median (`quantileExact`) / max and the same 10 equal-width buckets as `buildNumericStatsQuery`. Aliases are positional (`v0`, `m0`, `tv0`, …): field names never become SQL identifiers; `sqlExpr` comes from field discovery only (never the URL). Map / JSON / Tuple containers are not profiled (their keys / paths are); JSON paths are. Distinct values and percentages are over the sample, not the whole range (same as the popover). The tab is local page state, not in the URL; switching to it closes the detail drawer. Geo → Maps action not built (no geo type).

Deferred: - Tab in the URL (reload restores Documents); Patterns tab (#21 skipped).
- Geo → Maps action; Lens icon per type beyond Visualize.
- Field-type filter in the tab (the sidebar has one).

## D29 — Data view time field on Configuration (converted epoch / text time columns) (DATAVIEW-TIME)
DATAVIEW-TIME (#16d). A data view's time field may be a non-DateTime column read through a conversion, stored as `timestampFormat` (`native` | `epoch_s|ms|us|ns` | `string`; unset = native) next to `columns.timestamp`. All SQL reads the field through `timeExpr(config)`: native → the mapped column unchanged (existing SQL byte-identical), converted → the quoted column in a fixed template per format (`toDateTime64(toInt64(c),3)`, `fromUnixTimestamp64Milli/Micro/Nano(toInt64(c))`, `parseDateTime64BestEffortOrNull(toString(c), 9, 'UTC')`). Converted values are aliased as `CORE_ALIAS.timestamp` in every projection (also `SELECT *` hydration), so grid, drawer, compare and row keys see the same time. The `$__timeInterval` macro gets the explicit `toStartOfInterval` form when the time expression has parentheses / commas (macro parser limitation, same rule as the Lens dashboard export). Coarse pruning (`partitionTimestamp`) is unchanged: it is a Date column compared against the time range, valid whatever the time field's type. One picker component (`TimeFieldSelect`) serves Create / Edit data view and the Configuration page, so both offer the same choices; the epoch unit default comes from one sample value (10/13/16/19 digits → s/ms/µs/ns), changeable by the user. Not done: filters on the raw column by time value, and the time-index cost of a converted field (inherent; flagged in the UI).

## D28 — Visualize data view picker, Explore in Visualize, side-menu context restore (#16b/#16c) (LENS-DATAVIEW)
LENS-DATAVIEW (#16b / #16c). Visualize opens through one pure function, `visualizeEntry` (`src/lens/entry.ts`): (1) no search context in the URL (`q`, `filters`, `from`, `to`, `ds` all absent) → the tab's last context from session storage, re-encoded through the URL codec; (2) the view = the URL's `ds` if it names a known view, else the active view, and `ds` is always written; (3) no `filters` → stored pins merged (D7); (4) no `lens` → the draft for that view's datasource + table. Everything lands in ONE `setSearchParams` (two in a row drop each other's change). Until the entry view is active and its fields are discovered (`fieldsFor === discoveryKey(config)`), nothing compiles and no draft is saved. A switch on the page is an effect on the active view (so the picker, creating a view and deleting the active one all go through it): one URL update writes `ds` and `filtersForViewSwitch` (`src/state/sharedSearch.ts`), then the sanitized chart is written back once the new fields are in. Discover's own behaviour on a switch is unchanged (it still resets query and filters to pins). Plain filters stay disabled when switching back to their table (we do not track which table a non-pinned pill came from); the user re-enables them. Explore in Visualize reuses `visualizeUrl` and the histogram's `lensForHistogram` link. The side-menu entry in plugin.json is unchanged (static); the restore lives in the page. Pre-existing, not changed here: `buildColumnsQuery` interpolates database/table names into the `system.columns` query without escaping (data view config is admin / personal input) — worth a follow-up.

Status (for a resuming session): Done: implementation (LensPage entry + view switch, `src/lens/entry.ts`, `src/state/lastSearch.ts`, `filtersForViewSwitch`, `fieldsFor` in FieldsContext, Discover "Explore in Visualize" + context memory), jest (`src/lens/__tests__/dataview.test.ts`, FieldsContext fieldsFor tests), e2e spec written (`tests/features/lens-dataview.spec.ts`). Static gates green: typecheck, lint 0 errors, jest 1021/1021.
Next step: `npm run build`, then under the e2e lock run `GRAFANA_URL=http://localhost:3012 npx playwright test tests/features/lens-dataview.spec.ts lens-* shared-state --workers=1` (Grafana `co-lens-dataview`); fix failures that reproduce alone; then open the PR (`gh pr create --repo ArielShaharabani/clickhouse-observe-grafana`).

## D27 — Security: sanitize URL / saved-search columns and sort (URL-COLS)
SEC-URL-COLS. Anything restored from a URL or storage is data, not SQL. One sanitizer, `sanitizeColumns(raw, config, fields?)`, rebuilds columns: `isCore` → the view's own core column by id (URL expr/key ignored); a discovered field id → `fieldToColumn`; a pinned column id → the config entry; otherwise the expression must pass `isSafeColumnExpr` (bare identifier, `looksLikeMapAccessor`, or `DOTTED_PATH_RE` — grammars that can only name a column), the alias is regenerated with `makeColumnKey(id)`, the type must be a known `ColumnType` (else `unknown`), and the display name is kept as text only. Strict mode (fields given, used by the surrounding page) also requires the expression to be a discovered field's or a key of a discovered Map column. Discover's initial state uses lenient mode because fields are not discovered yet at that point; the builder-side checks are defence in depth. Trade-off: a discovered column whose name is not a plain identifier (e.g. `my-col`) can no longer be added as an extra column via its raw name (it previously produced broken SQL anyway). `contextColumns` (DISC-DOC-02) now delegates to the shared sanitizer.

## D26 — Surrounding documents (DISC-DOC-02)
DISC-DOC-02 (surrounding documents). ClickHouse tables have no document id, so a document is identified by its sort values, Kibana-style: (timestamp in epoch nanoseconds, row id), the row id being `cityHash64` of the timestamp and the mapped body / severity / trace id / service columns, the same fields `logRowKey` compares; rows equal on all of them are indistinguishable everywhere in the app anyway (the fixture has none). Both values are 64-bit, so queries return them with `toString` and they travel as decimal strings (a JS number would round them). The two `search_after` searches are tuple comparisons, `(ts, id) > anchor ORDER BY ts, id ASC` and `(ts, id) < anchor ORDER BY ts, id DESC`, each `LIMIT size`, plus a plain `ts >= / <= anchor` bound and the coarse partition bound so ClickHouse can prune parts. The anchor itself is a third exact-match query, so "anchor not found" (deleted, or excluded by a re-enabled filter) gets its own message. "Load N" raises the requested size and re-runs only that side. Opening from Discover first resolves the grid row to its anchor with one point lookup (same match as the detail query); rows on the context page already carry their anchor values (`__ctxNs`, `__ctxId`), so re-anchoring there needs no lookup. The URL carries the anchor in the path (`<ns>_<id>`) and the shared `filters` / `cols` / `from` / `to` plus `ret` (Discover's query string, for the breadcrumb). Filters arrive disabled; disabling never touches the pin store, so pinned filters are still pinned and enabled back in Discover. The time range is carried only for field discovery and the way back; the neighbour queries ignore it. Not done: "View single document" permalink (the context URL already identifies one document), row-level entry from the grid (the detail panel is the spec's entry point), and a hard cap on how far back the older search may scan (on a table whose sort key does not start with the timestamp an older search on a sparse filter can read many parts; `max_execution_time` still applies).

## D25 — Histogram breakdown label and legend actions (DISC-CHART-02)
DISC-CHART-02 (breakdown + legend actions). The picker and the stacked top-N breakdown already existed (v0.10.0); this pass fills the spec's interaction gaps rather than rebuilding them. Legend filter actions reuse the bar-segment popover (`breakdownPopover`) and `valueActions(..., ['filterFor', 'filterOut'])` from the action registry, so legend, segment and right-click bucket all add the same pill. One rule decides what can be filtered from the chart (`isFilterableLevel`): a target field and `onAddFilter` must exist, the mode isn't `single`, and in field-breakdown mode the synthetic `other` series is excluded. A severity value literally named "other" stays filterable. Isolate / hide are client-side view state only (the query, row list and counts are unchanged); hidden state resets when the breakdown key (`colorMode|field`) changes, done during render, not in an effect, to avoid a frame with stale hidden series. Not done: the spec's `_index` / `_ignored` entries (Elasticsearch meta fields, no ClickHouse equivalent). Known ambiguity, pre-existing: a real value spelled `other` in a field breakdown merges with the synthetic rest series (the volume SQL labels the rest `'other'`); left for a follow-up that would need a row-kind column like LENS-DIM-04's.

## D24 — Top values editor: rank by / direction, Other, missing, include / exclude with regex (LENS-DIM-04)
LENS-DIM-04: top values options live on `TermsDim` as optional fields (`rankBy` count|alpha|metric, `rankMetric` metric id, `rankDir`, `other`, `missing`, `include`, `exclude`, `regex`); defaults are omitted so existing URLs and default SQL are byte-identical. A bucket without Other / missing compiles exactly as before. With Other and/or missing on, a row-kind column `kN` (0 value, 1 Other, 2 missing) is returned beside it and the value column is empty for synthetic rows, so a real value spelled "Other" or "(missing)" can never merge with the synthetic bucket (the shaper keys synthetic buckets with a U+0000 prefix and shows a colliding real value as "Other (value)"; its click filter still uses the real value). "(missing)" is an extra bucket outside the top N and NULL never takes a ranking slot. Other keeps every eligible row. For Map accessors the missing test is `mapContains(map, key)` (an absent key reads as '' otherwise); for a non-Nullable column there is no "missing", an empty string stays a value. The outer ORDER BY follows the rank (alphabetical by value, custom metric by its column, count by `count()` or `m0`) in the chosen direction, with Other and (missing) always last. Every user string goes through `quoteString`, and `$` is written as `\x24` so the datasource macro expander in saved panels never sees `$__...` text. Regular expressions are validated (`regexError`): unbalanced parentheses or brackets, a trailing backslash (both could break out of the `^(?:p)$` wrapper), lookaround, back-references and invalid syntax are rejected (character classes are parsed as RE2 parses them: a `]` right after `[` or `[^` is a literal, `[:alpha:]` is one item) in the editor with a message under the field and the text is kept; the compiler also skips such patterns (URL input is untrusted) and an include list with no usable pattern matches nothing. Lists over 50 values or 200 characters per value are reported, not silently cut (URL input is still capped). Synthetic rows are not clickable (no filter), and "Custom metric" is disabled without a metric; removing the rank metric resets the stored rank to count. Labels follow the rank: "Top/Bottom N values of X" (count), "First/Last N values of X" (alphabetical), "... by <metric>" (custom). Not implemented: multi-field terms, "Aggregate by this dimension first", Rarity and Significance ranking (ascending count covers rarity), accuracy mode (ClickHouse aggregates are exact, no shard_size).

## D23 — Filter builder: range operators, per-type operators, preview (DISC-FILTER-02)
DISC-FILTER-02 (filter builder). Range filters are four new pill ops rather than a generic "range" object, so they plug into the existing pill pipeline unchanged (URL `filters`, saved searches, pin, negate, disable). Bounds live in `values` like one-of, compared inclusively (`BETWEEN`). Bounds are validated (`isNumericBound` / `isDateBound` in `src/sql/filters.ts`) before they reach SQL, where they still go through `quoteString` (column: `quoteIdentifier`); an invalid pill is skipped (1=0, not_between 1=1) rather than failing the query. The SQL compares the literal against the typed column and ClickHouse coerces it (numbers, DateTime). A Map value is compared as `toFloat64OrNull(toString(col))` with numeric bounds only, and its negative ops are `NOT ifNull(.., 0)` so exclude is the exact complement of include (an exclusion of a Map-key range therefore also keeps rows where the key is missing). The operator is no longer pre-selected in the builder (spec: value disabled until an operator is picked), and the operator list is per field type. Not done: OR / AND nested groups and "Edit as Query DSL" (the spec's Elasticsearch JSON editor has no ClickHouse equivalent; nested boolean groups would need a new pill model and are left for a follow-up). Pill range ops are not used by matched-term highlighting (no text to highlight). URL `filters` are validated by `sanitizeFilterPills` (known `op`, string field/value/values, else the pill is dropped), so an unknown op never reaches `filterOpToSql`.

Security note (URL pills): `decodeLogsState` (`src/data/urlState.ts`) now passes URL `filters` through `sanitizeFilterPills` (`src/sql/filters.ts`): a pill is dropped unless `op` is a known FilterOp and `field` / `value` / `values` (and `label`) are strings (a missing `value` becomes `''`, a missing `id` is generated). Tests: `src/data/__tests__/urlState.test.ts`.

## D22 — Time shorthand beside Grafana's picker (DISC-TIME-01/02)
DISC-TIME-01/02 were mostly met by Grafana's picker, shift and zoom controls. We added a small shorthand input beside the picker, not a replacement for it, so the Grafana picker (presets, recent, calendar, custom range, time zone) keeps working unchanged. The shorthand input is also the only source of a pending time: text typed but not applied shows an Update button, and Refresh stays the clean-state action (D9 said time had no dirty state because the picker applies at once; this refines it). Typed shorthand text is dropped when the applied range changes from elsewhere. Whole-day shorthand ranges (td/yd) end at 23:59:59.999, so the badge rounds to the second (`~1d`). Absolute ranges are written to the URL as epoch ms (existing links, Lens, saved searches), not ISO: ISO (with an explicit zone only) is decoded but never written; any finite number is still epoch ms, so IT-D's "URL ISO time" is met on the read side only. Known limits: no inline "Nov 15, 01:22 -> 18:43" label (Grafana's picker shows its own absolute format), no "Send to background" action (no background search feature exists), shorthand `tw`/`tm`/`ty` are the whole calendar period (not "until now"), Recent tab is Grafana's "Recently used ranges". No SQL generation changed.

## S1 — Identifier quoting mirrors the ClickHouse lexer (security, 0.26.1)
Every identifier part goes through `quoteIdentPart` (backslash escaped, then `"` doubled); `QUOTED_IDENT` (the pass-through check for Map accessors / dotted paths) accepts exactly what ClickHouse lexes as one quoted identifier (`[^"\]`, `""`, `\.`). A pre-existing hole: `"x\""` used to end at the first lone `"`, so a URL field name could inject SQL (verified on the dev ClickHouse; regression tests in `src/sql/__tests__/identifier_quoting.test.ts`). `tableRef` uses the same quoting.

## D21 — Saving a Lens chart (LENS-SAVE-01)
A saved chart is a core Grafana panel running the compiled Lens SQL on the ClickHouse datasource (`src/lens/panelExport.ts`). Dashboard mode compiles date buckets with `$__timeInterval(col)` (expression fields containing `(),` use `toStartOfInterval(toDateTime(expr), INTERVAL $__interval_s second)` so the macro's argument parsing can't be confused), so the panel follows the dashboard time picker and resolution; filters keep `$__fromTime/$__toTime`. Long rows are reshaped by standard transformations: time + split → `partitionByValues` + `prepareTimeSeries`; category + split → `groupingToMatrix`; otherwise `organize` renames aliases to the Lens labels. Panel types: XY over time → timeseries (bars/lines, stacking normal/percent/none), XY over categories → barchart, Metric → stat, Pie → piechart, Table → table. "Add to library" creates the library panel first and the dashboard references it (`libraryPanel {uid,name}`), so one save never leaves a dashboard pointing at a missing panel. A new dashboard gets the chart's time range (relative strings kept); an existing one is appended below, saved in its folder with overwrite. Unsaved charts survive a refresh via the URL and a per-tab sessionStorage draft (`src/lens/draft.ts`), restored only when the page opens without `lens`; the draft goes through `decodeLens` + `sanitizeLens` like the URL. Security review: no findings.

## D20 — Discover ↔ Lens hand-off is a URL (LENS-INTERACT-02, DISC-CHART-03)
Hand-offs are links built by `src/lens/handoff.ts`: the shared context (q, filters, time, ds) plus `lens` (to Visualize) or `cols` (to Discover). Visualize from the field popover builds exactly what adding that field first would (`addField(EMPTY, field)`), so both entry points agree. Edit visualization = Records → Bar stacked over the time field, plus the histogram's breakdown (field or severity column) as a terms bucket. Explore in Discover opens a new tab (spec) and carries only top-values bucket fields as columns; Discover's columns, sort and interval do not travel to Lens. The receiving page re-validates everything (`sanitizeLens`, Discover's column decode). Discover gets the view's default columns plus the new bucket fields (a grid of only bucket fields would hide time and message). The new tab's href goes through `locationUtil.assureBaseUrl` (no Grafana router there, so sub-path installs need it). Known limits: pins live in per-tab session storage and are not copied to the new tab (the filters themselves travel, unpinned); Edit visualization splits severity by raw top-9 values of the severity column, like the histogram's own query, but without its colour mapping.

## D19 — Click-to-filter on Lens charts (LENS-INTERACT-01)
Bar, line and area are drawn by `src/lens/render/XyChart.tsx` (SVG), not PanelRenderer, because Grafana panels give no one-click point callback (blueprint decision). Marks are keyboard-focusable buttons. A click builds candidate filters from the clicked X (top value → `=` pill; date bucket → time range) and the series' breakdown value; one candidate is applied at once, several open "Select filters to apply" with all ticked. Pills are built through the action registry (`filterFor` / `filterOut`), added with `addFilterPill` (dedupe) and written to the shared URL `filters`, so Discover sees them. Legend items toggle visibility; ⋮ offers Filter for / Filter out on the breakdown value. Dragging across a time X sets the time range. Metric / Table / Pie stay on PanelRenderer (table cell actions later). Review fixes: filters + time from one chooser Apply go into ONE URL update (react-router's setSearchParams updater sees render-time params, so two calls lose the first); empty time buckets are filled so the axis is linear (brush/bars match real time); a missing point is a gap except for counts (0); negative values stack downwards with a scale below 0; NULL never takes a top-N slot (it can't match the outer GLOBAL IN); legend menu keyed by series name and only for a top-values breakdown; brush listeners removed on unmount; the svg is role=group so its buttons stay accessible.

## D18 — Dimension editor (LENS-DIM-01/02)
The editor replaces the dimension groups (and the type switcher) while open, titled by the group it was opened from. Quick functions: Average, Count, Maximum, Median, Minimum, Percentile, Sum, Unique count (counter rate, cumulative sum, differences, moving average, last value, std dev, percentile rank come with formula/advanced work). Changing function keeps the field when compatible (numbers for numeric aggregates, any scalar for unique count), else the first compatible field. Every dimension can carry a user `name`; blank = automatic label. Percentile is a number clamped 1–99 and validated on URL decode (it reaches SQL as a formatted number, never as text). "+ Add" slots: metric groups add Count of records and open the editor; bucket groups add Top values on the first field and open the editor. Review fixes: number boxes (Percentile, Number of values) keep a free-typed draft and apply the clamped value on blur/Enter; a new bucket never repeats a field already used; slots accept dropped fields (metric groups: number → median, other → unique count, Records → count) and are disabled when nothing fits; renaming doesn't re-run the query (`queryShape` drops names from the query key); the editor's group is looked up from the current state each render. Moving dimensions between groups by drag is still deferred.

## D17 — Chart type switcher (LENS-TYPE-01)
A custom listbox (not Toggletip, which hides the rest of the page from assistive tech): trigger button "Chart type: X", search input as combobox with `aria-activedescendant`, options with name + one-line description, current `aria-selected`. Switching only calls `switchChart`; URL search/filters/time are untouched (asserted in e2e). Sub-type radio (Stacked / Percentage / Unstacked) shows for Bar and Area. A Bar with nothing on X becomes a bar over time; removing a bar's last bucket re-picks the chart (Metric) so the removal sticks. The menu renders in a Portal (the dimension column scrolls), closes on outside click, Tab-out and Esc (Esc doesn't reach Grafana's global bindings), ids from `useId`. The sub-type control shows for every XY type. A @grafana/ui Select was considered; kept the custom listbox for name + description rows and the spec's search wording.

## D16 — Lens model, compiler and rendering (LENS-AUTO-01 / LENS-SUGG-01)
LensState keeps one layer as ordered `buckets` (date histogram / top values) and `metrics`; chart roles are read positionally (XY: X, Breakdown; Table: Rows; Metric: Break down by; Pie: Slice by), so `switchChart` implements the LENS-TYPE-01 remapping by re-capping lists — dimension ids, labels and later formats survive. Suggestions follow the spec table and are unit fixtures. SQL: date histogram uses the Discover auto interval (~60 buckets), top values are restricted with `GLOBAL IN` a ranked CTE (no "Other" yet), number fields default to median (`quantile(0.5)`), non-numeric fields are cast for numeric aggregates. Results render through Grafana panels via one adapter (`src/lens/render/LensChart.tsx`); only chart types with a core panel are offered (line, area, bar, metric, table, pie). Lens state lives in the URL (`lens`); search/filters/time are the shared Discover params. The page is lazy-loaded.

**Security (security-review on PR 12):** the `lens` param is untrusted. `sanitizeLens` keeps only dimensions on discovered fields (plus the time column) and nothing runs until discovery finishes; `compileLens` also passes every field through `quoteIdentifier` (only well-formed Map accessors / dotted paths pass unquoted). Regression tests in `src/lens/__tests__/compile.test.ts` and e2e `lens-auto-01.spec.ts`. Review fixes: adding a field keeps the user's chart type; removing a line's time axis re-picks the chart; flip only for category × category; pie holds one slice dimension; duplicate metric labels get "(2)"; date buckets return as epoch ms (no timezone guessing); superseded queries are aborted.

## D15 — Document flyout (DISC-DOC-01)
Pinned fields are per browser tab and per table (`src/state/docPins.ts`, keyed by SQL expression) and sort to the top in pin order across documents. "Hide null fields" hides missing values and empty `{}`/`[]` containers (the literal text "null" is data and stays). The field-name action is the registry `exists` action, not offered on time or container rows (always true there). Navigation stays page-scoped ("3 of 50"; first/last are "on this page") — whole-result navigation would need cross-page fetching. Permalink and "View surrounding documents" wait for DISC-DOC-02 (#20).

## D14 — Histogram bucket actions (DISC-CHART-01)
Right-click on a bar opens a pinned popover (`BucketActionsPopover`): "Filter by time" zooms to that bucket, "Filter N selected series" adds one pill — `=` for one series, `one_of` for several (separate `=` pills would AND to nothing). The synthetic "other" rest-series of a field breakdown is never offered. Left-click behaviour (brush / segment popover) is unchanged; Ctrl+click (macOS right-click) never starts a brush. The popover is keyed by bucket start time (a refresh can't retarget it), stays on screen, and month/year buckets end at the next calendar boundary (`bucketEnd`). The two chart popovers still have separate shells — merge them if a third appears. Deferred: "now" line and partial-bucket shading.

## D13 — Field list groups (DISC-SIDEBAR-01)
Groups: Selected, Popular, Available. Popular = up to 5 fields used from the list (added as a column or filtered on), counted per viewer and table in localStorage (`src/state/fieldUsage.ts`); they're listed once (not again under Available). Only fields that are rows of the list count (drilled Map keys don't), ineligible ids are dropped before the top-5 cut, and in-memory counts keep working when storage is blocked. Counts are per table (the source config has no data-view id). The type filter resets when the table changes. No Empty group: telling empty from available needs a per-field existence query, which the perf plan removed; revisit with SHARED-PERF-01. No Meta group (ClickHouse has no `_id`/`_index`). Type filter counts follow the name search.

## D12 — Grid keyboard model and Expand (DISC-TABLE-01/02)
Roving focus is per cell (`data-cell="row:col"`, `aria-selected`), not per row. Enter opens the cell's Expand popover as the spec says; Shift+Enter opens the row's detail drawer (what Enter used to do; also on the "Open detail" button). A mouse click focuses the clicked cell, but the action bar follows the keyboard cursor only while the keyboard drives the grid. PgUp/PgDn are taken only when the page really changes (one step at a time). Expand pretty-prints JSON text by re-indenting it, never re-serializing (UInt64 IDs keep every digit). Expand is a registry value action (`expand`, shown only when the host provides it), so its popover's buttons are the same Filter for / Filter out / Copy as everywhere. Display options (density, body lines; default Normal / 3) are a per-viewer convenience in localStorage, not URL state. Summary column and sample size are deferred: the OTel Body column already plays the summary role and the grid pages on demand.

## D11 — Field stats popover sampling (DISC-SIDEBAR-02)
The popover samples the 5,000 most recent matching rows (`STATS_SAMPLE_SIZE`); autocomplete keeps 500 (`DEFAULT_SAMPLE_SIZE`) to stay light; the shared cache key includes the sample size. Numeric fields get min / median / max + 10 equal-width buckets in one query (`buildNumericStatsQuery`) that reads the sample once (`groupArray` + `arrayCount`), so summary and buckets describe the same rows even with timestamp ties, and the division is guarded inside `floor` (constant fields can't hit NaN). Which fields can split the histogram is one predicate, `isBreakdownField` (scalars, not Map/JSON/Tuple/Array), shared by the toolbar picker and the popover. The fixture's `SeverityNumber` uses OTel severity numbers so numeric stats are testable. Breakdown and Visualize are registry field actions shown only when the host provides them.

## D6 — Work in a fork, PR per feature, auto-merge on green
Fork `ArielShaharabani/clickhouse-observe-grafana` (no push access upstream). One branch + PR per feature, merged once all gates pass.

## D95 — Calm pinning: fixed pin slot, no jumps, admin pins locked (PIN-UX)


Findings (v0.85.0): - The pin mark was absolutely positioned and sat under the hover action buttons.
- On hover the name got `padding-right: 96px`, so the text shifted/re-ellipsised.
- A pinned row left Available instantly, under the cursor.
- Fields auto-promoted to Popular by usage re-entered Popular right after an unpin, so unpin looked like a no-op.
- Test-harness gotcha: the field list re-renders while it loads; a pointer on a row during that is a real mouse-leave. Specs wait for "Loading..." to clear plus 1s.

Design: - Fixed 22px pin slot at the row's right edge (always reserved). Pinned: mark. Hover/focus: the toggle in the same place. Hover actions sit left of the slot.
- No width change on hover: the name tail fades with a CSS mask under the actions.
- Mouse pin/unpin: the mark flips at once, the row stays in its old group until the pointer leaves the row (or the sidebar / the popover closes). `hold {id, prevPins}` in FieldSidebar.
- Keyboard pin/unpin (Enter/Space, `detail === 0`): the row moves at once and focus follows it to its pin button (`data-pin-for`).
- Order: admin pins first, then personal pins in pin order, then usage-ranked auto fields (`mergePins`, `popularWithPins`).
- Admin pins (`config.popularFields`): shown with a lock, "X is pinned by admin", no toggle; popover button disabled.
- Popover: Pin / Unpin button.
- Auto-promoted fields: an explicit unpin dismisses the field from usage-based Popular for the rest of the session (in-memory, per sidebar); pinning it again clears the dismissal. Predictable: unpin always removes the row from Popular. After a reload usage ranking applies again. `popularWithPins(..., dismissed)`.

Accessible names: - Row toggle: `Add <name> to popular fields` / `Remove <name> from popular fields` (aria-pressed).
- Admin: img `<name> is pinned by admin` (no button).
- Popover: `Pin <name> to popular fields` / `Unpin <name> from popular fields` / `<name> is pinned by admin` (disabled).
- Removed: img `Pinned to popular fields`.

Deferred: - Dismissal is session-only; not persisted.
- Narrow-sidebar screenshot only partially shows the pin slot (crop); layout verified by bounding-box assertions.
- Likely merge conflicts: FieldSidebar.tsx / FieldItem.tsx with doc-default (the "Document" row).

## D94 — Admin fixed Popular fields per data view (PIN-CONFIG)
- `SourceConfig.popularFields?: string[]` holds field ids in the SAME format as the per-browser pins (`FieldModel.id`, what FieldSidebar passes to `toggleFieldPin`/`popularWithPins`; e.g. `ServiceName`, `LogAttributes.http.method`, JSON paths, map keys as discovery names them). Order = display order.
- Sanitized in `normalizeView` (src/data/dataViews.ts) with `cleanPins` from state/fieldUsage.ts: strings only, non-empty, <=300 chars, deduped, max 50; empty list removes the key. Applies to shared, provisioned, legacy and personal views.
- Editor: MultiSelect with `allowCustomValue` (so map keys not discovered up front can be typed); saved ids discovery does not find stay listed. Selection order is the saved order.
- Not in the display logic: pin-ux must merge `popularFields` ahead of user pins/usage and make them non-unpinnable.

Deferred: - Sidebar rendering and unpin protection (pin-ux).
- Reordering by drag; order follows selection order.

## D93 — Document column on by default, in the field list; expand row reuses the loaded row (DOC-DEFAULT)
- `defaultGridColumns(config)` = `defaultColumns(config)` + `DOCUMENT_COLUMN`; used only for `effectiveColumns` in LogsExplorer. `defaultColumns` is unchanged (context view, single document, Lens hand-off keep their narrow columns). Empty `queryState.columns` still means "defaults", so tabs / reset / URL without `cols` get Document. A URL `cols` equal to the default layout (`isDefaultGridLayout`: same ids in order, no widths) is not written, which keeps links short; any other list (incl. defaults without Document) is written, so removal persists and is never re-added.
- ADD_COLUMN inserts before a trailing Document (Document stays last unless the user moved it; a drop target still wins).
- Full rows are tracked by identity (`src/data/documentRow.ts`, WeakSet marked when the list / load-more chunk is fetched with Document, and kept across column merges). `fullRowFromGrid` removes the grid-only aliases (`__timestamp` unless it is the converted time, `__body/__severity/__serviceName/__traceId`, row id aliases) so the drawer sees the same keys as a hydrated 'full' row; Map / JSON columns come from the same `*`. Raw SQL is unchanged.
- Compare still uses hydratePage. Single-document view / surrounding docs unchanged (own queries; not reused, deferred).
- Lazy materialization: applies while LIMIT <= `query_plan_max_limit_for_lazy_materialization` (10000). Initial fetch is 200, load-more chunks max(needed - loaded, 200), "Load all" is offered up to 5,000 documents, page sizes up to 500: all below.

Measurements (perf_logs_50m, 200 rows, ORDER BY __timestamp DESC, 5 runs avg, system.query_log): | window | query | ms | rows read | bytes | memory |
|---|---|---|---|---|---|
| full 7 days | before (aliases) | 104 (92-146) | 50.03M | 764 MiB | 2.6 MiB |
| full 7 days | after (`*` + aliases) | 110 (101-119) | 50.03M | 768 MiB | 18.6 MiB |
| last hour | before | 13 (6-35) | 10.52M | 84 MiB | 0.5 MiB |
| last hour | after | 14 (11-18) | 0.64M | 12 MiB | 20 MiB |

Expand row before: 1 query (`detail-row`, by `_part` + `_part_offset`): 8 ms, 8192 rows, 0.8 MiB here; fallback timestamp lookup 87 ms, 163,840 rows, 35 MiB (this is what is slow on the user's billion-row table when the id lookup misses or the table has no part ids). After: 0 queries.

Deferred: - Single-document view and surrounding documents do not reuse the loaded row.
- A saved search stored before this change with the four explicit default columns keeps showing no Document.
- Rows loaded without Document are not upgraded when Document is added later (the add re-runs the grid query).

## D92 — Pin fields to Popular fields (R12-PIN)
- Popularity lives in `localStorage` (`clickhouse-observe.fieldUsage`, per viewer and `database.table`), not in the data view, so pins use the same scope: new key `clickhouse-observe.fieldPins`, `{ "<db.table>": [fieldId, ...] }`. Shared data views are not affected (popularity was never shared).
- Sanitized on load by `cleanPins`: array of non-empty strings up to 300 chars, de-duplicated, max 50; own-property lookup of the table key; corrupt or blocked storage degrades to no pins (in-memory pins still work for the page view).
- Eligibility is the same as for automatic popular fields (`popularWithPins`): a pinned id that is not a listed field of the current data view (gone, or hidden by the name/type filter) is skipped but kept in storage; pinned fields that are selected columns show under Selected and can still be unpinned there.
- Pin action is a row action next to the filter/add-column buttons (not in the stats popover) so it works for every row type incl. Map keys/JSON paths that appear as rows.

Deferred: - Pins are per browser; syncing them via the data view settings would need a plugin settings schema change.
- Reordering pins by drag.

## D91 — Document column (R12-DOCFIELD)
- Virtual column id `__document`, `sqlExpr: ''`, `isCore: false` (removable). Not sortable, not filterable. Expand popover / Copy column use the uncut `key: value` text (`summarizeRow`).
- Query: `*` is added only while the column is selected, so the default grid query is unchanged.
- Row height follows the existing "body lines" display option (truncation), no new option.

Latency (ClickHouse 26.3, local docker, LIMIT 100, ORDER BY Timestamp DESC, 5 runs each, from system.query_log): Doc = `SELECT *, 4 aliases`, Sel = the 4 aliased columns only. Time in ms avg (min-max).

No search filter (time range only):

| table | Doc | Sel |
|---|---|---|
| perf_logs_1m | 36 (12-123, first run cold) | 7 (6-7) |
| perf_logs_10m | 32 (27-49) | 23 (23-24) |
| perf_logs_50m | 103 (89-148) | 86 (82-92) |

With `Body ILIKE '%timeout%'`:

| table | Doc | Sel |
|---|---|---|
| perf_logs_1m | 25 (23-27) | 19 (19-21) |
| perf_logs_10m | 109 (93-125) | 116 (89-146) |
| perf_logs_50m | 401 (349-459) | 367 (340-439) |

Read bytes are essentially equal (e.g. 50m: 768 MiB vs 764 MiB); the extra cost is the LIMIT-row materialisation of the Map/JSON columns plus a few MB of memory (20-70 MiB vs under 2 MiB). Overhead is roughly 5-20 ms at 100 rows, within noise on the filtered queries. Document column is safe to offer on large tables; payload to the browser grows with the row width (Maps, Payload JSON).

Deferred: - Per-field highlight of the searched field only (all fields are matched now).
- Making Document the default column set (Kibana does when no columns are selected); here it is opt-in via the menu except for data views without mapped columns.

Scaling (perf_logs_50m, 11.4 GiB uncompressed / 1.55 GiB compressed, measured with clickhouse-client, system.query_log): `EXPLAIN PLAN` of `SELECT *, aliases ... ORDER BY Timestamp DESC LIMIT 100` shows `JoinLazyColumnsStep` + `LazilyReadFromMergeTree`: ClickHouse (26.3, `query_plan_optimize_lazy_materialization=1`, applies while LIMIT <= `query_plan_max_limit_for_lazy_materialization` = 10000) reads only the sort/filter columns for the whole range, then the remaining columns just for the LIMITed rows' granules. So `*` does NOT read every column over the time range (that would be 11.4 GiB; measured 768 MiB, same as the selected-columns query).

| window on 50m, LIMIT 100 | Doc ms / rows read / bytes / mem | Sel ms / rows read / bytes / mem |
|---|---|---|
| full 7 days | 103 / 50.0M / 768 MiB / 22 MiB | 86 / 50.0M / 764 MiB / 1.8 MiB |
| last day | 41 / 21.5M / 223 MiB / 23 MiB | 18 / 7.2M / 110 MiB / 0.5 MiB |
| last hour | 24 / 17.1M / 138 MiB / 21 MiB | 7 / 0.66M / 8.7 MiB / 0.3 MiB |

Caveat for billion-row tables: on narrow windows the Document query reads more rows/bytes than the narrow query (the lazy second stage fetches granules of the 100 winners, which are spread across parts because the sort key starts with ServiceName), i.e. a cost that grows with the number of parts/granules touched, not with the window size. Absolute cost stayed 20-100 ms here. Guard: the grid page size must stay <= 10000 for lazy materialization (the page sizes in the UI are far below). Not measured on billion rows; the Document column is opt-in so the default query is unaffected.

## D90 — Histogram shows the new range at once on slow tables (R12-HIST)
- `VolumeHistogram`: `stale = loading && isRangeChange(frame range, live range)` (an edge moved by >10% of the span; auto-refresh slides do not count). While stale, the live range/bucket width are used, bars are empty, ticks come from the domain. `data-testid="histogram-bar"` added to each bar group.

Root cause: `VolumeHistogram` (R12-BRUSH) freezes `{timeRange, bucketMs}` per `data` array and keeps the old
chart until the refetch returns. On a billion-row table the `vol` query takes seconds to minutes,
so after a brush the time picker and grid update but the chart still shows the old full-scale
bars and axis, only with the selection marked: "stuck". Small tables answer in ms, hiding it.
Evidence: with `/api/ds/query` `vol` requests delayed 6 s (Playwright route), the old build's
axis stayed at `data-domain-from` = old start for the whole delay (spec fails on it).
Vol restarts: exactly 1 `vol` request starts after one brush (no abort/restart from field
discovery or config changes; the reconcile effect only runs once at mount and only when SQL differs).
The timeout path already clears `volumeData` and shows the budget message (no stale bars).

Measurements (spec, vol delayed 6 s): | | vol requests after a brush | axis during the wait |
|---|---|---|
| before | 1 | old range, old bars |
| after | 1 | new range, no bars, loading overlay |

Deferred: - Histogram query cost itself (billion rows) is unchanged.

## D89 — Histogram brush zooms to the exact range (R12-BRUSH)
- Fixed-width buckets are laid out by time on a domain `[from, to]` (`histogramDomain`, `domainSpan`, `pctToTime`, `barIndexAtTime` in `_histogramInterval.ts`); week/month/year buckets keep one slot per bar.
- Brush, click and hover map pixels through the domain; `brushRange` takes an optional domain.
- `VolumeHistogram` freezes `{timeRange, bucketMs}` per `data` array (frame), so loading never mixes old bars with the new range.
- A bucket starting exactly at the range end (inclusive end row) is counted but outside the domain, so it no longer draws a partial band (parity-histogram spec updated).
- x axis exposes `data-domain-from`/`data-domain-to` (ms) for tests; no accessible-name changes.

Root cause: After a brush or bar click the time picker, URL and auto interval already updated and the volume
was refetched, but the chart's x axis was the span of the returned bars (bucket-aligned), not the
queried range: a brush of 04:54-14:42 drew 04:50-14:50 with grey partial edge bars and ticks that
did not start at the range ends, so the selection never visibly "expanded to the range" as in
Kibana. Also, while the refetch was in flight the new `bucketMs` was applied to the old bars
(ticks/partial bands computed from mixed old data and new interval).

Deferred: - Ticks are round times inside the range (as Kibana), not labels at the exact range ends.

## D88 — Field stats: time-sliced/native sample, exact dates, high-cardinality hint (R12-FSTATS)
- Plan per request (`src/sql/samplePlan.ts`): EXPLAIN ESTIMATE rows <= 5,000 -> newest rows (exact when fewer than the cap, same as before); else sampling key -> `SAMPLE f` with f = 0.8 x 5000 / estimate (row-count `SAMPLE n` was not used: it picks n rows before the WHERE, so a time filter leaves far fewer); else time slices; no estimate -> slices; no time field -> `LIMIT n`.
- Slices: 10 equal slices of [$__fromTime, $__toTime], newest 500 of each, `UNION ALL` of per-slice subqueries (bounds are constant expressions of the macros, also applied to the partition-prune column so each slice reads only its parts). `LIMIT 500 BY slice` was measured and rejected (full sort of the range: 3-8 s, up to 2.7 GiB on 10M-50M rows, OOM on a Map key at 50M).
- One plan is shared by the top-values, numeric stats, batch and bars queries of a request, so a summary and its bars describe the same rows (native SAMPLE has no ORDER BY / rand, so it is deterministic).
- Known limit: within a slice the newest rows are taken, so a burst at the end of a slice is over-weighted (skew table below: error 18.5% vs 13.0% true; newest-5000 said 95%).
- Native SAMPLE is accurate (13.2% vs 13.0%) but measured no cheaper than slices when the sampling key is not the leading sort-key column, and 2x slower with a wide column (Body at 50M: 422 ms / 2.4 GiB read vs 249 ms / 1.0 GiB). Kept because requested; tables whose key leads the sort order benefit most. Switch is `decideSamplePlan` in one place.
- Date fields: one aggregate (count, uniq, min, max) under the stats scan budget; on a time-limit miss the popover falls back to the sample, the tab keeps the sampled value.
- High-cardinality: `total >= 100 && distinct >= 50% of total && top values < 20% of total`. `ndistinct` comes from `count() OVER ()` before the LIMIT (no extra query).
- Footer for slices / native always says "sample ... across the time range" (even if a skewed range fills fewer than 5,000 rows).

Measurements (ClickHouse local, warm = 3rd run, Timestamp range = whole table, TimestampTime prune predicate): Query = production top-values shape. old = newest 5,000; new = 10 slices x 500; full = exact GROUP BY.

| table | field | old ms | new ms | full ms | old read MB | new read MB | old mem MB | new mem MB |
|---|---|---|---|---|---|---|---|---|
| 1m | SeverityText | 12 | 41 | 11 | 20 | 32 | 2.3 | 7.5 |
| 1m | Map key | 14 | 44 | 42 | 22 | 46 | 2.3 | 7.6 |
| 1m | Body | 13 | 48 | 52 | 21 | 41 | 2.4 | 7.4 |
| 10m | SeverityText | 42 | 92 | 36 | 200 | 200 | 9 | 12.5 |
| 10m | Map key | 39 | 100 | 274 | 202 | 217 | 17 | 12.5 |
| 10m | Body | 42 | 86 | 397 | 201 | 210 | 17 | 12.4 |
| 50m | SeverityText | 161 | 189 | 93 | 1000 | 1011 | 81 | 13 |
| 50m | Map key | 151 | 208 | 1269 | 1002 | 1024 | 81 | 13 |
| 50m | Body | 147 | 206 | 1951 | 1001 | 1019 | 81 | 13 |

Cost: +30-60 ms on 1m-10m, +40-60 ms (about 1.3x) at 50M; read volume unchanged at 10M+; memory lower. Per-field batch cost scales the same way.

Native SAMPLE on `tmp_r12_fstats_samp50` (50M rows, SAMPLE BY intHash32(rid), key not leading): SeverityText newest 177 ms / sliced 228 / native 188; Body newest 206 / sliced 249 / native 422 (2.4 GiB read).

Accuracy on a skewed table (`tmp_r12_fstats_skew`, 3M rows, 7 days; last 6 h is an incident: 95% error): | SeverityText | full | newest 5,000 (old) | 10 slices (new) | native SAMPLE |
|---|---|---|---|---|
| info | 67.7% | 5.0% | 63.5% | 67.4% |
| warn | 19.3% | 0% | 18.0% | 19.4% |
| error | 13.0% | 95.0% | 18.5% | 13.2% |

Deferred: - KQL autocomplete (500 newest rows) not changed (other agent's area).
- Finer slices / within-slice spread to cut the end-of-slice bias.
- `PREWHERE` / sampling-key-aware layout to make native SAMPLE cheaper on wide columns.

## D87 — Field stats sample report (R12-FSAMPLE)


What the plugin does today: - Sidebar popover (Top values): `FieldStatsPopover.tsx` -> `STATS_SAMPLE_SIZE = 5000` -> `fetchFieldValuesWithTotal` (`src/sql/kql/_values.ts`) -> `buildFieldTopValuesQuery` (`src/sql/queryBuilder.ts`).
  SQL shape: `WITH sample AS (SELECT toString(<expr>) value FROM t WHERE <page filters + time> ORDER BY <time> DESC LIMIT 5000) SELECT value, count(), sum(count()) OVER () total FROM sample WHERE notEmpty(value) ... GROUP BY value ORDER BY count DESC LIMIT 10`.
  Percentages are of the sample (`total` = sampled rows incl. empty values).
- Field Statistics tab: `buildFieldStatsBatchQuery` (`src/sql/fieldStats.ts`), same 5000 newest rows, one pass per batch of fields; same constant.
- KQL value autocomplete shares the cache but uses `DEFAULT_SAMPLE_SIZE = 500` (`_values.ts`).
- "Scan full range" button (R5-SAMPLING, `fetchFieldStatsFullScan`, `fullScan.ts`): full time range, budget 10 s / 20M rows, topK/uniq/quantile approximations.
- Caption: "Calculated from 5,000 sample records." only when the cap is hit.

What Kibana does: - Kibana 9.5 Discover sidebar: field list and "available fields" come from the loaded documents (`discover:sampleSize`, default 500). The field popover's Top values is NOT computed from those 500: the hands-on capture in `docs/spec/10-discover.md` (DISC-SIDEBAR-02) shows `sampler(shard_size: 5000)` + `terms(size 10)` and the footer "Calculated from 5,000 sample records." So our 5,000 already equals Kibana's popover sample. The 500 figure is the loaded-docs sample (our KQL autocomplete default, and Kibana's grid page).
- Kibana's Field statistics tab (Data Visualizer) uses an adaptive random sampler (default shard size 5,000, can go to "no sampling"), not the newest rows.
- Kibana was not started for this report (the spec captured the exact requests earlier; no need to spend memory).
- Difference worth noting: Kibana's sampler takes the top-scoring/first docs per shard (effectively arbitrary), ours takes the NEWEST rows. Newest-N is deterministic and cheap but is time-biased (a burst in the last minutes dominates a small sample).

Measurements (ClickHouse local, warm = 3rd run, perf_logs_*, full table, no time filter, query_log `query_duration_ms`): Query = the production shape above, LIMIT = sample size; "full" = no LIMIT, plain GROUP BY.
Latency ms (peak memory in brackets for the heavier ones).

| table | field | 500 | 5k | 50k | 500k | full |
|---|---|---|---|---|---|---|
| 1m | SeverityText (LC) | 8 | 10 | 41 | 50 | 7 |
| 1m | LogAttributes['http.method'] (Map) | 9 | 12 | 79 | 185 | 37 |
| 1m | Body (high card) | 12 | 15 | 33 | 119 | 86 |
| 10m | SeverityText | 30 | 31 | 52 | 126 | 15 |
| 10m | Map key | 32 | 29 | 386 (579 MiB) | 694 (827 MiB) | 277 |
| 10m | Body | 32 | 45 | 197 | 235 | 495 (486 MiB) |
| 50m | SeverityText | 120 | 116 | 112 | 368 | 79 |
| 50m | Map key | 112 | 115 | 1487 (734 MiB) | 2749 (2.7 GiB) | 1242 |
| 50m | Body | 89 | 154 | 698 | 930 | 2460 (1.2 GiB) |

Findings:
- 500 and 5,000 are effectively the same cost: 5k is ~0-60 ms slower and 2-40 MiB (vs <2 MiB). At 50M rows both are ~0.1-0.15 s. Cost is dominated by locating the newest rows (read_rows reports the whole table, but the ORDER BY LIMIT is pruned cheaply), not by sample size.
- The knee is between 5k and 50k, and only for wide/Map/String columns (value materialisation + sort): 50k on a Map key at 50M rows is 1.5 s / 734 MiB, 500k is 2.7 s / 2.7 GiB. Low-cardinality real columns stay <0.4 s even at 500k.
- A top-N ORDER BY LIMIT sample is NOT cheaper than a full GROUP BY for low-cardinality columns (SeverityText 50m: full 79 ms vs 5k 116 ms), because the sort-by-time cannot use the table sort key (ServiceName, TimestampTime, Timestamp). High-cardinality columns are the opposite (Body full 2.5 s).
- Multi-field batch (Field Statistics tab) multiplies the per-field cost roughly linearly in materialised columns; stay at 5k there.

Accuracy of top values (10m, newest-N vs full count; synthetic stationary data, so this is the best case): | field | full | 500 | 5k | 50k |
|---|---|---|---|---|
| SeverityText info/warn/debug/error % | 69.98/15.00/10.00/5.02 | 69.2/13.4/11.6/5.8 | 69.66/15.08/10.56/4.70 | 69.98/15.2/9.91/4.9 |
| http.status_code 200/500 % | 95/5 | 94.2/5.8 | 95.3/4.7 | 95.1/4.9 |
| ServiceName (5 x 20%) | same set | same | same | same |
| user.id (100k distinct) top5 | 0.00% each | 0.2% each (arbitrary ties) | 0.04-0.06% | 0.01% |
| duration_ms (2k distinct) | 0.05% each | 0.6% (12x too high) | 0.16-0.22% (~4x) | 0.08% |

- Low-cardinality fields: 500 gives percentages within ~1.5 points and the right ranking for dominant values; 5k within ~0.7 point; 50k within 0.2.
- High-cardinality fields: top-5 is meaningless at any sample (every value is a near-tie); a sample only inflates the percentages (500: 12x, 5k: 4x). The honest signal there is the distinct count / "high cardinality" hint, not top values.
- Caveat: real logs are non-stationary (deploys, incidents); newest-N of a small sample over-represents the last seconds. Observed here only in theory (the fixture is uniform in time).

Recommendation: Keep 5,000 for the popover and Field Statistics tab (parity with Kibana's sampler, within ~0.7 pt on categorical fields, ~100-150 ms at 50M rows, <5-40 MiB). Do not lower to 500 (saves nothing measurable, loses accuracy); do not raise the default (50k costs 10x+ and 0.7 GiB on Map/String fields at 50M rows).

Options (user picks): 1. Status quo (5,000) + keep "Scan full range" as the exact path. Zero work. (Recommended.)
2. Adaptive: 5,000 first; when the total matched rows are small (<= ~200k from a cheap count/estimate) or the field is low-cardinality real column, auto-use the full GROUP BY (it is as fast or faster, and exact). Removes "sample" wording on small tables / narrow time ranges. Small change in `buildFieldTopValuesQuery` + caption.
3. Setting `discover:sampleSize`-style control (500 / 5,000 / 50,000) in the popover or settings, default 5,000, clamp 50,000 and a ClickHouse `max_memory_usage` guard. Gives users the Kibana-like knob; cost warning for Map/String columns at 50k+.
4. Replace newest-N with `ORDER BY cityHash64(...)`/`SAMPLE`-style random sample (needs a SAMPLE BY key; perf tables have none) to remove time bias; costs a full scan, so not recommended unless time bias is reported.
5. Show a "high cardinality" hint when distinct ~ sampled rows instead of a misleading top-5 list (UX only, cheap; pairs with 1 or 2).

Raw method: Local ClickHouse (`clickhouse-observe-grafana-dev-clickhouse-1`), `clickhouse-client --query_id`, durations/memory from `system.query_log`; 3 runs, last (warm) reported. Accuracy via direct aggregate on perf_logs_10m. No tables created; no code changed.

## D86 — Add field fetches only the new column; delayed dim (R12-FLICK)
- `LogsExplorer` keeps `loadedRef` (inputs of the query that produced the rows + the column ids they carry). The fetch effect calls `tryAddColumns()` first; it returns null unless search, filters, sort, raw SQL, limit, time range and config are unchanged, and then the full `fetchLogs` runs as before.
- Merge is verified: the lookup also returns row id + time alias; a missing row or different time (part merged in between) discards the merge and re-runs the full query. Open detail row is re-pointed by content key, page/scroll untouched (no `setCurrentPage(0)`).
- Load-more chunks only carry the current columns, so `colIds` is intersected after each chunk.

Findings (Playwright, every `/api/ds/query` delayed 3 s, `tests/features/r12-flick.spec.ts`): A page-side MutationObserver watched for: grid remount / missing / empty body, histogram remount, sidebar remount or shrink, "Running query" text, spinner/skeleton, row-count caption missing, scroll reset, column width change.

| Interaction | Queries fired (refId) | Mounted-state result |
|---|---|---|
| Add field (before) | `logs` (full grid query, 200 rows) | nothing unmounted or emptied (R12-STABLE holds); pane dims 70% |
| Add field (after) | `cols` only (new column by row id) | same, and no search re-run |
| Remove / reorder field (before) | `logs` | same as add |
| Remove / reorder field (after) | none | nothing |
| Sort (header menu) | `logs` | nothing unmounted/emptied, old order stays until data; sorted column widens ~14px (arrow), neighbours stay |
| Filter (+/- from popover) | `logs` (windowed search may issue it twice: narrow window, then widened), `vol` | nothing unmounted/emptied; histogram bars stay |
| Query submit | `logs`, `vol` | same as filter |

So the unmount/empty-grid flicker was already gone with R12-STABLE. What remained visible on every click was the pane-wide dim: `tablePane` went to 70% opacity within 120 ms and back on arrival, a pulse on every click (and on fast queries too). On a billion-row table the extra full grid re-run on add field made it last seconds.

Measurements (perf_logs_50m, 200 newest rows, adding SpanId, system.query_log): | | read_rows | read_bytes | duration |
|---|---|---|---|
| before: grid query re-run (full 7 days) | 50,033,344 | 764.55 MiB | 110 ms |
| after: by `_part`/`_part_offset` (1 part) | 33,344 | 812 KiB | 8 ms |
Note: the plugin's windowed newest-first search reads less than the unwindowed query measured here on a time-ordered table, but still orders/reads the whole grid projection; the by-id lookup is bounded by the granules of the 200 rows regardless of table size.

Deferred: - Sorted-column header widens ~14px when the sort arrow appears (LogsTable header; parity-grid area).
- Histogram's own dim/overlay while `vol` runs (r12-hist works there).
- Lint: `LogsExplorer.tsx` ~701 set-state-in-effect error is from the base commit (fixed on feat/batch-18).

## D85 — No full-pane flash while Discover re-runs (R12-STABLE)
Stale-while-revalidate: previous rows are kept until replacement rows arrive; blocking placeholder only for empty first loads (`showBlockingPlaceholder`). No change to when queries run (a column change still re-runs the grid projection).

Root cause: `LogsExplorer` rendered a full-pane overlay (`loadingOverlay`: 80% opaque canvas + xl spinner + "Running query…") over the histogram AND the grid whenever `loading && rows.length > 0`. Every list re-run (add/remove column, sort, filter, time range, query, refresh) therefore blanked the whole results pane for the length of the query. The histogram's `hasRows` also dropped to false during `loading`, and its own overlay carried a spinner.

Interactions, before / after: | Interaction | Before | After |
|---|---|---|
| Add / remove / reorder column | list re-run: whole pane covered by spinner overlay | rows stay, grid pane dims to 70%, thin QueryProgress bar |
| Sort | same | same as above |
| Time range / query / filter | same (plus histogram empty-state could flip while loading) | rows + bars stay until new data arrives |
| Histogram interval / breakdown | bars dimmed + spinner | bars dimmed lightly, no spinner |
| Auto-refresh | full overlay every tick | dim only |
| Open/close doc detail, tabs | no list refetch; not affected | unchanged |
| First load / data view switch | blocking "Running query…" placeholder | unchanged (nothing to keep) |

Deferred: Skipping the refetch when a newly added column is already in the loaded rows (the grid projection only selects displayed columns, so the data is not present). Browser reproduction was not run; cause found by code reading.

## D84 — Search bar: Kibana-mapped autocomplete, pairing, recent searches (R12-KQL)
- Kibana 9.5.6 DOES auto-pair `( [ { "`; the earlier assumption was wrong, our pairing now matches it.
- Kept as supersets: numeric/date value suggestions, case-insensitive substring value match, suggestions with the caret mid-word, Map keys as a drilldown.
- Kibana quirks not copied: doubled space after a mid-value accept; the field repeated at the top of the `field ` list.
- Test (a): the e2e now waits for the `"auth"` row before ArrowDown (Kibana also accepts whatever row is shown, it never waits). Test (b): cap removed.

Deferred: - Recent-search count shown (10) and stored (50) are guesses (Kibana showed all 10 distinct entries).
- Kibana shows no list for a caret mid-field-name before `:`; ours does (kept).

## D83 — Background field loading on big tables (R11-FIELDSPERF)
- `loading` = usable (columns + sample paths); new `complete` = background enrichment done. Consumers that must see every field wait for `complete`: Logs URL breakdown drop + one-shot query reconcile, Visualize (`discovering = loading || !complete`, keeps its used-fields lookup), BreakdownPicker's severity fallback. LogDetailDrawer, context/single-doc views, field stats keep `loading` (they derive from column types / row data and re-render as fields grow).
- No metadata-only "dynamic paths" function exists (measured: `JSONDynamicPaths` is per-row, 1.2 s on 500k rows and not a union), so "dynamic paths exact" was not possible; the sampled list is the unioned sample + declared paths + types-sample paths. Rare shared-data paths can be missed; Scan all reads the exact list.
- Sample size 5000 (20k rows cost 0.8 s on 300 shared paths, 5k 0.3 s). Sampling triggers only when system.tables.total_rows >= 2M and the types sample shows more paths than `max_dynamic_paths` (default 1024).
- Snapshot stays localStorage (sync restore needed at first render); IndexedDB not used.
- Default `max_threads = 8` can be overridden by the data view's extra query settings.

Deferred: - Options 4-6, 8-10 of the options doc; IndexedDB snapshot; a UI for max_threads.

## D82 — Field statistics histogram and distribution (R11-FIELDSTATS)
- Bars are counted exactly by a second query planned from the summary, instead of rebinning ClickHouse
  `histogram()`: measured on CH 26.3 it merges 4 distinct integers (5..17) into 4 wide bins, so integer fields
  could not be drawn correctly. Cost: one extra small query per page that has numeric fields; failure leaves the
  summary intact ("Distribution unavailable").
- "Accurate" reuses the budgeted full-range scan with a single target, so a huge range may be partial (labelled).
- Field popover scan distribution now draws the same bars (no "approximate" suffix: counts are exact).

Deferred: - The field popover's own numeric distribution (sampled) still uses its 10 equal-width buckets query.
- Global "Scan full range" does not show per-field Cancel (it has its own toggle).

## D81 — Visualize map keys and JSON lookup (R11-LENS)
- `src/lens/usedFields.ts`: candidate strings of the (untrusted) lens are parsed into (column, key/path), rebuilt with the discovery's own builders (`buildMapKeyField`, `jsonPathField`) and kept only if they re-serialise to the exact string; never used as SQL text. Map key: from `Map(K,V)`. Declared JSON path: from `JSON(...)`. Dynamic path: `buildJsonPathTypeLookupQuery` (`dynamicType(path)`, first row where set, discovery windows), accepted only if the observed type gives the lens's own expression. `useUsedFields` feeds these into `fields` in LensPage; real fields replace them when listed.
- A Map key not in the capped key sample now stays in the chart (before: dropped after discovery).

Deferred: - A JSON path absent from the lookup window still waits for its column's path list.

## D80 — Integer filter validation, non-blocking slow-query chip (R11-FILTERS)
- Root cause 5: value strings were always quoted and compared directly (`col = '1.5'`), which ClickHouse cannot parse for Int columns. ResolvedField now carries `integer` (from FieldModel.rawType).
- Root cause 6: chip was absolutely positioned at the right under the toolbar with z-index 3, covering Refresh's interval menu.
- Refresh while slow already aborts and restarts the run (LogsExplorer fetchLogs aborts the previous controller).
- Field-sidebar/doc-table +/- and Lens filters compile through the same buildFilterClause / KQL paths, so the compile guard covers them; no UI validation needed there (values come from data).

Deferred: - Config-mapped columns without discovered fields have no type info, so no guard there.

## D79 — No stale fields/rows on view switch, rt=stats (R11-LOADING)
- Rows are tagged with the data view they were read for (`viewDataKey` = table + column mapping); a mismatch hides them (`rowsAreStale`). Fields are hidden while `fieldsFor` differs from the active table. A same-view refresh keeps its rows and overlay as before.
- `rt` is in the tab state (`STATE_PARAMS`) but not in `SHAREABLE_PARAMS`: shared links open on Documents.

Deferred: - Patterns tab does not exist; nothing to remember.

## D78 — OTel/Generic data view type (R11-DATAVIEW)
- No new stored field: `isOtel` = preset is not Generic; editing infers the preset (OTel + SpanName/trace table = Traces, OTel = Logs, else Generic). Pure logic in `src/sql/viewPresets.ts`.

Deferred: - Modal-level jest test; Duration/SpanId pins only apply if field discovery lists them.

## D77 — Progressive row detail, sticky expand column (R11-ROWS)
- Root cause of item 1: the single-row query (`hydrateRow`, `SELECT * ... LIMIT 1` over a 1 ms window plus equality on body/severity/service, plus the coarse partition prune) is already cheap server-side on perf_logs_50m (ORDER BY ServiceName, TimestampTime, Timestamp): with the prune ~8k-240k rows read, 13-22 ms server time, versus 1.7M-9.5M rows read without it. The perceived slowness was the panel body blocking on a spinner until the full row (and field discovery) landed, and, on a miss, the fallback `hydratePage` (`SELECT * ORDER BY ... LIMIT page OFFSET` = full scan, 50M rows, 1 GB read, ~280 ms vs ~190 ms narrow). So the fix is progressive display rather than a new query.
- `blocked` now only waits for field discovery; `partial` (row not yet hydrated, no error) renders the narrow row plus the pending marker.
- Item 11: leading cells use `position: sticky; left` with an opaque fill (also under hover/selected tints), z-index above cells and below popovers.

Deferred: - Splitting the full row into scalar columns first and Map/JSON columns second (needs per-column type plumbing); not needed now that the grid values show at once.
- Tables whose time column has no detected prune column still scan the service's Timestamp column for the point lookup (1.7M rows on 50M); fixing needs a per-view prune override.

## D76 — Round 6 (user list, 2026-11-23)

**R6-PANELS.** - Link: `Edit in Visualize` shows for any panel with a dashboard uid and panel id (Grafana cannot disable a link). Panels with `observeVisualize` keep the old link (state in the URL). Others get `pi=<token>` (apply) which Visualize rewrites to `pi=<token>.k` after writing `ds`, `lens`, `q`, `filters` once; a reload keeps `.k`, re-runs the analysis for the warning and leaves the URL alone.
- Order on the page: the data view is switched first (the page's own view switch rewrites filters), then the URL is written, then `finishImport` (fields known) drops dimensions on missing fields and reports them. Nothing parsed is trusted: fields pass `sanitizeLens` / the discovered-field allow list, pills `sanitizeFilterPills`, state `decodeLens`.
- "Lossless" is conservative: any field override, transformation, non-default threshold / colour / custom option, link, repeat, unmapped option, library panel, extra target or a condition / column that was not carried is listed and makes the import partial. `replacePanelInDashboard` replaces the whole panel, so exactly that list is what is dropped.
- Unsupported panels are not blocked (user refinement): menu link and picker allow them; the replace goes through the same warning.
- The warning mentions Grafana's version history only because the e2e checks that saving adds a dashboard version.
- Parser: small tokenizer + recursive-descent reader (`sqlRead.ts`), bounded (20 000 characters, 4 000 tokens, nesting 40); anything unknown throws and becomes a reason.

Deferred: - Library panels are read from `/api/library-elements` when opened; the picker lists them as "library panel" without a conversion preview.
- `sumIf`-style conditional aggregates, arithmetic on aggregates (formulas), `LIKE` patterns other than `%text%`, ORDER BY on non-ranked columns, Discover logs tables: reported, not converted.
- Dashboards in the v2 schema: message only.

**R6-POPOVER.** Audit by measuring trigger and popup rectangles in Chromium at 1000x700 and 1600x900 with the splitters at min and max. Only measured defects were fixed. Menus that already render in a portal with fixed placement were left alone.

Deferred: - BreakdownPicker (260px, absolute, left-anchored) fits by about 9px at 1000px wide; it sits in the histogram toolbar being edited by another agent.

**R6-SEC.** Raw SQL, personal data views and the AI token location are left as designed; changing them needs a product decision.

Deferred: SHA-pinning of GitHub Actions; ollama image pin; moving the AI token to secureJsonData with a backend proxy; @grafana/* 13.3 bump.

**R6-TZ.** - `src/utils/timeZone.ts` is a small `useSyncExternalStore` store `{timeZone, fiscalYearStartMonth}`; the pick lives in localStorage (`clickhouse-observe.timeSettings`), validated on read and write (`browser` | `utc` | IANA id known to both moment-timezone and Intl, month integer 0-11). Non-React code uses `getTimeZoneSettings()` / `formatInZone` / `resolveRange`; components call `useTimeZoneSettings()` so they re-render, and memoised ticks/rows list the zone as a dependency.
- Bucket alignment NOT changed. Day / week / month / year buckets are `toStartOfInterval` in the column / server zone (UTC for the fixture), and the client side (fillEmptyBuckets, bucketEnd, stepBucket, partial-bucket detection, histogram brush ranges) plus the Visualize WITH FILL clauses and exported dashboard panels all assume that single alignment. Aligning them to the picked zone would need a validated IANA name in every one of those places, DST-aware step arithmetic in both SQL and TS, and a different SQL for dashboards; doing part of it would make buckets and gap-fill disagree. Consequence: a day bucket is a server-zone day, shown at its exact instant in the chosen zone (e.g. 19:00 the day before in New York). Sub-day buckets are unaffected except in zones with non-whole-hour offsets.
- Formatted CSV of the Visualize inspector uses the zone (it is the same text as the table); raw CSV, API, ISO strings and URL epochs are unchanged.
- The admin default time range (App config) is parsed in the viewer's zone at load; no zone is stored in the setting.

Deferred: - Zone-aligned day-or-larger buckets (see Decision).

**R6-UI.** - Sticky th keeps `background` opaque; hover/drag tints use `background-image: linear-gradient`. th z-index 6 (> cellToolbar 5).
- Histogram height: min 80, max 60% of window.innerHeight, key `clickhouse-observe.logsExplorer.histogramHeight`; no query re-run.
- Tab drop index = count of other tabs whose midpoint is left of the dragged tab's centre (`tabDropIndex`); onMove(id,to) unchanged.
- Tab strip: inner scroller holds the tabs, + and the all-tabs button stay outside it.

Deferred: - Spec line in docs/spec/10-discover.md still lists Kibana's Language toggle (describes Kibana).

**R6-SEC findings and dependencies.**

| Severity | Where | Exploit path | Status |
|---|---|---|---|
| Low | src/sql/kql/highlight.ts (valuePattern, splitHighlights) | A shared link with `q=aa*aa*aa*aa*aa*aa*bb` built one lazy-gap regex (`.*?` x N); a log cell that almost matches backtracked n^N and froze the tab | Fixed (max one gap per pattern, 5000-char scan cap, tests) |
| Low | src/data/traceViewChoice.ts:getRememberedView | Datasource uid `constructor`/`__proto__` in a trace-to-logs link returned an inherited function as the "remembered view id" | Fixed (own-property + string check, tests) |
| Low | .github/workflows/release.yml | `npm install` ignores the lockfile in a job with `contents: write`; `${{ github.ref_name }}` expanded inside `run:` | Fixed (`npm ci`, env vars, persist-credentials false) |
| Low | .github/workflows/cp-update.yml | No `permissions:` block (token default) | Fixed (`contents: read`; the job uses its own PAT) |
| Low (dev) | docker-compose.yaml | Passwordless ClickHouse `default` user, Ollama `OLLAMA_ORIGINS=*` and OTLP published on 0.0.0.0 of the dev host | Fixed for the 5 ports in this file (127.0.0.1). Grafana :3000/:2345 come from `.config/docker-compose-base.yaml` (not editable) and anonymous Admin is dev-only: not fixed |
| Info | src/types.ts:224, AppConfig.tsx | AI token is in plain `jsonData`; any signed-in user can read plugin settings and see it. Already documented in code. A real fix needs `secureJsonData` plus a backend proxy. Also the base URL is not scheme-checked, so an `http://` URL sends the bearer in clear | Not changed (product decision) |
| Info | src/sql/queryBuilder.ts:259-264, 436-440, 664, 1072 | Data-view column mappings (`columns.*`, `partitionTimestamp`) are emitted as raw SQL expressions by design. They come from admin `jsonData` or the user's own localStorage, never from URLs, dashboards or saved searches (verified: discoverSource/panelSource/urlState carry only q/filters/cols/sort/ds, and cols/sort go through isSafeColumnExpr/isSafeAlias) | Not changed (trust boundary = whoever can edit data views) |
| Info | .github/workflows/* | Actions pinned by tag, not commit SHA (checkout/setup-node/upload-artifact, grafana/plugin-actions) | Not changed; Dependabot (5-day cooldown) is configured |
| Info | docker-compose.yaml | `ollama/ollama` image unpinned (dev only); `otel-collector-contrib:0.114.0` is old | Not changed |

Checked and found sound (no change needed): no `dangerouslySetInnerHTML`/`innerHTML`/`eval`/`postMessage`; the only `window.open` is `noopener` to a fixed Grafana path; return URLs (`ret`, `returnTo`, `dash`/`panel`/`dfrom`/`dto`) are rebuilt as query params under the plugin route or validated by shape; dashboard and short-URL API paths accept only Grafana uid shapes; identifiers and strings go through quoteIdentPart/quoteString (lexer-faithful regexes), alias/sort/columns through isSafeAlias/isSafeColumnExpr; AI replies are only accepted when they name an existing column; JSON decoders type-check and storage reads are try/catch; user regexes in Visualize are only compiled for validation (execution is server-side RE2); CSV export guards `= + - @ TAB CR` and quotes headers; diagnostics bundle redacts literals, identifiers and config; permission helpers only gate UI (Grafana enforces on the API); no secrets in HEAD or history (pattern scan); lockfile: 1228 packages, all from registry.npmjs.org with integrity; `.npmrc` has `ignore-scripts=true`; install scripts only in @swc/core, @parcel/watcher, fsevents; licenses all permissive (MIT/Apache/ISC/BSD/BlueOak/0BSD/CC0, MPL-2.0 dual).

`npm audit` before: 36 (all), 17 (prod tree). After: 5 moderate, all the react-router family.

| Package | Before -> after | Note |
|---|---|---|
| @grafana/plugin-e2e | 3.9.1 -> 3.15.4 | dev |
| @grafana/sign-plugin | 3.3.1 -> 3.3.3 | dev |
| @playwright/test | 1.61.1 -> 1.65.0 | dev (1.65.1 is 9 days old, skipped) |
| @swc/core (+win32 optional) | 1.15.43 -> 1.16.22 | dev |
| @swc/helpers, @swc/jest, swc-loader | 0.5.23 -> 0.5.24, -> 0.2.39, -> 0.2.7 | dev |
| @testing-library/react | 16.3.2 -> 16.3.3 | dev |
| @types/node | 24.13.2 -> 24.19.2 | dev |
| @typescript-eslint/* | 8.62.0 -> 8.72.1 | dev (8.73.0 too new) |
| eslint | 9.39.4 -> 9.39.5 | dev |
| css-loader, sass, semver, prettier, terser-webpack-plugin, webpack, other eslint plugins | patch/minor bumps | dev |
| glob | 11.1.0 -> 14.0.4 | dev, advisory fix; `.config` uses it, build verified |
| @tanstack/react-virtual | 3.14.5 -> 3.14.26 | SHIPS in dist (3.14.28 is 1 day old, skipped) |
| react-router-dom | 6.30.4 -> 6.30.6 | SHIPS in dist |
| dompurify, js-cookie, moment, uuid, basic-ftp | overrides to ^3.4.17, ^3.0.8, ^2.31.0, ^11.1.1, ^6.2.6 | dev/type-only or Grafana-provided externals |

Remaining advisories (5 moderate): react-router 6.x, react-router-dom, react-router-dom-v5-compat (via @grafana/ui) and the @grafana/ui and @grafana/runtime nodes that depend on them. No fix exists on the v6 line (the fix is react-router 7.18.6, a major). Shipped part: `react-router-dom` 6.30.6 is bundled; `react-router` and `@grafana/*` are webpack externals (Grafana provides them at runtime). Not exploitable here: the only redirect is `<Navigate>` to a fixed route (`App.tsx:291`), there is no user-supplied `<Link>`/`navigate` target, and no SSR `deserializeErrors`.

Deferred majors: @grafana/data|ui|runtime|schema|i18n 13.0.2 -> 13.3.1 (keeps types at the minimum supported Grafana, `grafanaDependency >=13.0.0`; a bump would allow APIs missing at 13.0), @emotion/css 11.10.6 (Grafana's version, external), React 18 -> 19 (Grafana provides 18), jest 29 -> 30 and jest-environment-jsdom, eslint 9 -> 10 and eslint-plugin-jsdoc 52 -> 65, @grafana/eslint-config 10, @grafana/sign-plugin 4, @testing-library/jest-dom 8 (6.10.0 is deprecated; kept 6.9.1), @types/jest 30, @types/react(-dom) 19, typescript 7, webpack-cli 7, sass-loader 17, eslint-webpack-plugin 6, react-router-dom 7 (would clear the advisory but is a risky major).

Pins: the clickhouse datasource plugin 4.20.0 and `clickhouse-server:26.3-alpine` are pinned; the Grafana base image 13.0.2 is pinned in `.config`.

**View-switch filters (Discover).** `FilterPill.homeView` names the view a pill was disabled away from; `filtersForDiscoverSwitch` enables it again there. A pill the user re-enables on another view then belongs to that view; pinned pills follow their table.

## Round 7 (v0.80.0)

**Edit in Visualize after a Grafana edit.** Grafana 13 builds the panel menu's Extensions only when `!dashboard.state.isEditing`; the top bar / mega menu / chrome extension points accept only Grafana's own app. A panel link is the one entry left in edit mode: `withEditLink` writes it (with the panel's id) on every save from Visualize. Grafana copies links when a panel is duplicated, so `loadDashboardPanel(..., viaLink)` refuses when several panels carry the same link. `observeVisualizeSig` hashes query, type, overrides and transformations; options and field defaults are left out because Grafana fills in its defaults on every save (an edit to those alone is not detected). Panels saved before 0.80.0 have neither link nor signature until saved again.

**Visualize tabs.** `useSessionTabs` is shared with Discover. Unlike Discover, a link never replaces a tab in use (`lensTabInUse`). Supersedes round 3 #19 (side menu always empty). `finishOnLeave` writes storage only: the page still shows the tab until the navigation unmounts it.

**Document panel.** Supersedes round 3 row 3 (overlay): pushes, by user request.

## Round 8 (Visualize audit fixes)

Day+ buckets follow the user's zone (supersedes server-zone midnight); panels bake the zone at save. W1 limit 50,000 in the app, 10,000 in panels. Accepted: integers over 2^53 (JS numbers), automatic range labels / series order / heat map table row order / infinity in panels, Grafana-only percentage tooltips and reference lines, auto day+ panel buckets an hour off after DST, midnight-DST zones in panels, Discover's histogram stays UTC, abbreviations / durations in tables and gauges use Grafana's spelling.

## D96 — APM as a third area of Observe (APM build plan, 2026-12-16)
Plan doc: https://claude.ai/artifact/SJcaLRdeDPf2HaxA8UDEPY ; feature list with the user's priorities: https://claude.ai/artifact/WxAFprSavAMhvfag9injqv ; spec: `docs/spec/apm/`.
- **Option B:** APM pages inside the app (`/apm/*`, nav entry "APM"), plain React + @grafana/ui like Discover/Visualize (D3), Grafana panels through `PanelRenderer` where one fits (time series, node graph, traces). Frontend-only (D2).
- **Data:** the user's OTel collector (ClickHouse exporter + spanmetrics + service graph connectors, 72 h TTL). APM reads raw spans through an ordinary **traces data view** (Configuration → APM; automatic = first shared view on `otel_traces`), so KQL, pills, autocomplete and field discovery are Discover's. The shell (`src/apm/components/ApmShell.tsx`) makes that view the active one.
- **Contracts:** one builder per spec id (`DC-*`) returning `{id, source, sql, map}`; `useContract` runs it through `runQueryRows` (new QueryOp `apm`, refId = spec id). Components never build SQL.
- **Source choice** (`src/apm/sql/source.ts`): spanmetrics when the bucket is ≥ 60 s and every condition reads only `ServiceName` / `ResourceAttributes` (both exist on the metrics tables), service graph only without filters, raw spans otherwise. Detection = raw-only column names in the compiled SQL with string literals stripped.
- **Spanmetrics deltas** (`src/apm/sql/spanmetrics.ts`): one read of the duration histogram (Count = calls, Sum = ms, buckets, `status.code` = failures); per-series deltas with `lagInFrame` over `Attributes, ResourceAttributes, StartTimeUnix`, 120 s lookback, a flush at T assigned to T − 30 s. Bucket arrays cast to Array(Int64) (if() refuses mixed array types).
- **Failure rule:** status Error only, on both sources, so numbers do not jump when a filter moves a panel from SM to raw (HTTP 5xx with status Unset stays a success; Kibana's `event.outcome` differs here).
- **Enum spellings** differ per table (raw `Server`/`Error`, spanmetrics `SPAN_KIND_SERVER`/`STATUS_CODE_ERROR`): `src/apm/constants.ts`.
- `QueryBar` got two optional props (`hideDataViewPicker`, `placeholder`); Discover and Visualize unchanged.
