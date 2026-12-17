# Kibana APM vs ClickHouse Observe APM: parity matrix

Date 2026-12-17. Read-only audit of `C:\Users\Ariel\clickhouse-observe-grafana-dev` (branch `feat/apm-servicemap`, head 6fe3ab3) against `docs/spec/apm/behaviour-*.md`, `logs.md`, `metrics.md` and the contracts. Evidence paths are relative to `src/apm/` unless they start with `tests/` or `docs/`. Statuses: DONE, PARTIAL, MISSING, N/A (not applicable: Kibana needs a licence/ML or the concept is Elastic-specific).

How it was built: every behaviour section of the specs was matched against components, contracts, URL keys and the e2e specs (`tests/features/apm-*.spec.ts`, 13 files, 61 tests). Rows group related bullets of one spec section, so 167 rows cover roughly 400 bullets. The `docs/dev/pending/APM-*.md` "Deferred" lists were used as hints and then checked against the code; they are partly stale (map minimap, legend, find and fullscreen are built; the pending doc says they are not). Nothing was run: no browser, no container, so runtime claims about timing come from STATE.md, HANDOFF.md and `co-wt/probe-r5/*/REPORT.md`.

Two spec conflicts the owner should know before reading the bug list:
1. `behaviour-service-overview.md` APM-ANN-01 says Kibana derives version markers; `behaviour-licensed.md` APM-LIC-08 says Kibana 9.6 does not and only shows stored annotations. The code derives them. Keep (useful), but fix the spec.
2. `behaviour-service-overview.md` APM-OVR-08 / TXN-05 say impact is normalised so the top row is 100; `contracts/service-overview.md` DC-OVR-04 (verified) says impact is the share of total time (rows sum to 100). The code follows the contract. Not a bug.

## 1. Summary

| Area | DONE | PARTIAL | MISSING | N/A | Rows |
| --- | --- | --- | --- | --- | --- |
| Inventory (global chrome, inventory, traces list, settings) | 14 | 7 | 11 | 4 | 36 |
| Service overview (shell, charts, panels, annotations) | 10 | 11 | 6 | 0 | 27 |
| Transactions / traces | 10 | 4 | 3 | 0 | 17 |
| Waterfall / errors | 8 | 3 | 3 | 1 | 15 |
| Dependencies / map | 9 | 4 | 9 | 1 | 23 |
| Signals / alerts | 2 | 4 | 2 | 1 | 9 |
| Logs | 10 | 3 | 1 | 1 | 15 |
| Metrics (incl. infrastructure) | 9 | 4 | 3 | 0 | 16 |
| Licensed (Kibana trial features) | 3 | 1 | 3 | 2 | 9 |
| Total | 75 | 41 | 41 | 10 | 167 |

Reading: the transaction, trace, waterfall, error, dependency, log and metric screens are at or above Kibana. The gaps are concentrated in four themes: (a) Kibana's cross-cutting chrome (row action menus, comparison on global pages, alert/SLO entries, service groups, badges), (b) the licensed or ML features, (c) the Investigate menu and map filter panel, (d) performance of three heavy pages (map 24 h, dependencies inventory, traces list 24 h, databases 24 h).

Features Observe has that Kibana does not (not scored): Databases tab (query list, detail, normalised statements), HyperDX-style sampled service map with p50/p95/p99 on nodes, log patterns without ML, correlations without a licence, metrics dashboards for .NET, Visualize hand-offs on every chart, log correlation health panel.

## 2. Matrix

| Area | Spec ref | Behaviour | Status | Evidence | Gap |
| --- | --- | --- | --- | --- | --- |
| Inventory | behaviour-global-inventory GLOBAL-01 | Applications nav entries and tabs keep range, env and filters | DONE | components/ApmShell.tsx:35-41,171-185 | Tabs are Services, Traces, Dependencies, Databases (extra), Service map. No Service groups tab. |
| Inventory | GLOBAL-01 | Service row link carries transaction type and filter context | DONE | pages/ServicesPage.tsx:117-130 | none |
| Inventory | GLOBAL-02 | Header Alerts popover (threshold, error count, manage rules) on the global pages | MISSING | only per-service alerts/AlertsMenu.tsx | no global Alerts menu on inventory, traces, deps |
| Inventory | GLOBAL-02 | Header SLOs popover and No SLOs badge | MISSING | no SLO code in src/apm | see decision D3 |
| Inventory | GLOBAL-02 | Header Add data link | N/A | air-gapped; data comes from the collector | none |
| Inventory | GLOBAL-02 | Header kebab (Storage explorer, Settings) | PARTIAL | settings live on Configuration page: components/ApmSettingsSection.tsx | no kebab on Traces/inventory (pending APM-TRACELIST deferred); Storage explorer missing |
| Inventory | GLOBAL-02 | Row actions menu (Open traces/logs in Discover, alert and SLO entries) | MISSING | pages/ServicesPage.tsx columns end at failureRate (:218-228) | add Actions column; Discover handoff exists in handoff.ts |
| Inventory | GLOBAL-03 | Query bar applies on Enter, field and value suggestions | DONE | components/ApmShell.tsx:149-181 (Observe QueryBar, loadValues) | Syntax is Observe search over OTel columns, not ECS KQL (intended) |
| Inventory | GLOBAL-03 rule 2 | Invalid query keeps previous result, no endless spinner | DONE | components/ApmShell.tsx:107-124,189 (lastGood + error Alert) | Kibana shows nothing; we show an Alert (better) |
| Inventory | GLOBAL-04 | Date range picker, refresh, auto-refresh, prev/next/zoom-out | DONE | components/ApmShell.tsx:158-168 (QueryTimeControls, refresh interval :94-101) | Grafana picker presets differ from EUI list; verify shift buttons in QueryTimeControls |
| Inventory | GLOBAL-04 rule 3 | Range change recomputes comparison offset (1d up to 24h, 1w for 7d) | PARTIAL | pages/ServicePage.tsx:128-134 | range over 24h turns comparison OFF instead of switching to Week before (bug B1) |
| Inventory | GLOBAL-05 | Environment selector All / names / Not defined | DONE | components/ApmShell.tsx:195-209, contracts/environments.ts:20-57 | Lab has no environment attribute so only All/Not defined are exercised |
| Inventory | GLOBAL-06 | Comparison toggle on inventory, traces, dependencies inventory | MISSING | comparison only in pages/ServicePage.tsx:75-92 and dependency detail | Not on global pages; no checkbox, only select; 1w needs retention over 72h TTL |
| Inventory | GLOBAL-07 | URL state for every filter and table sort/page | DONE | constants.ts:58-130, servicesTable.ts | Own key names (env, cmp, lat, sortField...) instead of Kibana names; serviceGroup key absent |
| Inventory | GLOBAL-08 | Columns Name, Environment, Transaction type, Latency, Throughput, Failed rate | DONE | pages/ServicesPage.tsx:151-228 | Transaction type always shown (Kibana only at 1920px); one row per service by dominant type (decision D2 done) |
| Inventory | GLOBAL-08 | Environment shown as count badge with tooltip | PARTIAL | pages/ServicesPage.tsx:170-176 joins names with commas | no badge / tooltip |
| Inventory | GLOBAL-08 | Language icon on the name | PARTIAL | pages/ServicesPage.tsx:137 text chip (RuntimeIcon exists, used on Traces page) | use RuntimeIcon |
| Inventory | GLOBAL-08 | Sparkline with dashed previous-period series when Comparison on | MISSING | contracts/inventory.ts:70-90 (single series) | add shifted query |
| Inventory | GLOBAL-08 | Default sort throughput desc; header click: first click ascending | PARTIAL | servicesTable.ts:15; pages/ServicesPage.tsx:192,204,216 sortDescFirst | first click goes descending (bug B2) |
| Inventory | GLOBAL-08 | Remaining Services overflow row | N/A | fixture artefact of Kibana aggregate cap | none |
| Inventory | GLOBAL-08 | Pagination 10/25/50 with page and pageSize in URL | DONE | pages/ServicesPage.tsx:100-125, tracesTable.ts:18 | extra 100 option |
| Inventory | GLOBAL-08 | Search services by name box | MISSING | no input in pages/ServicesPage.tsx | query bar ServiceName filter is a workaround; add instant filter |
| Inventory | GLOBAL-08 | What are these metrics help popover | MISSING | only source note :86-92 | S |
| Inventory | GLOBAL-08 | Health column (ML anomaly) | N/A | needs Elastic ML | see D1 |
| Inventory | GLOBAL-08 | Alerts column or badge when alerts are active | MISSING | alerts/useApmAlerts.ts exists per service only | needs one alert-state query per page |
| Inventory | GLOBAL-09 | Loading, empty, error states | DONE | pages/ServicesPage.tsx:74-93 | texts differ from Kibana, fine |
| Inventory | GLOBAL-10..12 | Service groups: list, create/edit/delete modal, group inventory and group map | MISSING | no code | decision D4 |
| Inventory | GLOBAL-13 | Top-level Traces page: root transaction groups, sort, impact, empty state | DONE | pages/TracesPage.tsx, contracts/traces.ts:50-80 | raw spans only, slow on 24h (perf P1) |
| Inventory | GLOBAL-13 | Explore traces / row Explore traces to Discover | DONE | pages/TracesPage.tsx:107,232 | none |
| Inventory | GLOBAL-14 | General settings (max services, default env, progressive loading, inspect queries) | PARTIAL | settings.ts, components/ApmSettingsSection.tsx (data views, logs roles, log charts toggle) | no default environment, max-services, sampling or inspect settings |
| Inventory | GLOBAL-15 | Indices settings | DONE | settings.ts resolveApmSettings (data views replace index patterns) | none |
| Inventory | GLOBAL-16 | Custom links settings | MISSING | no code | decision D6 |
| Inventory | GLOBAL-17 | Agent configuration, Agent explorer, Agent keys, Schema | N/A | Elastic APM Server concepts; OTel SDK config is env vars or OpAMP | see D7 |
| Inventory | GLOBAL-18 | Service map entry page | DONE | pages/ServiceMapPage.tsx | no licence gate by design |
| Inventory | GLOBAL-LAYOUT | Responsive breakpoints | PARTIAL | not audited; time controls wrap at 1280px (STATE round 5) | visual audit needed |
| Inventory | Storage explorer (feature 23) | Per-service storage size and indexing stats | MISSING | no code | CH system.parts based alternative, decision D8 |
| Overview | OVR-01 | Header with name and back link keeping context | DONE | pages/ServicePage.tsx:63-67 | none |
| Overview | OVR-01 | Agent / OTel / container / cloud badges with popovers (version, runtime, SDK, namespaces, instances) | MISSING | pages/ServicePage.tsx header has none | all data is in resource attributes; S/M |
| Overview | OVR-01 | Alerts menu with Latency / Failed rate / Error count rules and Manage rules | DONE | alerts/AlertsMenu.tsx, alerts/RuleFlyout.tsx | Grafana alert rules, not Kibana rules |
| Overview | OVR-01 | SLOs menu and No SLOs badge | MISSING | no code | D3 |
| Overview | OVR-02 | Tab bar Overview, Transactions, Dependencies, Errors, Metrics, Infrastructure, Logs, Alerts | DONE | pages/ServicePage.tsx:35-44 | Logs tab hidden when no logs view |
| Overview | OVR-02 | Dashboards tab | MISSING | none | could list Grafana dashboards tagged with the service |
| Overview | OVR-03 | Transaction type select with default and disabled state | PARTIAL | pages/ServicePage.tsx:55-81 | falls back to 'request' while types load, so panels query a wrong type for messaging services (bug B6) |
| Overview | OVR-03 | Comparison select Day before / Week before, option list depends on range | PARTIAL | pages/ServicePage.tsx:46-51,128-134 | No comparison / Day / Week always; default off over 24h (bug B1); no checkbox |
| Overview | OVR-04 | Latency chart with Average / p95 / p99 select, tables follow | DONE | pages/ServiceOverview.tsx:48-53,160-170 | none |
| Overview | OVR-04 | Brush on chart sets global range | DONE | pages/ServiceOverview.tsx:125-129 | none |
| Overview | OVR-04 | Synchronised crosshair and tooltip across the three charts | MISSING | components/ApmChart.tsx (no cursor sync) | Grafana shared crosshair via same panel group, S/M |
| Overview | OVR-04 | Tooltip warns the last bucket is partial | MISSING | not found in ApmChart.tsx | S |
| Overview | OVR-04 | Comparison drawn as lighter dashed series | PARTIAL | pages/ServiceOverview.tsx:140-143 (colour only) | dashed style not set; verify |
| Overview | OVR-04..06 | Open traces in Discover button on each chart | DONE | pages/ServiceOverview.tsx:204-212 (plus Edit in Visualize) | none |
| Overview | OVR-05/06 | Throughput chart (tpm) and Failed transaction rate chart (0-100%) with help text | DONE | pages/ServiceOverview.tsx:170-190 | none |
| Overview | OVR-07 | Service map card with contextual map | PARTIAL | components/overview/MapPanel.tsx (neighbour list, one hop) | no canvas on the card; link goes to map page focused on service |
| Overview | OVR-08 | Transactions table: columns, search, impact, page size 5, View transactions | DONE | pages/ServiceOverview.tsx:235-378 | no dashed comparison in sparklines |
| Overview | OVR-08 | Row actions menu with Discover, alerts and SLO entries | PARTIAL | pages/ServiceOverview.tsx:309-315 Discover and Visualize buttons only | no alert rule or SLO entries |
| Overview | OVR-08 | Header sort first click ascending | PARTIAL | pages/ServiceOverview.tsx:281-309 | sortDescFirst (bug B2) |
| Overview | OVR-09 | Errors table: type link, message, last seen sortable, occurrences with sparkline, search, pager | PARTIAL | components/overview/ErrorsPanel.tsx (neighbour-style list, spark + count) | no search, no sort, no pager, Type is not a link to filtered list |
| Overview | OVR-10 | Dependencies table with sparklines, impact, comparison | PARTIAL | components/overview/DependenciesPanel.tsx (values + impact bar) | no sparklines, no sort, no comparison |
| Overview | OVR-11 | Instances latency distribution bubble chart and Top N instances table with expand and actions | DONE | components/InstancesPanel.tsx, InstancesTable.tsx | bubble click to filter not possible (xychart has no click hook); k8s/cloud rows empty without k8sattributes |
| Overview | OVR-12 | Filter, environment, empty and error states | DONE | pages/ServiceOverview.tsx:131-134 | none |
| Overview | OVR-13 | Panels wait for transaction types, then load in parallel, keep old data on change | PARTIAL | pages/ServiceOverview.tsx:62-71 gates on source probe, not on types | see B6 |
| Overview | ANN-01 | Deployment markers on Latency chart only | PARTIAL | components/useDeployments.ts, contracts/deployments.ts:25-42; ServiceOverview.tsx:155 and TransactionCharts.tsx:96 pass annotations to all charts | spec says latency chart only; also spec files disagree (see bug B3) |
| Overview | ANN-02 / LIC-08 | Stored annotations (create, search, delete API and UI) | MISSING | no table | needs a ClickHouse table, decision D9 |
| Overview | OVR-LAYOUT | Responsive grid and stacking below 1200px | PARTIAL | components/overview/OverviewPanels.tsx:23 stacks; rest not audited | visual audit |
| Transactions | TXN-01 | Filters in URL: type, env, query, comparison, latency metric | DONE | constants.ts:58-70, pages/TransactionsTab.tsx | comparison default bug B1 |
| Transactions | TXN-02..04 | Latency, throughput, failed rate charts on tab and detail | DONE | components/TransactionCharts.tsx | no cursor sync (see overview) |
| Transactions | TXN-05 | Transactions table with sort, page, pageSize in URL, default size 10 | DONE | components/TransactionsTable.tsx:55-90, transactionsTable.ts:18-19 | none |
| Transactions | TXN-05 | Row Actions menu (Discover, alerts, SLOs) | PARTIAL | components/TransactionsTable.tsx (Discover buttons) | no rule/SLO entries |
| Transactions | TXN-05 | First header click sorts ascending | PARTIAL | components/TransactionsTable.tsx:124-152 | bug B2 |
| Transactions | TXN-06 | Detail header, scoped charts | DONE | pages/TransactionPage.tsx:95-112 | none |
| Transactions | TXN-06 / LIC-05 | Service map panel beside Failed rate chart on detail | MISSING | pages/TransactionPage.tsx | S once overview map card exists |
| Transactions | TXN-07 | Latency distribution: log axes, All/Failed series, 95p, Current sample, drag selection with microsecond URL keys, selection badge | DONE | components/LatencyDistribution.tsx:2-33,81-97 | none |
| Transactions | TXN-08 | Sample pager First/Prev/Next/Last, N of total capped 500 | DONE | components/TraceSamples.tsx:83-90, contracts/transaction.ts:70 | URL key is sample not sampleIndex (own naming) |
| Transactions | TXN-08 | Summary line: time, duration share, request, HTTP badge, user agent, error chip | PARTIAL | components/TraceSamples.tsx:149-170 | shows Success while trace has errors (bug B4) |
| Transactions | TXN-08 | View full trace opens Full trace flyout with Actions menu | PARTIAL | components/TraceSamples.tsx:100-114 opens trace page | no flyout; page is arguably better |
| Transactions | TXN-08 | Open full trace in Discover | DONE | components/TraceSamples.tsx:109 | none |
| Transactions | TXN-09 | Investigate menu: container, host, trace logs, show in service map | MISSING | no Investigate anywhere | M (pending APM-WATERFALL deferred); logs handoff data exists |
| Transactions | TXN-10 | Timeline / Metadata / Logs tabs, critical path switch | DONE | components/TraceSamples.tsx:27-31,135-136, TraceWaterfall.tsx:140 | none |
| Transactions | CORR-01 | Latency and failed transaction correlation tabs | DONE | components/correlations/*, correlations/stats.ts | Kibana gates behind Platinum; we run without licence |
| Transactions | TRACES-01 | Traces table: root groups, sort keys, impact min-max, 25 rows, empty state, invalid query = empty | DONE | contracts/traces.ts:50-95, pages/TracesPage.tsx:112 | 24h load is the slowest page (perf P1) |
| Transactions | TRACES-01 | Header kebab (Add data, Storage explorer, Settings) | MISSING | pending APM-TRACELIST | cosmetic |
| Waterfall-Errors | WATERFALL-01 | Trace sample panel, pager, tabs, no waterfall fetch before sample | DONE | components/TraceSamples.tsx, pages/TracePage.tsx | none |
| Waterfall-Errors | WATERFALL-02 | Rows: indent, fold toggle with count, service colour, duration, failure badge, fold-all, axis ticks | DONE | components/waterfall/WaterfallRowView.tsx, TraceWaterfall.tsx:93-171 | none |
| Waterfall-Errors | WATERFALL-02 | Row click opens flyout, state in URL, Esc closes | PARTIAL | components/waterfall/SpanFlyout.tsx:64 (span, ftab keys) | Esc ignored after deep-link or reload (probe S3) |
| Waterfall-Errors | WATERFALL-02 | Async circle markers on axis | MISSING | pending APM-WATERFALL | cosmetic |
| Waterfall-Errors | WATERFALL-03 | Critical path | DONE | components/waterfall/criticalPath.ts | children ending after root dropped (probe S13) |
| Waterfall-Errors | WATERFALL-04 | Span and transaction flyout: dependency, service, transaction links, DB statement, metadata, stack, links | DONE | components/waterfall/SpanFlyout.tsx, SpanOverview.tsx, SpanAttributes.tsx, SpanEvents.tsx, DbStatement.tsx | exceeds Kibana; Investigate menu in flyout missing |
| Waterfall-Errors | WATERFALL-05 | Error markers on rows and View error to errors list scoped to trace | PARTIAL | components/waterfall/WaterfallRowView.tsx:154, contracts/trace.ts:168 | only spans with exception events marked, StatusCode=Error spans not (bug B5) |
| Waterfall-Errors | WATERFALL-06 | Investigate menu | MISSING | none | same as TXN-09 |
| Waterfall-Errors | ERRORS-01 | Error groups table: Group ID, Type, message, last seen, occurrences with sparkline, search, sort, page size in URL | DONE | pages/ErrorsTab.tsx:230-390 | none |
| Waterfall-Errors | ERRORS-01 | Unhandled column | MISSING | pages/ErrorsTab.tsx:274-345 has no column though contracts/errors.ts:52 returns handled | S |
| Waterfall-Errors | ERRORS-01 | Culprit second line | N/A | OTel has no culprit | none |
| Waterfall-Errors | ERRORS-01 | Failed rate chart and Error occurrences chart with comparison series | PARTIAL | pages/ErrorsTab.tsx:150-180 | no comparison series (pending APM-ERRORS) |
| Waterfall-Errors | ERRORS-01 | Errors from logs table and Discover links | DONE | pages/ErrorsTab.tsx:440-500, contracts/errors.ts dedupe | log-only errors have no group page |
| Waterfall-Errors | ERRORS-02 | Group detail: pager, chart, message, stack tab, metadata tab, transaction link, Discover icons | DONE | pages/ErrorGroupPage.tsx | stable errorId URL key missing: uses sample index (:66), deep links drift as new errors arrive |
| Waterfall-Errors | ERRORS-02 | Unknown group id shows empty frame | DONE | pages/ErrorGroupPage.tsx | none |
| Deps-Map | DEPMAP-01 | Dependencies inventory table with impact, sparklines, help icons | DONE | pages/DependencyInventory.tsx, components/DependencyTable.tsx | 24h takes about 7 s (perf P1) |
| Deps-Map | DEPMAP-01 rule 3 | Sort, page, pageSize in URL | MISSING | pending APM-DEPS: client sort only | S |
| Deps-Map | DEPMAP-01 | Previous-period dashed series in sparklines | MISSING | pending APM-DEPS | charts have it, tables not |
| Deps-Map | DEPMAP-02 | Value suggestions for destination field, env filter | PARTIAL | shell QueryBar suggests columns, not destination values | S |
| Deps-Map | DEPMAP-03 | Dependency detail overview: 3 charts with comparison, upstream services table | DONE | pages/DependencyDetail.tsx:60-107, components/DependencyCharts.tsx | none |
| Deps-Map | DEPMAP-04 | Operations tab with sort, sparklines | DONE | pages/DependencyDetail.tsx:109+ | none |
| Deps-Map | DEPMAP-05 | Operation detail: charts, latency distribution brush, sample pager, waterfall, logs | DONE | pages/OperationDetail.tsx, components/OperationLatencyDistribution.tsx | Investigate menu missing |
| Deps-Map | DEPMAP-06 | Service Dependencies tab: Time spent by dependency stacked chart plus table | DONE | pages/ServiceDependenciesTab.tsx:95 | none |
| Deps-Map | DEPMAP-08 | Map from sampled traces, dependency nodes with type/subtype, messaging link-through, grouping 4+ resources | DONE | contracts/serviceMap.ts, serviceMap/group.ts:54-115, graph.ts | HyperDX-style sampling (msample); 24h at 10% takes 14-19 s (perf P1) |
| Deps-Map | DEPMAP-09 / LIC-01 | Canvas with service circles, dependency diamonds, edges, drag, select highlights edges | DONE | components/ServiceMapGraph.tsx, serviceMap/flow/* | none |
| Deps-Map | LIC-03 | Zoom, fit, fullscreen, minimap, legend, find box, layout toggle | DONE | components/ServiceMapGraph.tsx:360-390, flow/controls/* | wheel zoom unverified |
| Deps-Map | LIC-03 | Hide controls, Copy to dashboard | MISSING | none | copy to dashboard could be Grafana add-to-dashboard |
| Deps-Map | DEPMAP-09 | Missing connections diagnostic flyout | MISSING | none | low value for OTel (links via span links) |
| Deps-Map | LIC-02 | Service click opens flyout with mini overview and Actions menu | PARTIAL | flow/popover/NodePopover.tsx (stats + Details/Focus/Discover) | no embedded charts or alerts/SLO actions |
| Deps-Map | LIC-02 / DEPMAP-09 | Edge popover with stats and Explore traces | PARTIAL | flow/popover/EdgePopover.tsx, serviceMap/urls.ts | Discover link ignores target (probe M6) |
| Deps-Map | DEPMAP-09 | Node stats CPU and memory | MISSING | flow/popover/stats.ts has calls, failed, latency, p50/95/99 | M |
| Deps-Map | LIC-04 | Map filter panel: Dependencies, Alert status, SLO status, Anomaly severity; Service name and Cloud region selects | MISSING | pages/ServiceMapPage.tsx has focus, hops, sample only | Kibana ahead (workflow comparison); alert status feasible, SLO/anomaly follow D1/D3 |
| Deps-Map | LIC-04 | Empty and error states | DONE | components/ServiceMapGraph.tsx, ServiceMapPage.tsx (probe r5) | none |
| Deps-Map | LIC-05 | Contextual map: Max visible, Hops, hidden dependency badges, Collapse all | PARTIAL | hops via pages/ServiceMapPage.tsx:24-74 | no Max visible, no per-node expand |
| Deps-Map | LIC-05 | Show in service map from trace (Investigate) | MISSING | none | S once Investigate exists |
| Deps-Map | DEPMAP-09 | Alert and SLO badges on nodes | MISSING | none | M for alerts, SLO per D3 |
| Deps-Map | DEPMAP-09 / LIC-01 | Anomaly ring on nodes | N/A | needs ML | D1 |
| Deps-Map | LIC-05 | Service group map | MISSING | needs service groups | D4 |
| Signals-Alerts | SIG-09 | Create latency, failed rate, error count rules with Kibana defaults | DONE | alerts/constants.ts:55-65, alerts/RuleFlyout.tsx | Grafana Alerting underneath |
| Signals-Alerts | SIG-09 | Rule form: KQL filter, group-by, preview chart, tags, investigation guide, related dashboards, show request | PARTIAL | alerts/RuleFlyout.tsx (list of current values only) | pending APM-ALERTS: no chart preview, no group-by or KQL filter |
| Signals-Alerts | SIG-09 | Notification connectors | PARTIAL | alerts/constants.ts email and webhook only | air-gapped by design; delivery untested |
| Signals-Alerts | SIG-09 | APM Anomaly rule | N/A | needs ML | D1 |
| Signals-Alerts | SIG-09 | Rules created from transaction rows and inventory rows | MISSING | no row actions | pairs with row Actions menu |
| Signals-Alerts | SIG-10 | Alerts tab: status filter default active, table with Status, Last update, Rule, Group, Reason | PARTIAL | alerts/ServiceAlertsTab.tsx:25-110 | no Duration, Rule/Group/Tags filters, search, alert flyout |
| Signals-Alerts | SIG-10 | Recovered status | PARTIAL | alerts/ServiceAlertsTab.tsx (filter exists, empty) | Grafana rules API lists active only; use state history |
| Signals-Alerts | SIG-08 / MET-19 | Infrastructure tab Containers, Hosts (and Pods) | DONE | pages/InfrastructureTab.tsx:30-32 | none |
| Signals-Alerts | Alerts across product | Active alert count on service page header, inventory, map | MISSING | none | M |
| Logs | SIG-01 / LOGS-02 | Service Logs tab with count, newest first, level, trace link | PARTIAL | pages/ServiceLogsTab.tsx:37-45 (Grafana Logs panel via components/LogsPanel.tsx) | spec says embedded Discover; panel has no column picker or histogram parity (decision D10) |
| Logs | LOGS-01 | Logs data source: data view with column roles | DONE | settings.ts:17, contracts/logs.ts DEFAULT_LOG_ROLES | save-time validation and severity threshold setting deferred |
| Logs | LOGS-03 | Scope by ServiceName and environment | DONE | contracts/logs.ts scope | none |
| Logs | LOGS-04 / LIC-11 | Log patterns with Events, Change type (Spike/Step/No change), Change at, details | DONE | components/LogPatterns.tsx, contracts/logs.ts:270 | pattern filter not in URL |
| Logs | LOGS-05 | Trace logs tab on trace sample, oldest first | DONE | components/TraceLogs.tsx:2,69 | none |
| Logs | LOGS-06 | Trace logs action to Discover | PARTIAL | components/TraceLogs.tsx:62 (Trace logs in Discover) | inbound spanId key skipped (needs data view role change) |
| Logs | LOGS-07 | Log counts on trace sample card | DONE | state/useTraceLogCounts.ts, components/TraceSamples.tsx | none |
| Logs | LOGS-08 | Severity normalisation from SeverityNumber with text fallback | DONE | contracts/logs.ts:221 levelSql | Discover bd=severity still raw text |
| Logs | LOGS-09 | Logs for this span and span log glyph | DONE | components/waterfall/SpanFlyout.tsx (Logs tab), TraceLogs spanId prop | Discover log row to trace/span (Open in APM) not built |
| Logs | LOGS-10 | Correlation health admin panel | DONE | components/LogCorrelationHealth.tsx | no 5-minute cache |
| Logs | LOGS-11 | Log-derived errors merged with span exceptions, deduped | DONE | contracts/errors.ts, pages/ErrorsTab.tsx:440+ | log-only errors have no group page |
| Logs | LOGS-12 | Overview log rate and error log charts (toggle) | DONE | components/OverviewLogCharts.tsx, settings.logsOverviewCharts | none |
| Logs | LOGS-14 | EventName chip, empty body fallback | PARTIAL | components/LogsPanel.tsx | label not chip |
| Logs | SIG-03 | Log document flyout with Trace summary mini waterfall | MISSING | none | lives in Discover; M |
| Logs | LOGS-13 | Alerts on logs | N/A | out of Kibana APM scope too | alternative: Grafana alert on error-log count |
| Metrics | MET-01 | Tab visible only when non-derived metrics exist | PARTIAL | pages/MetricsTab.tsx:34-40 shows empty state instead | pending APM-METRICS |
| Metrics | MET-02 | Instance multi-select, split, dashboard override, search, URL keys | DONE | pages/MetricsTab.tsx:67-100, metrics/useMetricsScope.ts | none |
| Metrics | MET-03/04 | Data contract and runtime dispatch from metric names | DONE | metrics/dispatch.ts, sql/metrics.ts | none |
| Metrics | MET-05 | Instance selector and Split by instance with per-instance table | DONE | pages/MetricsTab.tsx:100-153 | none |
| Metrics | MET-06 | Panel anatomy: empty states, estimated marker, full-height view, footer notes | PARTIAL | components/MetricPanel.tsx | estimated marker, view mode, footer notes deferred |
| Metrics | MET-07 | JVM dashboard | PARTIAL | metrics/panels.ts:63-114 | J01 heap percent, J05/J06 heap by pool and pool table missing |
| Metrics | MET-08 | .NET dashboard | DONE | metrics/panels.ts:133-215 | none |
| Metrics | MET-09 | Go dashboard | PARTIAL | metrics/panels.ts:226-260 | G07 stat tiles missing |
| Metrics | MET-10/11/12 | Node.js, Python, generic dashboards | DONE | metrics/panels.ts:267-360 | none |
| Metrics | MET-13 | Requests section (HTTP and RPC semconv) | DONE | components/RequestsSection.tsx, metrics/dispatch.ts:48-120 | none |
| Metrics | MET-14 | Database client and connection pool section | MISSING | dispatch computes hasDatabase, not rendered | span side covered by Databases page |
| Metrics | MET-15 | Messaging section (Kafka broker and consumer) | MISSING | dispatch hasMessaging not rendered | reachable via catalog |
| Metrics | MET-16 | SDK health section | MISSING | dispatch hasSdkHealth not rendered | S |
| Metrics | MET-17 | Metric catalog and Other metrics | DONE | components/MetricCatalog.tsx, pages/MetricsTab.tsx:155-171 | custom panel persistence (Add as panel) missing |
| Metrics | MET-18 | Edit in Visualize per panel with fidelity tiers | DONE | metrics/handoff.ts | none |
| Metrics | SIG-04..07 | Kibana Metrics tab behaviours (node filter, runtime dashboards, empty states) | DONE | pages/MetricsTab.tsx | superset |
| Licensed | LIC-06/07 | Latency and failed transaction correlations | DONE | components/correlations/CorrelationsView.tsx | Kibana needs Platinum; no Cancel link, no ECS display names |
| Licensed | LIC-08 | Stored annotations (POST/DELETE) | MISSING | no store | D9 |
| Licensed | LIC-08 | Derived version annotations | PARTIAL | contracts/deployments.ts | Kibana 9.6 does not derive them (LIC-08 rule 3) while ANN-01 says it does; we derive (useful), keep |
| Licensed | LIC-09/10 | Custom links (settings CRUD, Investigate menu section) | MISSING | none | D6 |
| Licensed | LIC-11 | Log Patterns | DONE | components/LogPatterns.tsx | no licence or ML needed |
| Licensed | LIC-12 | ML Health column, anomaly badges, anomaly rule, Anomaly detection settings | N/A | needs Elastic ML | D1 |
| Licensed | LIC-01..05 | Service map (Platinum in Kibana) | DONE | see Deps-Map | counted there |
| Licensed | Kibana SLOs | SLO create/list/badges | MISSING | none | D3 |
| Licensed | LIC-12 | Profiling, Testing tabs | N/A | not present in Kibana 9.6 here either | none |


## 3. Likely bugs (code contradicts the spec)

| # | Sev | Where | Contradiction | Fix |
| --- | --- | --- | --- | --- |
| B1 | high | `pages/ServicePage.tsx:128-134` (`comparisonOf`) | APM-GLOBAL-06 and OVR-03 rule 2: comparison on by default, offset 1d up to 24 h and 1w beyond. Code returns "No comparison" for any range over 24 h, so a 7 d view has no comparison and the default never becomes Week before. Also the "Week before" series needs data older than the exporter TTL (72 h), so for ranges over 72 h the comparison is empty anyway; show a note instead of an empty series. | Default to 1w when range over 24 h and TTL allows, else hide the option; S |
| B2 | low | `pages/ServicesPage.tsx:192,204,216`; `pages/ServiceOverview.tsx:281-309`; `components/TransactionsTable.tsx:124-152`; `pages/TracesPage.tsx:189-207`; `components/DependencyTable.tsx:59-95`; `components/InstancesPanel.tsx:143-183`; `pages/ErrorsTab.tsx:325,335` | GLOBAL-08, TXN-05, ERRORS-01: first header click sorts ascending, second descending, for every column. All these columns use `sortDescFirst: true`, so the first click goes descending. (Kibana behaviour is odd, but the spec lists it as a requirement; the product owner may prefer desc-first.) | Either drop `sortDescFirst` or record it as a deliberate deviation; S |
| B3 | low | `pages/ServiceOverview.tsx:155`, `components/TransactionCharts.tsx:96` | APM-ANN-01: markers only on the Latency chart. Code passes `annotations` to all three charts. | Pass only for kind latency; S |
| B4 | high | `components/TraceSamples.tsx:167-170` | WATERFALL-01 / TXN-08: header shows `N Errors` badge when the trace has errors. Probe r5 S1/S2: sample header shows "Success" (or a plain 422 badge) while the trace has errors because only the sample span's own status is used. The `contracts/trace.ts` error count exists. Re-verify: span-fix branch merged after the probe. | Show error chip from trace error count; S |
| B5 | med | `contracts/trace.ts:168` (`traceErrorsQuery`), `components/TraceWaterfall.tsx:74` | WATERFALL-05: rows with failures carry View error and a red marker. Only spans with an `exception` event get markers; spans with `StatusCode = Error` and no exception (gateway 504s) show Failure in the flyout but no marker or View error (probe S4). | Mark StatusCode errors; View error then links to a trace-scoped errors list; M |
| B6 | med | `pages/ServicePage.tsx:61` | OVR-03 rule 3, OVR-13: panels are not rendered until `transaction_types` returns. Code falls back to `'request'` while types load, so a messaging service (email-worker style) first queries type `request`, renders empty or wrong data, then re-queries. Wasted queries and a flicker. | Gate children on `types.data` (or disabled select text "No transaction type available"); S |
| B7 | med | `pages/DatabasesList.tsx:77` | Probe D-1/D-11: list shows "0 queries" and an empty table while loading (24 h about 12 s) and when filters match nothing. Not a Kibana spec item but breaks the product's own loading contract (`APM-OVR-13` style). | Loading and empty states; S |
| B8 | med | `serviceMap/urls.ts:33` (`edgeDiscoverUrl`); probe r5 map M6 | LIC-02: edge popover Explore traces should be scoped to that connection. Link filters on the source service and Client kind only. | Add target filter; S |
| B9 | med | `components/ServiceMapGraph.tsx:311-340` (`openAt` clamp), `pages/ServiceMapPage.tsx:122` (`hopsOf`) | Probe r5 M1 popover clipped at canvas bottom; M7 clearing Hops snaps to 1 so the field cannot be edited. FIT_MIN_ZOOM changed to 0.4 since the probe (M2 likely fixed). | Re-probe, then fix clamp from measured popover height; S |
| B10 | low | `pages/ErrorGroupPage.tsx:66` | ERRORS-02: sample selected by `errorId` (stable). Code uses `sample` index into a newest-first list, so a shared link shows a different error after new errors arrive. | Add `errorId` key (SpanId/TraceId), keep index as fallback; S |
| B11 | low | `components/waterfall/SpanFlyout.tsx:64`; probe S3 | WATERFALL-02: Esc closes the flyout; after deep link or reload Esc is ignored until something inside is clicked. | Focus the drawer on mount; S |
| B12 | low | `components/waterfall/criticalPath.ts`; probe S13 | WATERFALL-03: children that end after the root are dropped from the critical path (root 18.7 s, children to 25.2 s: 45 of 203 rows highlighted). Kibana has the same clamp for sync children but async children (Kafka) extend past root. | Decide, document; S |
| B13 | low | `pages/ErrorsTab.tsx:274-345` | ERRORS-01: `Unhandled` column absent although `contracts/errors.ts:52` returns `handled`. | Add badge column; S |
| B14 | low | `components/overview/ErrorsPanel.tsx` | OVR-09 requires table with sortable Last seen / Occurrences, search and pager; the new panel is a fixed top-N list. Same for `DependenciesPanel.tsx` (OVR-10, no sparkline or sort). Known (decision: neighbour lists), listed for completeness. | Optional; M |
| B15 | low | `components/ApmChart.tsx` | OVR-04: crosshair and tooltip synchronised across the three charts; partial last bucket warning; dashed comparison. Not implemented. | Use shared Grafana cursor sync; S/M |
| B16 | info | `docs/spec/apm/behaviour-service-overview.md` vs `behaviour-licensed.md` | The two spec conflicts listed at the top. | Reconcile spec |

Probe round 5 items still to re-verify against the current head (fixes were merged after the reports): span S5 `@p0` rendering in SQL formatter (`dbStatement/format.ts`), D-3 databases "Open in Discover" returning zero rows (`databasesLinks.ts`), D-5/D-6 duration formats (`format.ts`: 99.9% shows 100%, no hour unit), map M4 intermittent 500 from the 2 GB join, "Loading APM..." stuck 2 in 30 loads (`components/ApmShell.tsx:55-57`, 127-131 s) and Grafana exact-30 s stalls (STATE 16:29).

## 4. Prioritised backlog

Effort: S under 1 day, M 1-3 days, L over 3 days. Files are under `src/apm/` unless stated.

### P0 bugs (correctness, wrong data, spec contradiction users will hit)
| # | Item | Effort | Files |
| --- | --- | --- | --- |
| 1 | B6 gate service tabs on transaction types, no wrong-type first query | S | pages/ServicePage.tsx |
| 2 | B1 comparison default and range-dependent options, hide when beyond TTL | S | pages/ServicePage.tsx, components/ComparisonSelect.tsx |
| 3 | B4 error chip and failure cue on sample header | S | components/TraceSamples.tsx |
| 4 | B5 mark StatusCode errors in waterfall and View error | M | contracts/trace.ts, components/TraceWaterfall.tsx, components/waterfall/WaterfallRowView.tsx |
| 5 | B7 Databases list loading/empty states, B8 edge Discover link, B9 popover clamp and hops input | S | pages/DatabasesList.tsx, serviceMap/urls.ts, components/ServiceMapGraph.tsx, pages/ServiceMapPage.tsx |
| 6 | Re-verify round 5 items (S5, D-3, D-5, D-6) and the intermittent stuck Loading and 30 s stalls | M | dbStatement/format.ts, databasesLinks.ts, format.ts, components/ApmShell.tsx |

### P1 performance
| # | Item | Effort | Files |
| --- | --- | --- | --- |
| 7 | Service map 24 h: edges query 14-19 s (self join over raw spans). Options: pre-aggregate edges per hour in an MV/rollup, read service_graph connector metrics when no filter, cap sample at 24 h to 1% by default, show progress. Add loading state beyond 0.6 opacity | L | contracts/serviceMap.ts, sql/spanmetrics.ts, components/ServiceMapGraph.tsx, collector MV (docs) |
| 8 | Dependencies inventory (7 s at 24 h, 17 s earlier), operations 5.8 s, upstream table: rollup table or MV for exit spans, or service-graph connector metrics for the unfiltered case | L | contracts/dependencies.ts, contracts/dependencyDetail.ts, sql/dependency.ts |
| 9 | Traces list 24 h (4.9 s then 1.4 s after two-phase query): finish the aggregate-first path, consider root-span MV `(ServiceName, SpanName)` with sum/count | M | contracts/traces.ts |
| 10 | Databases 24 h (12 s list, 17.6 s detail): per-hash hourly rollup MV | L | contracts/databases.ts, sql/dbStatement.ts |
| 11 | Duplicate requests: databases sort re-runs queries (D-2), map re-runs languages/consumers queries on sampling change (M8), critical-path toggle refetches (S10) | S | pages/DatabasesList.tsx, components/ServiceMapGraph.tsx, components/TraceWaterfall.tsx |
| 12 | Inventory sparklines for up to 100 services in one query; fine today, re-measure at 500 services | S | contracts/inventory.ts |

### P2 high-value missing features (what an on-call engineer from Kibana misses first)
| # | Item | Effort | Files |
| --- | --- | --- | --- |
| 13 | Row Actions menu on inventory, transactions, traces, dependencies (Discover traces/logs, create latency/failed/error rule prefilled) | M | pages/ServicesPage.tsx, pages/ServiceOverview.tsx, components/TransactionsTable.tsx, alerts/AlertsMenu.tsx, handoff.ts |
| 14 | Investigate menu on trace sample, flyouts and operation sample: trace logs, container and host logs/metrics, show in service map (focus by trace) | M | components/TraceSamples.tsx, components/waterfall/SpanFlyout.tsx, handoff.ts, pages/ServiceMapPage.tsx |
| 15 | Alerts everywhere: active-alert badge on inventory rows, service header and map nodes; map filter by alert status; header Alerts menu on global pages | M | alerts/useApmAlerts.ts, pages/ServicesPage.tsx, serviceMap/flow/nodes/ServiceNode.tsx, pages/ServiceMapPage.tsx |
| 16 | Comparison on inventory, dependencies and tables (dashed previous series in sparklines, global checkbox) | M | contracts/inventory.ts, components/Spark.tsx, components/DependencyTable.tsx, components/ApmShell.tsx |
| 17 | Service header badges and metadata popovers (language, SDK, runtime, version, container, cloud, instance count) | S/M | pages/ServicePage.tsx, new components, contracts/serviceOverview.ts |
| 18 | Map filter panel (dependencies, alert status, service, region) and contextual controls (Max visible, expand hidden dependencies) | M | pages/ServiceMapPage.tsx, serviceMap/graph.ts, components/ServiceMapGraph.tsx |
| 19 | Service groups (saved filter scopes, group inventory and map) | L | new contracts + storage, pages/ServicesPage.tsx, ApmShell.tsx, see D4 |
| 20 | Alert rule form parity: preview chart, KQL filter, group-by, tags, Recovered state from history, Alerts tab filters and flyout | M | alerts/RuleFlyout.tsx, alerts/ServiceAlertsTab.tsx, alerts/api.ts |
| 21 | Replace ML anomaly detection with ClickHouse-native baseline (see D1): inventory Health column, map ring, rule type | L | new contracts/anomaly.ts, alerts/executors.ts, ServicesPage.tsx |
| 22 | Overview Errors and Dependencies panels as full tables (sort, search, pager, sparklines) | M | components/overview/*.tsx |

### P3 the rest
| # | Item | Effort | Files |
| --- | --- | --- | --- |
| 23 | Metrics: Database (MET-14), Messaging (MET-15), SDK health (MET-16) sections, JVM heap pools, Go tiles, custom panel persistence, estimated marker | M each | metrics/panels.ts, pages/MetricsTab.tsx, metrics/dispatch.ts |
| 24 | Tab visibility rules for Metrics and Infrastructure; Dashboards tab | S | pages/ServicePage.tsx |
| 25 | Inventory name search, Environment badge with tooltip, RuntimeIcon, help popover, 1w comparison note | S | pages/ServicesPage.tsx |
| 26 | Chart polish: cursor sync, partial bucket tooltip, dashed comparison | S/M | components/ApmChart.tsx |
| 27 | Unhandled column, errors chart comparison series, stable errorId | S | pages/ErrorsTab.tsx, pages/ErrorGroupPage.tsx |
| 28 | Dependencies: sort/page in URL, comparison sparklines, destination value suggestions, Kafka consumer edges via links | S/M | pages/DependencyInventory.tsx, components/DependencyTable.tsx |
| 29 | Logs: inbound `spanId` to Discover (needs core data view role), Open in APM from Discover rows, log flyout trace summary, EventName chip, pattern filter in URL | M | src/data/urlState.ts, components/LogsExplorer (core) |
| 30 | Full trace flyout on sample card, Investigate in flyouts, async markers | S/M | components/TraceSamples.tsx |
| 31 | Custom links (D6), stored annotations (D9), Storage explorer (D8), SLOs (D3), settings parity (default env, max services) | L each | see decisions |
| 32 | Responsive audit at 1920/1440/1280/1024/390 against the LAYOUT tables | M | all pages |

## 5. HyperDX / ClickStack capabilities relevant to APM that Observe lacks

Marked HyperDX-only. Source: knowledge of HyperDX v2 (ClickStack), not re-probed; a `co-wt/hyperdx-compare` run exists but produced no report file.

| Capability | HyperDX | Observe today | Value for an APM replacing Kibana |
| --- | --- | --- | --- |
| Event patterns (Drain-style clustering on any search, with count trend and sample) | Search page "Event Patterns" tab on logs and traces | Log patterns only on the service Logs tab (regex normalisation, Spike/Step) | High: reuse for span names and error messages |
| Search-to-chart (turn the current search into a chart, group by, aggregate) | Chart Explorer and "Add to dashboard" from a search | Visualize hand-off exists on charts (`handoff.ts`), no search-to-chart on Traces | Medium |
| Chart explorer with SQL and builder modes | Yes | Visualize (separate builder) | Covered |
| Trace and log side panel with correlated logs, metrics, infrastructure for the selected span | Row side panel with tabs Overview, Column Values, Trace, Surrounding Context, Infrastructure | Flyout with Logs tab and attributes; no surrounding-context view, no infrastructure tab per span | Medium: surrounding context of a log line is a common ask |
| Session replay (browser RUM) linked to traces | Yes | None | Low unless browser services matter (`frontend-web` exists in lab) |
| Alerts on saved searches and dashboard tiles with webhook/Slack | Yes | Three Grafana rules per service; no alert on an arbitrary search | High: alert on a log or trace search |
| Dashboards from saved tiles with filters and variables | Yes | Grafana dashboards via hand-off | Covered |
| Service health / "Services" dashboard with Apdex-like views | Basic | Inventory + overview | Parity |
| Service map from sampled traces | Yes (same model) | Yes, richer | Parity |
| Live tail | Yes | Discover has no live tail in APM | Medium: during incidents |
| Saved searches and shared views | Yes | Query menu has saved queries | Parity |
| Trace "waterfall with logs inline" (log lines shown as events on the span timeline) | Yes | Log glyph counts per span, no inline events | Low/Medium |
| Anomaly: none | None | None | n/a |

## 6. Design decisions for the product owner

D1. Replace ML anomaly detection (Health column, map anomaly ring, anomaly rule).
Options: (a) not applicable, skip (Kibana basic in this fixture also has none because ML is disabled); (b) ClickHouse-native baseline: per service and transaction type compare the current window with the same hour of the last 1-3 days (median and MAD, or `quantilesTDigest` bands over 5-minute buckets), score = robust z-score, bands Low..Critical mapped to Kibana colours; implement as a SQL contract, surface on inventory, map nodes, and a Grafana alert rule type; (c) Grafana's built-in ML (Cloud only, not air-gapped). Recommendation: (b) as a later P2 item, shipped as "Baseline deviation" (not ML) with an explicit seasonality window; 72 h TTL limits you to 1-2 day baselines, so state that.

D2. Inventory type rows. Decided: one row per service, type by volume. No action.

D3. SLOs. Options: (a) skip; (b) SLO as Grafana alert rules with burn-rate on spanmetrics (availability and latency SLI), a tiny SLO list page and the "No SLOs" badge; (c) integrate Grafana SLO plugin (needs plugin install, Cloud-first). Recommendation: (a) now, (b) later only if the operations team uses SLOs; build on the same rule engine as alerts.

D4. Service groups. Options: (a) skip, use the query bar and pills with saved queries (already in Observe); (b) groups as saved queries stored in a ClickHouse table or Grafana user storage, scoping inventory and map via a `group` URL key. Recommendation: (b) minimal, M effort if stored as "saved query scoped to ServiceName", because teams-by-namespace grouping is the common on-call need. Needs a storage decision (see D9).

D5. Row action menus and Investigate menu. Recommendation: do both (P2 13/14). They are the most visible Kibana muscle memory.

D6. Custom links. Options: (a) skip; (b) a settings list of `{label, url template, filters}` in plugin settings JSON, resolved against the open span. Recommendation: (b) low cost if settings JSON already holds APM settings; useful for runbooks and internal tools in an air-gapped site.

D7. Agent configuration, Agent explorer, Agent keys, Schema. N/A for OTel: configuration is SDK env vars or OpAMP at the collector. Recommendation: do not build. Optionally show "SDK language and version" on the service header badges (item 17), which covers the useful part of Agent explorer.

D8. Storage explorer. Option: a small page from `system.parts` (bytes per table and per service via sampling), TTL status, ingestion rate per service. Recommendation: build as an admin tab only if the operator asks; cheaper than Kibana's version and highly useful for the 72 h TTL planning.

D9. Where to store things Observe creates (stored annotations, service groups, custom links, SLOs). Options: (a) Grafana plugin settings JSON (small, per instance, no ClickHouse DDL), (b) a ClickHouse `otel.apm_*` table (shared across Grafana instances, needs DDL rights), (c) Grafana user storage / dashboards. Recommendation: (a) for groups and custom links, (b) for annotations because they need time-range queries.

D10. Logs tab implementation. Spec says embedded Discover; code uses Grafana's Logs panel (vanilla first). Options: keep the panel and add what is missing (column selector, histogram already in `LogVolumeChart`), or embed Discover. Recommendation: keep the panel, update the spec.

D11. Map performance versus accuracy. Options: lower default sample at long ranges, pre-aggregated edges MV, read connector metrics for the unfiltered map. Recommendation: connector metrics for unfiltered long ranges (cheap, exact counts), raw sampled trace graph when filters exist.

D12. Comparison with a 72 h TTL. Week before is impossible beyond 3 days of retention. Options: hide, or ask the collector team to keep spanmetrics longer than raw spans (cheap: metric rows are small). Recommendation: keep spanmetrics 14-30 days, raw spans 72 h; this also fixes inventory at 7 d and comparison.
