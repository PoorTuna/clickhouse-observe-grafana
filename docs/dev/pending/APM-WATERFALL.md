# APM-WATERFALL: trace waterfall and full trace page (feature 4)

SQL impact: new raw-span queries on `otel_traces` and its `_trace_id_ts` lookup table, and one on `otel_logs` (flyout Logs tab). No other tables, no DDL.

## CHANGELOG

- APM trace page `/apm/traces/:traceId`: the whole trace as a waterfall, Open in Discover, a Logs tab when a logs view is configured, malformed ids rejected before any query.
- `TraceWaterfall` (props unchanged): depth-first rows with fold toggles and descendant counts, service-coloured bars on a shared axis, duration labels, failure badges, fold-all, services legend.
- Show critical path switch (URL `cp=1`): self-time segments drawn dark inside the translucent bar (port of Kibana's getCriticalPath).
- Clock-skew correction, orphan and multi-root handling (partial-trace warning), missing-entry warning.
- Error markers (red squares) at the exception time and a View error link on rows with exception events; the link opens the service Errors tab with `trace=` and `span=`.
- Span / transaction flyout (Grafana Drawer, URL `span=`, `ftab=`): name, service, dependency and transaction links, duration share, HTTP line, database statement, exceptions with stack, span links counts, Metadata tab (span attributes, resource attributes by prefix), Logs tab, Open in Discover.
- `traceDiscoverUrl` hand-off (handoff.ts, additive).

## Decision

Vanilla Grafana first, so the Traces panel was spiked (PanelRenderer, `traces` plugin, a data frame built from the DC-WF-01 rows; screenshot `C:\Users\Ariel\co-wt\apm-waterfall-shots\spike-traces-panel.png`). It renders the 174-span test trace correctly and brings a minimap, text search, a critical path filter, an errors filter and its own span detail drawer. It was not chosen because the spec and the host contract need things it cannot do:

- PanelRenderer has no callbacks, so no controlled selection (`selectedSpanId` / `onSelectSpan`, URL `span=`), no focus/scroll to the host's span, no way to react to a click.
- No clock-skew correction, no error markers on the timeline, no "View error", no links from the details to the service, dependency, transaction, Discover or the errors tab, no Drawer content we control (Logs of the span, exceptions).
- Fold state and critical path switch are not in the URL.

So rows, axis, critical path and marks are drawn in `components/waterfall/*` with Grafana theme tokens and `@grafana/ui` parts (Drawer, Switch, IconButton, Badge, Tabs, CollapsableSection). Pure logic (tree, skew, critical path) is in `tree.ts` / `criticalPath.ts` with jest tests. Possible later addition: an "Open in Grafana Traces view" toggle for the minimap and search.

Other decisions:
- Trace lookup through `<traces table>_trace_id_ts` (window, then span query pruned by it); `LIMIT 1 BY SpanId` removes the browser SDK triplicates. Cap 5000 spans.
- Several parentless spans (browser document loads): the earliest is the root, the others hang under it like orphans (deviation from Kibana's "last parentless", documented in the rebase file).
- "View error" targets the Errors tab (`trace=`, `span=` keys); apm-errors decides how it filters. Exceptions are read from span events (`exception`), no grouping key here.
- The flyout is a Drawer in the `lg` size (about half the window); an exact 50% width is not available without the deprecated `width` prop.

## Data source per panel

All raw (`otel_traces`): items, errors, span detail (+ incoming links over a +-4 day window). Logs tab: `otel_logs` through the logs view.

## Measurements (lab, trace of 174 spans / 11 services)

Items query returns in tens of ms; errors and detail about 1.3 s for the three queries together including the link scan (the incoming-link count scans the Links column of the window; the rebase file suggests a bloom filter on `Links.TraceId` for 72 h of data).

## TESTING

| Case | Type | Status |
| --- | --- | --- |
| tree, skew, orphans, folding, critical path, contracts, span facts (`src/apm/__tests__/waterfall.test.ts`) | jest | passing |
| `tests/features/apm-waterfall.spec.ts` (fold, fold-all, cp in URL, flyout + Esc, View error + marks, bad id) | e2e | not run (coordinator) |

## Deferred

- Trace samples pager, "View full trace" flyout and the Timeline / Metadata / Logs tabs of the sample (APM-WATERFALL-01): owned by the transaction detail page (apm-txn); the waterfall takes `traceId` and `focusSpanId`.
- Investigate menu (APM-WATERFALL-06): container/host/trace logs links; not built.
- Licence-gated items (-07) do not exist here.
- Error squares are not clickable; circle markers for async boundaries not drawn.
- Stack trace and Links tabs of the flyout (stack is shown inline with the error); outgoing/incoming link lists (counts only).
- Virtualised rows: traces over a few thousand spans render all visible rows (initial fold keeps big traces to two levels).
- Waterfall `entryId` (subtree only) is implemented in `buildWaterfall` but not exposed as a prop.

## Fix round (2026-12-16, fix-txnmet)

- Flyout: the exception message is shown once (status-message banner dropped when an exception carries it, card message dropped when the stack repeats it); a tiny duration share reads "< 0.1%"; a missing trace page hides the Timeline / Logs tabs and "Open in Discover" (`TraceWaterfall` got an optional `onEmpty` prop).

## Round 3: span view (feat/apm-span-view)

HyperDX reference (`ClickHouse/ClickStack`, `packages/app/src`): its side panel shows the span's attributes in collapsible groups with a copy action and renders SQL statements in a read-only code block; Kibana's flyout (spec `docs/spec/apm/behaviour-*.md`) keeps the transaction/dependency links and the share of duration. The flyout here keeps all Kibana behaviour and adds the readable layout.

- Header: name, service link, kind badge, HTTP status, Success/Failure badge, subtype. Three tiles: duration (meter, % of trace, % of transaction), start offset from the trace start, started at.
- Tabs (URL `ftab`: absent = overview, `attributes`, `events`, `logs`): Overview = semconv blocks (Database, HTTP, RPC, Messaging; only rows with a value) and the span's exceptions; Attributes = span / resource-by-prefix / scope attributes with a search box (key or value) and copy per value; Events & links = every event with its offset in the span and attributes, outgoing links (open the linked trace), incoming link count; Logs unchanged.
- Database block: system, namespace, operation, table, server, user and the statement via the shared `components/DbStatement.tsx` (pretty-printed SQL, theme-coloured keywords/strings/numbers, copy button, Normalised toggle; `compact` + `maxChars` mode for table cells). The tokenizer / formatter / normaliser is `src/apm/dbStatement/format.ts` (no dependency, tested). "Open in Databases" links to `apm/databases/query?dbq=<hash>&dbsys=<system>`; the hash is computed in the span-detail query (`dbQueryHash`) with the same expression the Databases pages group by (`cityHash64(normalizeQuery(stmt))`, command systems keep the command word).
- Waterfall rows: DB spans (`spanType = db`) get a database icon and a one-line statement preview (first 200 characters, from `traceItemsQuery`).
- Contract changes (`contracts/trace.ts`): `TraceItem.dbStatement`, `SpanDetail.events` and `SpanDetail.dbQueryHash`. Validated on the lab (postgresql and redis spans).
- Shared file: `constants.ts` gets `APM_URL.dbQuery = 'dbq'`, `APM_URL.dbSystem = 'dbsys'`.
