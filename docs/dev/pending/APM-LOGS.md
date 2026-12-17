# APM-LOGS (feature 20): logs in APM

Spec: `docs/spec/apm/logs.md` (APM-LOGS-01..14). Base: `feat/apm-tracelist` (PR 99). Lab table `otel.otel_logs`.
SQL impact: all raw (`source: 'raw'`) reads of the logs data view; no spanmetrics/service-graph use.

## CHANGELOG
- Service Logs tab (`/apm/services/:svc/logs`): volume bars by normalised level, then log events (Grafana's Logs panel via `PanelRenderer`) or log patterns (table with Events, Change type, Change at, Timeline spark). Mode in URL `mode=patterns` (absent = events).
- "Open in Discover" hands the service pill, the search and the pills that fit logs to Discover on the logs view.
- `TraceLogs` component (trace / span logs, oldest first, padded trace window, "Trace logs in Discover") and `useTraceLogCounts` hook (total, errors, services, logs per span).
- Contracts `contracts/logs.ts`: events, volume, patterns, trace logs, trace counts, error log groups (`errorLogGroupsQuery`, `dedupeLogErrors`), `levelSql`, `errorSql`.
- Severity: SeverityNumber ranges, text fallback only when the number is 0.
- APM settings: logs data view (existing) plus logs span id and severity number column roles (`logsSpanIdColumn`, `logsSeverityNumberColumn`); the Logs tab is hidden when no logs view resolves.
- Logs view auto-detection prefers the same datasource and database as the traces view.
- `ApmChart` gains `chartType: 'bar'` and a `count` format.

## Decisions
- Vanilla Grafana first: events use the built-in Logs panel (level colours, details, wrapping) rather than an embedded `LogsExplorer` (the spec's "embedded Discover" needs an embedded mode that does not exist; Discover remains one click away). Volume uses the shared `ApmChart` (Visualize XY) stacked bars. Patterns use `InteractiveTable`.
- Patterns: every token with a digit becomes `*` (fixes the spec's product-id defect without a second pass), grouped in ClickHouse per timeline bucket, merged and top-100 in TS.
- Error log = `SeverityNumber >= 17` OR `exception.type` set OR normalised level error/fatal. Dedupe vs span errors is per group via the sample trace+span key (`spanErrorKey`); the Errors owner supplies the span-side key set.
- Search: KQL compiled against the logs view; pills on span fields dropped with a visible note.

## Round 2 (feat/apm-logs, PR 102)
- BUG fixed: patterns "Change type" always Other and the same "Change at" for every row. Root cause: spec rule "Other = first bucket with events" is bucket 0 (the range start) for every steady pattern; the SQL and the bucketing were correct (lab-checked). `changeOf` now finds the bucket where the timeline steps (best two-sided mean split, >= 50% shift, >= 5 events moved) and returns no change point for flat timelines (shown `-`). Spec APM-LOGS-04 updated. Jest: "gives each pattern its own change point".
- Integration: the waterfall span flyout Logs tab, the trace page Logs tab and the transaction sample card's Logs tab now render `<TraceLogs>` (logs view + column roles, hidden when no logs view). Tabs show `Logs (N)` (`useTraceLogCounts`); waterfall rows with logs show a file glyph (`apm-waterfall-log-glyph`). Removed the duplicate implementations: `spanLogsQuery` (contracts/trace.ts), `traceLogsQuery`/`TraceLog` (contracts/transaction.ts), `SpanLogs` (SpanFlyout), the sample card's own log table, `errorLogsQuery`/`ErrorLog` (contracts/errors.ts).
- Errors tab "Errors from logs": now `errorLogGroupsQuery` (grouped by exception type, honours search/pills/env through `useLogsScope`) + `spanErrorKeysQuery` (errors.ts, span side) + `dedupeLogErrors`. Groups whose sample span already has that exception show "Log + span event".
- Patterns: row actions (filter for / filter out / details), removable filter chips (apply to volume, events and patterns; state is local, not in the URL), details flyout (the pattern's own events, same scope as the row), "Based on a 30% sample" when the range holds more than 1M logs (`cityHash64(Timestamp) % 10 < 3`; counts are the sample's, not scaled). Discover from the flyout adds a `contains` pill on the longest literal run of the pattern (Discover has no pattern filter).
- Empty body fallback (14): body = Body, else EventName, else ScopeName; the event name also shows as a label in the Logs panel. Uses the exporter's `EventName`/`ScopeName` column names (constants in contracts/logs.ts, like `SeverityNumber`); a custom logs table without them would fail events.
- Overview log charts (12): `Log rate` (stacked by level) and `Error logs` line under the service overview charts, opt-in via APM settings "Log charts on the service overview", hidden when the service has no logs in the range; `Open Logs` link.
- Correlation health (10): Configuration > APM, on demand, last hour, per service logs / with trace id / trace found / span found, amber flag under 50% span found. Lab: 4 s for 400k logs, kafka 0%, frontend-web 21%.
- Shared files touched this round: `src/types.ts` (apm jsonData fields), `settings.ts`, `ApmSettingsSection.tsx`, `ServiceOverview.tsx` (one line + hook), `TraceWaterfall.tsx`, `waterfall/SpanFlyout.tsx`, `waterfall/WaterfallRowView.tsx` (optional `logCount` prop), `TracePage.tsx`, `TraceSamples.tsx`, `contracts/trace.ts`, `contracts/transaction.ts`, `contracts/errors.ts`, `pages/ErrorsTab.tsx`, tests of those (`waterfall`, `transaction`, `errors`). `TraceWaterfallProps` unchanged.

## Integration points for other agents
- `<TraceLogs traceId start end spanId? />` (components/TraceLogs.tsx), `useTraceLogCounts` (state/), `LogVolumeChart` (components/), `errorLogGroupsQuery` + `spanErrorKeysQuery` + `dedupeLogErrors`.

## Data source per panel
Log volume / events / patterns / trace logs / counts / error groups: raw logs table.

## Measurements (lab, 3 d, 3.0M log rows)
All six contracts execute without error. Error-log groups query on the whole table ran in 1.6 s (cold, no service filter); service-scoped queries use the `ServiceName` sort key.

## TESTING
- jest `src/apm/__tests__/logs.test.ts` (SQL shape, mapping, levels, patterns, trace counts, error groups, dedupe).
- e2e `tests/features/apm-logs.spec.ts`: not run (coordinator).

## Deferred
- APM-LOGS-01 save-time validation query, environment column override, configurable threshold (fixed 17). APM-LOGS-10 5-minute cache of the correlation result.
- APM-LOGS-02 embedded Discover, empty-state hint by 3-day count; Logs tab visibility by data (hidden only when no view).
- APM-LOGS-04 pattern filter state in the URL; sampled counts are not scaled up.
- APM-LOGS-06 inbound `spanId` key in Discover: skipped. Plan: add `spanId?: string` to `DecodedLogsUrlState` (src/data/urlState.ts, parse like `traceId`, hex-only sanitising) and seed a pill in LogsExplorer.tsx next to the traceId one, but that needs a span-id column role on the data view (`config.columns.spanId` does not exist; APM keeps it as a setting), so it is a core data view change, not additive. Today APM links carry a ready `filters` pill (SpanId = x) which Discover already accepts. "Open in APM" from Discover rows also deferred.
- APM-LOGS-13 alerts; 14 EventName chip is a Logs-panel label rather than a styled chip.

## Fix round (integration QA, 2026-12-16)
- Pattern change type: `spike` (>= 5 events in a short burst of at most 2 buckets reaching half the peak, and above mean + 3 sd or >= 3x the mean of the other buckets), `step` ("Step change", change at the step bucket) or `none` ("No change", change at "-", for flat timelines). "Other" is no longer shown. The old z-score rule could hardly fire over 14 buckets (max z = 3.47). Lab: most 1 h patterns are flat (event streams at a constant rate), so "No change" is the expected label there.
- Trace page Logs tab: the list fits its content, up to the room left under it in the window (`TraceLogs fit`), instead of a fixed 560 px; the sample card and span flyout keep their heights. `pages/TracePage.tsx` touched (one prop).
