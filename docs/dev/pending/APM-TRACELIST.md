# APM-TRACELIST: top-level Traces list (feature 16, APM-TRACES-01 / DC-INV-03)

SQL impact: one extra column (`process.runtime.name`) in the existing read-only root-span query on `otel_traces`. No schema change.

## CHANGELOG
- Traces list columns sort on click: Name, Originating service, Latency (avg.), Traces per minute, Impact. The sort lives in the URL as `sortField` (`transactionName | serviceName | averageResponseTime | transactionsPerMinute | impact`) and `sortDirection` (`asc | desc`); absent = impact descending. Unknown URL values fall back to the default.
- Page (`page`, 0-based) and rows per page (`pageSize`: 10, 25 default, 50, 100) are in the URL; Back/forward and shared links keep them.
- Runtime badge next to the originating service (from `telemetry.sdk.language`, else `process.runtime.name`) with the runtime name in a tooltip.
- Empty state "No traces found for this query" / "Try another time range or reset the search filter." also for a query that does not parse (the red parse alert is hidden on this page only; the shell keeps the last good conditions).
- "Explore traces" (header and row action) open Discover with the span name, kind, duration and status columns; the row action also scopes to the group's service, span name and root spans.
- `< 0.1 tpm` formatting was already in `format.ts` (tested here).

## Decision
- Vanilla Grafana: kept `InteractiveTable` (manual sort through `fetchData`, sorting done in `tracesTable.ts` so the URL is the single state), Grafana `Pagination` and `Combobox` for the pager. A runtime "icon" is a small coloured badge (Grafana ships no language logos).
- Source: RAW only. Rebase `global-inventory.md` DC-INV-03: spanmetrics carry no parent id, and root spans that are not SERVER/CONSUMER (frontend-web, load-generator, accounting `order-consumed`) are invisible to them. The query is `ParentSpanId = ''` on `otel_traces`, so those services are listed.
- Explore hand-off lead columns are Discover's core Time and Service (isCore, restored from the view mapping), then span name, kind, duration, status.
- Shared files touched (additive): `constants.ts` (`RES_ATTR.runtime`, `APM_URL.sortField/sortDirection/page/pageSize`), `ApmContext.ts` (`queryError`), `components/ApmShell.tsx` (provides `queryError`, hides the parse alert on `/apm/traces`).

## Left nav / breadcrumb on APM pages
- Observed: on `/apm/traces`, `/apm/service-map` and `/apm/dependencies` the left nav highlighted "ClickHouse Observe" (not APM) and the breadcrumb was `More apps > ClickHouse Observe` without "APM"; `/apm/services` and service pages were fine.
- Root cause: Grafana marks a plugin page active when the current URL starts with the include's `path` (`buildPluginSectionNav`: `currentUrl.startsWith(page.url)`). The APM include pointed at `/apm/services`, so only URLs under it matched. `src/plugin.json` already has `/apm` (commit da0fb8d), but the dev build kept serving the OLD `dist/plugin.json` (`/apm/services`): webpack's filesystem cache (`node_modules/.cache/webpack`) is shared by every worktree through the node_modules junction and replays the copied `plugin.json` asset. A normal build from a clean cache (CI, release) ships `/apm`.
- Verified: with `dist/plugin.json` regenerated from `src/plugin.json` and the container restarted, all of `logs`, `visualize`, `apm/services`, `apm/traces`, `apm/service-map`, `apm/dependencies`, `apm/services/checkout/overview` highlight APM and show `More apps > ClickHouse Observe > APM`. No source change was needed for all APM top-level pages; shared files touched for this: none.
- Dev note: after changing `plugin.json`, copy it into `dist/` (replace `%TODAY%`, `%VERSION%`) or clear the webpack cache, then restart Grafana.

## Data source per panel
- Traces table: raw (`otel_traces`, root spans). Search, filters and environment compile into the same WHERE.

## Measurements (lab, otel-lab-clickhouse, docker exec wall time, 5.4 M spans / 1.4 M roots per 24 h)
| Range | Time |
| --- | --- |
| 15 min | 0.26 s |
| 3 h | 1.6 s |
| 24 h | 3.4 - 4.7 s |

A bare `count/sum/countIf` over the same roots takes 0.54 s for 24 h: the cost is the `argMax` of the transaction type (map lookups on `SpanAttributes`) and of the resource attributes over every root row.

### Proposed faster path (not built)
1. Aggregate groups first (service, name, count, failures, sum of duration): 0.54 s on 24 h.
2. Fetch type, language and runtime in a second query only for the groups of the visible page, with `any()` (not `argMax`; `any` already gives 2.9 s instead of 4.7 s on the full set) restricted by `(ServiceName, SpanName) IN (...)`; runs in the ordering-key prefix, so it is cheap.
3. Optionally cache phase 1 per range in the page so sorting and paging never re-query (already the case: sorting and paging are client side).

## TESTING
| Case | Where | Status |
| --- | --- | --- |
| Sort fields, URL parsing, paging clamps, runtime badge, tpm format, explore columns | `src/apm/__tests__/tracesTable.test.ts` | jest |
| Contract SQL and map (incl. runtime) | `src/apm/__tests__/traces.test.ts` | jest |
| List, sort URL, pager URL, empty states, Explore, nav entry | `tests/features/apm-tracelist.spec.ts` | not run (coordinator) |

## Deferred
- Kibana's header kebab (Add data / Storage explorer / Settings).
- The faster two-phase query above.
