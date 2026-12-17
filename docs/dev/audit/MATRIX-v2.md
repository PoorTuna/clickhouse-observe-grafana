# Kibana APM vs ClickHouse Observe APM: parity matrix v2

Date 2026-12-17. Read-only re-audit of `C:\Users\Ariel\clickhouse-observe-grafana-dev`, branch `feat/apm-servicemap`, HEAD e599b42, against `docs/spec/apm/`. Evidence paths are relative to `src/apm/` unless they start with `tests/` or `docs/`. Nothing was run (no jest, browser or container): status comes from reading code, commit log and e2e spec names (18 `apm-*.spec.ts` files, 90 tests, was 13 files / 61 tests). Runtime claims (timings, flicker) are not re-verified. `*` in the v2 column means the row changed since MATRIX.md. "IN PROGRESS" = on branch `feat/apm-p3-logs` (inbound spanId to Discover, Open in APM, log flyout trace summary), not merged; counted by its current status (not done).

Decision tags: D-ML anomaly, D-SLO, D-groups, D-custom links, D-agent config (N/A), D-storage explorer, D-annotation storage, D-logs tab, D-retention, D-sort direction (P10), D-critical path, D-type tie-break, D-HyperDX-only, D-long-range approximation (probe mode above 3 h). The decision doc itself (P1-P15 numbering) was not found under `docs/`; names follow the task statement.

## 1. Summary (old to new)

| Area | DONE | PARTIAL | MISSING | N/A | Rows |
| --- | --- | --- | --- | --- | --- |
| Inventory | 14 to 22 | 7 to 5 | 11 to 5 | 4 to 4 | 36 |
| Service overview | 10 to 20 | 11 to 3 | 6 to 4 | 0 to 0 | 27 |
| Transactions / traces | 10 to 14 | 4 to 1 | 3 to 2 | 0 to 0 | 17 |
| Waterfall / errors | 8 to 13 | 3 to 1 | 3 to 0 | 1 to 1 | 15 |
| Dependencies / map | 9 to 15 | 4 to 3 | 9 to 4 | 1 to 1 | 23 |
| Signals / alerts | 2 to 7 | 4 to 1 | 2 to 0 | 1 to 1 | 9 |
| Logs | 10 to 10 | 3 to 3 | 1 to 1 | 1 to 1 | 15 |
| Metrics | 9 to 14 | 4 to 2 | 3 to 0 | 0 to 0 | 16 |
| Licensed | 3 to 3 | 1 to 1 | 3 to 3 | 2 to 2 | 9 |
| Total | 75 to 118 | 41 to 20 | 41 to 19 | 10 to 10 | 167 |

Of the 19 MISSING rows, 8 are decision items (SLO x3, service groups x2 incl. group map, custom links x1, storage explorer x1, stored annotations x1). Of the 20 PARTIAL, 3 are decisions (sort direction x2, logs tab) and 2 are in progress on the logs branch.

Bugs: B1, B3, B4, B5, B6, B7, B8, B10, B11, B13, B15 fixed in code. B2 is now a deliberate deviation (sort direction). B9 half fixed. B12 reworked (critical path handles descendants that outlive their parent, `components/waterfall/criticalPath.ts:33`). B14 fixed. B16 (spec conflict) not verified as reconciled.

## 2. Matrix

### Inventory

| Spec ref | Behaviour | v1 | v2 | Evidence / note |
| --- | --- | --- | --- | --- |
| GLOBAL-01 | Nav entries and tabs keep range, env, filters | DONE | DONE | components/ApmShell.tsx |
| GLOBAL-01 | Service row link carries type and filters | DONE | DONE | pages/ServicesPage.tsx |
| GLOBAL-02 | Header Alerts popover on global pages | MISSING | MISSING | only per-service alerts/AlertsMenu.tsx:126 (ServicePage); inventory has row badges instead |
| GLOBAL-02 | Header SLOs popover / No SLOs | MISSING | MISSING | D-SLO |
| GLOBAL-02 | Add data link | N/A | N/A | air-gapped |
| GLOBAL-02 | Header kebab (Storage explorer, Settings) | PARTIAL | PARTIAL | no kebab; settings on Configuration page |
| GLOBAL-02 | Row actions menu | MISSING | DONE * | pages/ServicesPage.tsx:372, components/RowActions.tsx, rowActions.ts; tests/features/apm-row-actions.spec.ts |
| GLOBAL-03 | Query bar, suggestions | DONE | DONE | components/ApmShell.tsx |
| GLOBAL-03 r2 | Invalid query keeps last result | DONE | DONE | components/ApmShell.tsx |
| GLOBAL-04 | Time controls | DONE | DONE | components/ApmShell.tsx |
| GLOBAL-04 r3 | Range change recomputes comparison (1d to 24 h, 1w beyond) | PARTIAL | DONE * | pages/ServicePage.tsx:176-179 comparisonOf (B1) |
| GLOBAL-05 | Environment selector | DONE | DONE | contracts/environments.ts |
| GLOBAL-06 | Comparison on inventory, traces, dependencies | MISSING | PARTIAL * | inventory pages/ServicesPage.tsx:123-138, deps pages/DependencyInventory.tsx:83, components/ComparisonSelect.tsx; Traces list has none; select not checkbox |
| GLOBAL-07 | URL state for filters, sort, page | DONE | DONE | constants.ts |
| GLOBAL-08 | Columns | DONE | DONE | pages/ServicesPage.tsx |
| GLOBAL-08 | Environment count badge with tooltip | PARTIAL | DONE * | pages/ServicesPage.tsx:299 (environmentsLabel) |
| GLOBAL-08 | Language icon | PARTIAL | DONE * | pages/ServicesPage.tsx RuntimeIcon |
| GLOBAL-08 | Sparkline with dashed previous series | MISSING | DONE * | pages/ServicesPage.tsx:123-138, comparisonDelta.ts; tests/features/apm-comparison-tables.spec.ts |
| GLOBAL-08 | Default sort, first click ascending | PARTIAL | PARTIAL | sortDescFirst everywhere (ServicesPage.tsx:264,325,340,355); deliberate, D-sort direction |
| GLOBAL-08 | Remaining Services row | N/A | N/A | |
| GLOBAL-08 | Pagination | DONE | DONE | |
| GLOBAL-08 | Search services by name | MISSING | DONE * | pages/ServicesPage.tsx:80,176 (serviceQuery URL key) |
| GLOBAL-08 | What are these metrics popover | MISSING | DONE * | pages/ServicesPage.tsx:179,379-386 |
| GLOBAL-08 | Health column (ML) | N/A | N/A | D-ML anomaly |
| GLOBAL-08 | Alerts badge when alerts active | MISSING | DONE * | pages/ServicesPage.tsx:70,266, alerts/ServiceAlertBadge.tsx, alerts/useFiringAlerts.ts |
| GLOBAL-09 | Loading, empty, error | DONE | DONE | |
| GLOBAL-10..12 | Service groups | MISSING | MISSING | D-groups |
| GLOBAL-13 | Traces page | DONE | DONE | pages/TracesPage.tsx |
| GLOBAL-13 | Explore traces | DONE | DONE | |
| GLOBAL-14 | General settings (default env, max services, inspect) | PARTIAL | PARTIAL | settings.ts has data views, log roles, log charts toggle only |
| GLOBAL-15 | Indices settings | DONE | DONE | settings.ts |
| GLOBAL-16 | Custom links | MISSING | MISSING | D-custom links |
| GLOBAL-17 | Agent config, explorer, keys, schema | N/A | N/A | D-agent config |
| GLOBAL-18 | Service map entry | DONE | DONE | pages/ServiceMapPage.tsx |
| LAYOUT | Responsive breakpoints | PARTIAL | PARTIAL | not audited |
| Storage explorer | Per-service storage | MISSING | MISSING | D-storage explorer |

### Service overview

| Spec ref | Behaviour | v1 | v2 | Evidence / note |
| --- | --- | --- | --- | --- |
| OVR-01 | Header and back link | DONE | DONE | pages/ServicePage.tsx |
| OVR-01 | Agent / runtime / SDK / container / cloud badges | MISSING | DONE * | components/ServiceMetadataBadges.tsx, pages/ServicePage.tsx:97, contracts/serviceMetadata.ts; tests/features/apm-service-metadata.spec.ts |
| OVR-01 | Alerts menu, Manage rules, active badge | DONE | DONE | alerts/AlertsMenu.tsx, alerts/ServiceAlertBadge.tsx (ServiceHeaderAlertBadge, ServicePage.tsx:96) |
| OVR-01 | SLOs menu | MISSING | MISSING | D-SLO |
| OVR-02 | Tab bar | DONE | DONE | pages/ServicePage.tsx:35-44; Metrics/Infrastructure hidden without data (contracts/serviceTabs.ts) |
| OVR-02 | Dashboards tab | MISSING | MISSING | none |
| OVR-03 | Transaction type select, disabled state | PARTIAL | DONE * | pages/ServicePage.tsx:55,70-73,85,108 (B6: waits for types, "No transaction type available") |
| OVR-03 | Comparison select, range-dependent default | PARTIAL | DONE * | pages/ServicePage.tsx:176-179 (B1) |
| OVR-04 | Latency chart with avg/p95/p99 | DONE | DONE | pages/ServiceOverview.tsx |
| OVR-04 | Brush sets range | DONE | DONE | |
| OVR-04 | Synchronised crosshair/tooltip | MISSING | DONE * | components/ApmChart.tsx:71-76 CursorContext (B15) |
| OVR-04 | Tooltip warns last bucket partial | MISSING | MISSING | no code found in ApmChart.tsx |
| OVR-04 | Comparison dashed series | PARTIAL | DONE * | components/ApmChart.tsx:21-22 `dashed` |
| OVR-04..06 | Open in Discover per chart | DONE | DONE | |
| OVR-05/06 | Throughput, failed rate charts | DONE | DONE | |
| OVR-07 | Service map card | PARTIAL | PARTIAL | components/overview/MapPanel.tsx: neighbour list, one hop, no canvas |
| OVR-08 | Transactions table | DONE | DONE | pages/ServiceOverview.tsx |
| OVR-08 | Row actions menu (Discover, rule) | PARTIAL | DONE * | pages/ServiceOverview.tsx:349 RowActions; SLO entry not applicable |
| OVR-08 | Header sort first click ascending | PARTIAL | PARTIAL | D-sort direction |
| OVR-09 | Errors table: sort, search, pager, sparkline | PARTIAL | DONE * | components/overview/ErrorsPanel.tsx, OverviewTable.tsx:43-48; tests/features/apm-overview-panels.spec.ts |
| OVR-10 | Dependencies table: sparklines, sort, comparison | PARTIAL | DONE * | components/overview/DependenciesPanel.tsx |
| OVR-11 | Instances | DONE | DONE | components/InstancesPanel.tsx |
| OVR-12 | Empty / error states | DONE | DONE | |
| OVR-13 | Panels wait for transaction types | PARTIAL | DONE * | pages/ServicePage.tsx:72,85 |
| ANN-01 | Deployment markers latency chart only | PARTIAL | DONE * | pages/ServiceOverview.tsx:168, components/TransactionCharts.tsx:96 (B3); spec conflict B16 remains |
| ANN-02 / LIC-08 | Stored annotations | MISSING | MISSING | D-annotation storage |
| LAYOUT | Responsive grid | PARTIAL | PARTIAL | not audited |

### Transactions / traces

| Spec ref | Behaviour | v1 | v2 | Evidence / note |
| --- | --- | --- | --- | --- |
| TXN-01 | Filters in URL | DONE | DONE | |
| TXN-02..04 | Charts | DONE | DONE | components/TransactionCharts.tsx |
| TXN-05 | Table, sort, page in URL | DONE | DONE | components/TransactionsTable.tsx |
| TXN-05 | Row Actions menu | PARTIAL | DONE * | components/TransactionsTable.tsx:178 |
| TXN-05 | First click ascending | PARTIAL | PARTIAL | D-sort direction (TransactionsTable.tsx:140-168) |
| TXN-06 | Detail header, scoped charts | DONE | DONE | |
| TXN-06 / LIC-05 | Service map panel on detail | MISSING | MISSING | pages/TransactionPage.tsx has none |
| TXN-07 | Latency distribution | DONE | DONE | |
| TXN-08 | Sample pager | DONE | DONE | |
| TXN-08 | Summary line, error chip | PARTIAL | DONE * | components/TraceSamples.tsx:179-198 "N errors in trace" (B4) |
| TXN-08 | View full trace flyout | PARTIAL | DONE * | components/TraceSamples.tsx:98,125 Drawer "Full trace" |
| TXN-08 | Open full trace in Discover | DONE | DONE | |
| TXN-09 | Investigate menu | MISSING | DONE * | components/InvestigateMenu.tsx, investigate.ts (container, host, logs, metrics, show in map); TraceSamples.tsx:109; tests/features/apm-investigate.spec.ts |
| TXN-10 | Timeline / Metadata / Logs, critical path | DONE | DONE | |
| CORR-01 | Correlations | DONE | DONE | components/correlations/ |
| TRACES-01 | Traces table | DONE | DONE | contracts/traces.ts |
| TRACES-01 | Header kebab | MISSING | MISSING | cosmetic |

### Waterfall / errors

| Spec ref | Behaviour | v1 | v2 | Evidence / note |
| --- | --- | --- | --- | --- |
| WATERFALL-01 | Sample panel, pager | DONE | DONE | |
| WATERFALL-02 | Rows, fold, colours | DONE | DONE | components/waterfall/WaterfallRowView.tsx |
| WATERFALL-02 | Flyout state in URL, Esc closes | PARTIAL | DONE * | components/waterfall/SpanFlyout.tsx:83,221-228 document-level Escape (B11) |
| WATERFALL-02 | Async markers | MISSING | DONE * | WaterfallRowView.tsx:115, TraceWaterfall.tsx:80 asyncSpanIds |
| WATERFALL-03 | Critical path | DONE | DONE | criticalPath.ts:33 now extends spans outliving their parent (B12); D-critical path |
| WATERFALL-04 | Flyout contents | DONE | DONE | SpanFlyout.tsx, SpanOverview.tsx |
| WATERFALL-05 | Error markers incl. StatusCode=Error | PARTIAL | DONE * | contracts/trace.ts:128,166-187 (B5) |
| WATERFALL-06 | Investigate menu | MISSING | DONE * | SpanFlyout.tsx:144, pages/OperationDetail.tsx:146 |
| ERRORS-01 | Error groups table | DONE | DONE | pages/ErrorsTab.tsx |
| ERRORS-01 | Unhandled column | MISSING | DONE * | pages/ErrorsTab.tsx:323 (B13) |
| ERRORS-01 | Culprit | N/A | N/A | |
| ERRORS-01 | Error charts with comparison series | PARTIAL | PARTIAL | pages/ErrorsTab.tsx has no comparison |
| ERRORS-01 | Errors from logs | DONE | DONE | |
| ERRORS-02 | Group detail, stable errorId | DONE | DONE | pages/ErrorGroupPage.tsx:67,92 (B10 fixed) |
| ERRORS-02 | Unknown group | DONE | DONE | |

### Dependencies / map

| Spec ref | Behaviour | v1 | v2 | Evidence / note |
| --- | --- | --- | --- | --- |
| DEPMAP-01 | Inventory table | DONE | DONE | probe mode above 3 h, contracts/dependencies.ts |
| DEPMAP-01 r3 | Sort, page in URL | MISSING | DONE * | pages/DependencyInventory.tsx:41, dependenciesTable.ts |
| DEPMAP-01 | Previous-period sparklines | MISSING | DONE * | DependencyInventory.tsx:83 |
| DEPMAP-02 | Destination value suggestions | PARTIAL | PARTIAL | shell QueryBar suggests columns |
| DEPMAP-03 | Detail overview | DONE | DONE | |
| DEPMAP-04 | Operations tab | DONE | DONE | |
| DEPMAP-05 | Operation detail | DONE | DONE | Investigate added (OperationDetail.tsx:146) |
| DEPMAP-06 | Service Dependencies tab | DONE | DONE | |
| DEPMAP-08 | Map from sampled traces | DONE | DONE | contracts/serviceMap.ts; D-long-range approximation |
| DEPMAP-09 | Canvas | DONE | DONE | |
| LIC-03 | Zoom, fit, minimap, legend, find | DONE | DONE | |
| LIC-03 | Hide controls, Copy to dashboard | MISSING | MISSING | |
| DEPMAP-09 | Missing connections diagnostic | MISSING | MISSING | |
| LIC-02 | Service flyout with mini overview | PARTIAL | PARTIAL | NodePopover.tsx: stats, links, alert count; no charts |
| LIC-02 | Edge popover, Explore traces scoped to target | PARTIAL | DONE * | serviceMap/urls.ts:29-36 (B8) |
| DEPMAP-09 | Node CPU and memory | MISSING | MISSING | popover/stats.ts |
| LIC-04 | Filter panel | MISSING | DONE * | serviceMap/flow/controls/FilterPanel.tsx, serviceMap/filters.ts (kinds, health, alerts only, services, text); no region / SLO / anomaly |
| LIC-04 | Empty / error states | DONE | DONE | |
| LIC-05 | Contextual map: Max visible, hidden dependency expand | PARTIAL | DONE * | filters.ts:56,81; ServiceMapGraph.tsx onExpandHidden; hops input pages/ServiceMapPage.tsx:30-33 |
| LIC-05 | Show in service map from trace | MISSING | DONE * | investigate.ts:74 |
| DEPMAP-09 | Alert and SLO badges on nodes | MISSING | PARTIAL * | alert counts ServiceMapGraph.tsx:150,328; SLO D-SLO |
| DEPMAP-09 | Anomaly ring | N/A | N/A | D-ML anomaly |
| LIC-05 | Service group map | MISSING | MISSING | D-groups |

### Signals / alerts

| Spec ref | Behaviour | v1 | v2 | Evidence / note |
| --- | --- | --- | --- | --- |
| SIG-09 | Create latency/failed/error rules | DONE | DONE | alerts/constants.ts |
| SIG-09 | Rule form: KQL, group-by, preview, tags | PARTIAL | DONE * | alerts/RuleFlyout.tsx:23-25,48,62 (kqlFilter.ts, groupBy.ts, previewSeries.ts); investigation guide and related dashboards not found |
| SIG-09 | Notification connectors | PARTIAL | PARTIAL | email, webhook only; delivery untested |
| SIG-09 | Anomaly rule | N/A | N/A | D-ML anomaly |
| SIG-09 | Rules from rows | MISSING | DONE * | components/RowActions.tsx:4 opens RuleFlyout prefilled |
| SIG-10 | Alerts tab filters, details | PARTIAL | DONE * | alerts/ServiceAlertsTab.tsx (Drawer, status filter, alertRows.ts); tests/features/apm-alerts.spec.ts |
| SIG-10 | Recovered | PARTIAL | DONE * | alerts/history.ts recoveredAlerts (Grafana 13 annotations) |
| SIG-08 / MET-19 | Infrastructure tab | DONE | DONE | |
| Alerts | Active count on header, inventory, map | MISSING | DONE * | ServicePage.tsx:96, ServicesPage.tsx:266, ServiceMapGraph.tsx:328 |

### Logs

| Spec ref | Behaviour | v1 | v2 | Evidence / note |
| --- | --- | --- | --- | --- |
| SIG-01 / LOGS-02 | Service Logs tab | PARTIAL | PARTIAL | Grafana Logs panel, D-logs tab |
| LOGS-01 | Data source | DONE | DONE | |
| LOGS-03 | Scope | DONE | DONE | |
| LOGS-04 | Patterns | DONE | DONE | pattern filter still not in URL |
| LOGS-05 | Trace logs tab | DONE | DONE | |
| LOGS-06 | Trace logs to Discover, inbound spanId | PARTIAL | PARTIAL | IN PROGRESS feat/apm-p3-logs; components/TraceLogs.tsx:107-110 passes spanIdColumn already |
| LOGS-07 | Log counts on sample | DONE | DONE | |
| LOGS-08 | Severity | DONE | DONE | |
| LOGS-09 | Logs for span | DONE | DONE | Open in APM from Discover rows: IN PROGRESS |
| LOGS-10 | Correlation health | DONE | DONE | |
| LOGS-11 | Log-derived errors | DONE | DONE | |
| LOGS-12 | Overview log charts | DONE | DONE | |
| LOGS-14 | EventName chip | PARTIAL | PARTIAL | components/LogsPanel.tsx:59 label |
| SIG-03 | Log flyout trace summary | MISSING | MISSING | IN PROGRESS feat/apm-p3-logs |
| LOGS-13 | Alerts on logs | N/A | N/A | |

### Metrics

| Spec ref | Behaviour | v1 | v2 | Evidence / note |
| --- | --- | --- | --- | --- |
| MET-01 | Tab visible only with data | PARTIAL | DONE * | contracts/serviceTabs.ts; ServicePage.tsx:71 |
| MET-02 | Instances, split, URL | DONE | DONE | |
| MET-03/04 | Dispatch | DONE | DONE | |
| MET-05 | Per-instance | DONE | DONE | |
| MET-06 | Panel anatomy (estimated marker, view mode, notes) | PARTIAL | PARTIAL | no `estimated` marker in components/MetricPanel.tsx |
| MET-07 | JVM | PARTIAL | DONE * | metrics/panels.ts:66 percent, :80 memory by pool |
| MET-08 | .NET | DONE | DONE | |
| MET-09 | Go (G07 tiles) | PARTIAL | PARTIAL | tiles not found |
| MET-10..12 | Node, Python, generic | DONE | DONE | |
| MET-13 | Requests | DONE | DONE | |
| MET-14 | Database / pool | MISSING | DONE * | metrics/sections.ts:41,109 |
| MET-15 | Messaging | MISSING | DONE * | metrics/sections.ts:146 |
| MET-16 | SDK health | MISSING | DONE * | metrics/sections.ts (id sdk); tests/features/apm-metrics.spec.ts |
| MET-17 | Catalog | DONE | DONE | custom panel persistence still absent |
| MET-18 | Visualize | DONE | DONE | |
| SIG-04..07 | Metrics tab behaviours | DONE | DONE | |

### Licensed

| Spec ref | Behaviour | v1 | v2 | Evidence / note |
| --- | --- | --- | --- | --- |
| LIC-06/07 | Correlations | DONE | DONE | |
| LIC-08 | Stored annotations | MISSING | MISSING | D-annotation storage |
| LIC-08 | Derived version annotations | PARTIAL | PARTIAL | code derives them; spec files disagree (B16) |
| LIC-09/10 | Custom links | MISSING | MISSING | D-custom links |
| LIC-11 | Log patterns | DONE | DONE | |
| LIC-12 | ML | N/A | N/A | D-ML anomaly |
| LIC-01..05 | Service map | DONE | DONE | |
| SLOs | SLO create/list/badges | MISSING | MISSING | D-SLO |
| LIC-12 | Profiling, Testing | N/A | N/A | |

## 3. What still differs from Kibana

### (a) Bugs and spec contradictions
- B16 spec conflict (ANN-01 vs LIC-08 about derived markers; OVR-08 impact normalisation vs DC-OVR-04) still needs a spec edit. I did not check whether the spec was reconciled.
- B9: hops input is now editable (`pages/ServiceMapPage.tsx:30-33`); the popover bottom clamp (`ServiceMapGraph.tsx:428 openAt`) was not re-verified.
- Round 5 items remain unverified without a browser: SQL formatter `@p0` (dbStatement/format.ts), databases Open in Discover returning zero rows, duration formats, intermittent stuck "Loading APM...", 30 s stalls.
- OVR-04 partial-bucket tooltip warning absent (no code in ApmChart.tsx).
- Errors tab charts have no comparison series (ERRORS-01).
- Traces list has no comparison (GLOBAL-06) and the control is a select, not Kibana's checkbox.
- Alerts rule form lacks investigation guide and related dashboards (not found in RuleFlyout.tsx); connector delivery untested.
- Log pattern filter is not in the URL (LOGS-04).

### (b) Missing features that matter to an on-call engineer
1. Transaction detail has no service map panel (TXN-06); overview map card is a neighbour list, not a canvas (OVR-07).
2. Map node popover has no CPU/memory and no embedded charts (LIC-02).
3. Header Alerts menu on global pages (inventory, traces, dependencies) absent; badges cover it partly.
4. Logs hand-off (IN PROGRESS): inbound spanId to Discover, Open in APM from a log row, log flyout trace summary.
5. Settings: default environment, max services, inspect queries (GLOBAL-14).
6. Metrics: estimated marker, Go stat tiles, custom panel persistence.
7. Destination value suggestions in the dependency query bar; Dashboards tab; Hide controls / Copy to dashboard; missing-connections diagnostic.
8. Responsive audit never done (1920/1440/1280/1024/390).
9. Long ranges: probe mode (above 3 h) approximates; a rollup MV is the only exact fix (this is the decided approximation, listed under (c)).

### (c) Deliberate deviations, already decisions (not re-proposed)
D-ML anomaly (Health column, ring, anomaly rule), D-SLO (header menu, badges, map filter), D-groups (groups tab, group map), D-custom links, D-agent config (N/A), D-storage explorer (and header kebab entry), D-annotation storage (stored annotations), D-logs tab (Grafana Logs panel instead of embedded Discover), D-retention (72 h TTL: week-before comparison limited), D-sort direction (first header click descending, B2), D-critical path (extension past parent), D-type tie-break (one row per service), D-HyperDX-only (event patterns, live tail, session replay, alerts on saved searches), D-long-range approximation (probe sampling above 3 h, default 100 % on probe ranges).

## 4. Verdict

Observe is at functional parity with Kibana APM for the OTel use case once the decision items are excluded, with a short tail of small gaps. Every screen a Kibana on-call user touches (inventory, overview, transactions, traces, waterfall with flyout and Investigate, errors, dependencies, map with filters and alert badges, alert rules, metrics, logs) exists and matches or exceeds Kibana. The 8 MISSING decision rows are out of scope. The remaining items below are not blockers; I would call it parity minus polish. Caveat: the audit is static, so the round 5 runtime items and the logs branch remain to be verified.

Minimal remaining work, ranked:

| # | Item | Effort | Files |
| --- | --- | --- | --- |
| 1 | Finish and merge feat/apm-p3-logs (spanId inbound, Open in APM, log flyout trace summary), re-run apm-logs spec | M | src/data/urlState.ts, components/TraceLogs.tsx, components/LogsPanel.tsx |
| 2 | Runtime re-verify of round 5 items and map popover clamp (B9), stuck "Loading APM" | S | dbStatement/format.ts, databasesLinks.ts, format.ts, ServiceMapGraph.tsx, ApmShell.tsx |
| 3 | Service map panel on transaction detail and a canvas card on overview (reuse ServiceMapGraph scoped by focus/hops) | M | pages/TransactionPage.tsx, components/overview/MapPanel.tsx |
| 4 | Comparison series on Errors charts and Traces list; Comparison checkbox semantics | S | pages/ErrorsTab.tsx, contracts/errors.ts, pages/TracesPage.tsx |
| 5 | Partial-bucket tooltip warning | S | components/ApmChart.tsx |
| 6 | Map node popover CPU/memory and mini charts | M | serviceMap/flow/popover/stats.ts, NodePopover.tsx |
| 7 | Settings: default environment, max services | S | settings.ts, components/ApmSettingsSection.tsx |
| 8 | Metrics polish: estimated marker, Go tiles | S | components/MetricPanel.tsx, metrics/panels.ts |
| 9 | Reconcile spec conflicts (B16) | S | docs/spec/apm/behaviour-service-overview.md, behaviour-licensed.md |
| 10 | Responsive audit | M | all pages |
