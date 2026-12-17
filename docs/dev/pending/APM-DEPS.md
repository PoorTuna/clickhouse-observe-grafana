# APM-DEPS: dependencies inventory, dependency detail, service Dependencies tab (feature 11)

Branch `feat/apm-deps` (base `feat/apm-traces`). Specs: APM-DEPMAP-01..06, DC-DEP-01..11 (`rebase/dependencies-map.md` wins).
SQL impact: new read-only queries on `otel.otel_traces` (raw exit spans); no schema change.

## CHANGELOG
- Dependencies inventory (`apm/dependencies`): every backend (db, cache, queue, external host) the services call, with latency, throughput, failed rate, a sparkline each, and the impact bar; sortable (default impact desc), 25 per page, per-row Discover hand-off.
- Dependency detail (`dependencies/overview?dep=`): latency / throughput / failed-rate charts with the comparison overlay and brush zoom, type badge, upstream services table (links to the service overview).
- Operations tab (`dependencies/operations?dep=`): span names with the same metrics and sparklines.
- Operation page (`dependencies/operation?dep=&op=`): three charts scoped to the operation, latency distribution (log scale, failed spans, 95p marker, click-and-drag range stored in `lr`), trace sample pager (`sample`) with summary, "View full trace" (`apm/traces/:id?span=`), "Open full trace in Discover", and `<TraceWaterfall>` for the sample.
- Service Dependencies tab: stacked "Time spent by dependency" chart (top 20) and the table; instrumented services link to their overview, backends to the dependency page.

## Decision
- Source is raw spans for every panel. Spanmetrics have no destination; the service graph (sg) cannot exclude browser spans, takes no filters, names virtual nodes differently (`astronomy-db` vs `postgresql`) and has no per-operation data. Destination expression, type / subtype and RUM exclusion per `rebase/dependencies-map.md` (`sql/dependency.ts`).
- Service vs backend: a destination whose sampled exit spans have a child SERVER / CONSUMER span is a service (dropped from the inventory, named by callee on the service tab). Kibana samples too: the sample is 50 exit spans per destination from the last 30 minutes of the range (joining every server span took 12 s on 8 h).
- Impact = min-max of latency x throughput (contract DC-DEP-01 step 5), computed in TypeScript.
- Vanilla Grafana: `InteractiveTable`, `Combobox`, `Tab`s, `Sparkline` (via Spark), the Visualize XY chart through `ApmChart`. The latency distribution is a small custom SVG: Grafana's histogram / bar panels have no click-and-drag range selection and no log count axis; Visualize's XY chart only brushes on a time axis.
- Distribution buckets are fixed log steps (20 per decade), not Kibana's 100 steps between min and max: one scan, no min / max pass.
- Shared files touched (additive): `constants.ts` (`APM_URL.spanName` = `op`, `APM_URL.latencyRange` = `lr`), `components/ApmChart.tsx` (optional `chartType` prop for the stacked area).

## Data source per panel
| Panel | Source |
| --- | --- |
| Inventory, sparklines, service tab, time spent, upstream, operations, samples, distribution, charts, metadata | raw (`otel_traces`) |
| (none) | sm, sg |

## Measurements (lab, ClickHouse, cold client call)
| Query | 15 min | 8 h |
| --- | --- | --- |
| Inventory | 0.9 s | 8.7 s |
| Service dependencies (checkout) | 0.9 s | 0.8 s |
| Operations (postgresql) | 3.5 s (8 h) | |
| Latency distribution | 1.8 s (8 h) | |
Reading `SpanAttributes` of 1.5 M exit spans costs about 4 s; a rollup (`otel_dep_1m`, see DC-DEP-02) is the fix for long ranges.

## TESTING
| Case | Result |
| --- | --- |
| jest `src/apm/__tests__/dependencies.test.ts` (contracts SQL + map, impact, collapse, distribution, KQL hand-off) | pass |
| e2e `tests/features/apm-deps.spec.ts` | not run (coordinator) |
| Browser check with screenshots (`C:\Users\Ariel\co-wt\apm-deps-shots\`) pass (inventory, detail, operations, operation, service tab) |

## Deferred
- Sort, page and page size in the URL (`sortField`, `page`): the tables sort client-side, not URL-bound.
- Comparison values in the table sparklines (previous period dashed series); charts have it.
- KQL-bar suggestions for `span.destination.service.resource`; environment-specific icons per agent.
- Drag-selecting a range on the distribution filters the samples only, not the three charts above it (Kibana filters samples only too).
- Rollup table for ranges over a few hours (inventory is 8.7 s over 8 h).
- Destinations whose callee only appeared before the last 30 minutes of the range (container IPs that changed) show as backends.
- Kafka consumer edges (span links) and the `Investigate` menu.
- Sample timeline "Metadata" / "Logs" tabs belong to the waterfall (apm-waterfall).

## Fix round (manual QA, 2026-12-16)
- Map -> dependency link: the dependency detail accepts the map / service graph name of a backend. `destinationIn` (sql/dependency.ts) matches `dep` OR `server.address` OR `peer.service` OR `messaging.system` (`astronomy-db` -> postgresql, `valkey-cart` -> redis, `kafka` -> every kafka topic); used by the detail contracts and, with `scope.aliases`, by the detail charts / sparklines (`DependencyCharts` folds the matched destinations into one series). Inventory queries are unchanged. Verified on the lab: astronomy-db, kafka, valkey-cart, postgresql all show upstream services.
- Operation latency distribution: fills the card width (measured width instead of a fixed viewBox, the old one left ~240 px of dead space) and the selection overlay is a text-colour wash with an outline (visible over the blue bars in both themes).
- "Time spent by dependency": series colours in an order with distinct neighbours (the theme palette lists several greens / yellows in a row). One-point series still draw as dots (ApmChart, not touched).
- Deferred, slow long ranges: measured on the lab (24 h, 7.8 M spans, 2.8 M exit spans, machine loaded by ingestion): inventory 17 s, upstream table 6 s, exit-span scan alone 8-13 s. The cost is reading the `SpanAttributes` / `ResourceAttributes` maps of every exit span; no sampling key, prewhere or coarser bucket changes that. Plan: a materialized view of exit spans per minute (service, dep, dtype, dsub, calls, failures, sumUs) feeding the inventory, overview charts and service tab; or use the service graph for unfiltered ranges (names differ: needs the alias mapping above).
