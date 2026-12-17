# Kibana APM vs ClickHouse Observe APM: parity matrix v3

Date 2026-12-17. Read-only static re-audit of `C:\Users\Ariel\clickhouse-observe-grafana-dev`, branch `feat/apm-r6`, HEAD a481af8, against MATRIX-v2 (167 rows), R6-GAPS.md and `docs/spec/apm/`. Nothing was run (no jest, browser or container). Paths are relative to `src/apm/`. Status comes from code and commit log; runtime behaviour (flicker, timings, delivery of notifications, the map popover clamp) is not verified. Rows not listed in section 2 are unchanged from v2.

## 1. Counts, v2 to v3

| Area | DONE | PARTIAL | MISSING | N/A | Rows |
| --- | --- | --- | --- | --- | --- |
| Inventory | 22 to 29 | 5 to 2 | 5 to 2 | 4 to 3 | 36 |
| Service overview | 20 to 23 | 3 to 2 | 4 to 2 | 0 to 0 | 27 |
| Transactions / traces | 14 to 16 | 1 to 1 | 2 to 0 | 0 to 0 | 17 |
| Waterfall / errors | 13 to 14 | 1 to 0 | 0 to 0 | 1 to 1 | 15 |
| Dependencies / map | 15 to 21 | 3 to 2 | 4 to 0 | 1 to 0 | 23 |
| Signals / alerts | 7 to 8 | 1 to 1 | 0 to 0 | 1 to 0 | 9 |
| Logs | 10 to 12 | 3 to 2 | 1 to 0 | 1 to 1 | 15 |
| Metrics | 14 to 16 | 2 to 0 | 0 to 0 | 0 to 0 | 16 |
| Licensed | 3 to 6 | 1 to 0 | 3 to 2 | 2 to 1 | 9 |
| Total | 118 to 145 | 20 to 10 | 19 to 6 | 10 to 6 | 167 |

## 2. Changed rows (v2 to v3) with evidence

| Spec ref | Behaviour | v2 | v3 | Evidence |
| --- | --- | --- | --- | --- |
| GLOBAL-02 | Header Alerts popover on global pages | MISSING | DONE | components/ApmShell.tsx:243 (`AlertsMenu service=""`), alerts/AlertsMenu.tsx:22; commit 7660c12 |
| GLOBAL-02 / TRACES-01 | Header kebab (Settings) | PARTIAL / MISSING | DONE | components/ApmShell.tsx:244, components/HeaderMenu.tsx:12 (Storage explorer entry deliberately absent, P6) |
| GLOBAL-06 | Comparison on inventory, traces, deps, errors | PARTIAL | DONE | pages/TracesPage.tsx:62, pages/ErrorsTab.tsx:110, pages/ServicesPage.tsx, pages/DependencyInventory.tsx:140; control is a select, not Kibana's checkbox (cosmetic) |
| GLOBAL-14 | General settings (default env, max services) | PARTIAL | DONE | settings.ts:27,29,54; "Inspect queries" replaced by Observe's query diagnostics drawer |
| GLOBAL-10..12 | Service groups | MISSING | DONE | pages/ServiceGroupsPage.tsx, pages/ApmRoutes.tsx:30, components/ServiceGroupBar.tsx, serviceGroups.ts, ApmShell.tsx:103 (Admin-only editing, P16); commit 817baad |
| GLOBAL-16 / LIC-09/10 | Custom links | MISSING | DONE | customLinks.ts, components/CustomLinksEditor.tsx, components/InvestigateMenu.tsx:17, ApmSettingsSection.tsx:107 |
| GLOBAL-08 | Health column | N/A | DONE | pages/ServicesPage.tsx:26,76 (HealthBadge, useBaseline), baseline/model.ts; replaces ML anomaly (P1) |
| DEPMAP-09 | Anomaly ring (map) | N/A | DONE | baseline/ring.ts:4 `baselineRing`, used in components/ServiceMapGraph.tsx:26 |
| LIC-12 / SIG-09 | ML anomaly and anomaly rule | N/A | DONE | alerts/AlertsMenu.tsx:33 "Create baseline deviation rule", alerts/baselineExecutor.ts |
| OVR-04 (new) | Expected band on latency chart | n/a | DONE | pages/ServiceOverview.tsx:20-21,82 (bandSeries, useBaseline) |
| OVR-02 | Dashboards tab | MISSING | DONE | pages/ServiceDashboardsTab.tsx:16, pages/ServicePage.tsx:160, dashboards.ts (tab contents are an Observe design: spec defines only the tab) |
| OVR-04 | Tooltip warns last bucket partial | MISSING | DONE | components/ApmChart.tsx:48,129 (`partialWarning`), also DependencyCharts.tsx:74, LogVolumeChart.tsx:52, MetricPanel.tsx:55 |
| OVR-07 / TXN-06 | Map card on overview, map on transaction detail | PARTIAL / MISSING | DONE | components/overview/MapPanel.tsx, pages/TransactionPage.tsx:16,102 (compact canvas, 37724ca) |
| ERRORS-01 | Error charts with comparison | PARTIAL | DONE | pages/ErrorsTab.tsx:41,110 |
| DEPMAP-02 | Destination value suggestions | PARTIAL | DONE | virtualFields.ts:10 `span.destination.service.resource` |
| LIC-02 | Node popover mini charts | PARTIAL | DONE | serviceMap/flow/popover/NodePopover.tsx:9,69, MiniCharts.tsx, sparkScope.ts |
| DEPMAP-09 | Node CPU and memory | MISSING | DONE | serviceMap/flow/popover/stats.ts:13-14 (3c8d110) |
| DEPMAP-09 | Missing connections diagnostic | MISSING | DONE | serviceMap/flow/controls/DiagnosticPanel.tsx, serviceMap/diagnose.ts |
| LIC-03 | Hide controls | MISSING | DONE | serviceMap/flow/controls/HiddenNodes.tsx, NodePopover.tsx:28 `onHide` (ids in URL) |
| LIC-03 | Copy to dashboard | MISSING | PARTIAL | "Copy link" instead: components/ServiceMapGraph.tsx:261. Grafana has no equivalent of Kibana's Copy to dashboard |
| LIC-05 | Service group map | MISSING | DONE | serviceMap/group.ts, commit 817baad (group scope applied to map); not exercised at runtime |
| LOGS-06 / LOGS-09 / SIG-03 | Inbound spanId, Open in APM, log flyout trace summary | PARTIAL / DONE / MISSING | DONE | components/LogApmLinks.tsx, contracts/traceSummary.ts, components/TraceLogs.tsx:26,38 (2f11906) |
| LOGS-04 | Log pattern filter in URL | DONE (note) | DONE | constants.ts:134 `lpat`, logPatternFilters.ts |
| SIG-09 | Investigation guide, related dashboards | note in v2 | DONE | alerts/RuleFlyout.tsx:21,266-272, alerts/ServiceAlertsTab.tsx:329-332, alerts/GuideMarkdown.tsx |
| MET-06 / MET-09 | Estimated marker, Go tiles | PARTIAL | DONE | components/MetricTiles.tsx:33-40, metrics/panels.ts:272 (0be7cbc) |
| LIC-08 | Derived version annotations | PARTIAL | DONE | spec reconciled in bfa3f1e (R6-GAPS); B16 closed |

## 3. Still MISSING or PARTIAL (16 rows)

| Row | Status | Tag | Why / effort / files |
| --- | --- | --- | --- |
| GLOBAL-02 Header SLOs popover | MISSING | decision P2 (SLOs, recommend skip) | Large: new SLO engine and storage; no files started |
| OVR-01 SLOs menu | MISSING | decision P2 | same |
| SLOs create/list/badges (Licensed) | MISSING | decision P2 | same |
| Storage explorer | MISSING | decision P6 (on request) | M: new page plus header kebab entry (HeaderMenu.tsx) |
| ANN-02 / LIC-08 Stored annotations (overview) | DONE (r7, 2e26489) | P7: Grafana annotations API | add, list, edit, delete on the overview; e2e apm-annotations.spec.ts |
| LIC-08 Stored annotations (licensed) | DONE (r7, 2e26489) | P7 | same |
| DEPMAP-09 Alert and SLO badges on nodes | PARTIAL | decision P2 | Alert counts done (ServiceMapGraph.tsx:328); SLO half only with P2 |
| LIC-03 Copy to dashboard | PARTIAL | N/A-like, deliberate | No Grafana equivalent; Copy link covers sharing |
| GLOBAL-08 Default sort, first click ascending | PARTIAL | deliberate deviation P10 | sortDescFirst (ServicesPage.tsx:274,283) |
| OVR-08 Header sort first click | PARTIAL | deliberate deviation P10 | pages/ServiceOverview.tsx |
| TXN-05 First click ascending | PARTIAL | deliberate deviation P10 | components/TransactionsTable.tsx |
| SIG-09 Notification connectors | PARTIAL | deliberate deviation | Email and webhook only; Slack/PagerDuty useless air-gapped; delivery needs a live run |
| SIG-01 / LOGS-02 Service Logs tab | PARTIAL | deliberate deviation (D-logs tab) | Grafana Logs panel instead of embedded Discover |
| LOGS-14 EventName chip | PARTIAL | deliberate / cosmetic | EventName is a label before the body (components/LogsPanel.tsx:59); S to turn into a chip |
| LAYOUT Responsive (inventory) | PARTIAL | deliberate deviation | Phone widths out of scope |
| LAYOUT Responsive (overview) | PARTIAL | deliberate deviation | same |

N/A rows (6): Add data link (air-gapped), Remaining Services row, Agent config/keys/schema (P5), Culprit, Alerts on logs (LOGS-13), Profiling/Testing. Open decisions P7-P16 beyond those named in the task are not in the files I found, so I cannot map them to rows; P16 (group editing Admin-only) is implemented. Deliberate and not re-listed as gaps: critical path extends past parent (P11), probe-mode approximation above 3 h, 72 h retention.

## 4. Verdict

Yes: for the OTel use case Observe is at feature parity with Kibana APM. Every remaining MISSING row (6) is a decision item (SLOs x3, storage explorer, stored annotations x2). Every PARTIAL row (10) is a deliberate deviation or a decision. There are no real functional gaps left in the code.

Real gaps: none by static audit. Residual risks, not features:
1. Runtime verification still owed (S, e2e only): round 5 items (SQL formatter `@p0`, databases Open in Discover returning zero rows, stuck "Loading APM", 30 s stalls), map popover bottom clamp (B9, ServiceMapGraph.tsx openAt), service group map and baseline rule on live data, notification delivery. Commit 537e16d shows the new group bar once failed the whole plugin load, so a fresh e2e pass on feat/apm-r6 is warranted.
2. Cosmetic: comparison is a select, not a checkbox (S); EventName as a chip (S).
3. Only if the user reverses: P2 SLOs (L), P6 storage explorer (M), stored annotations (M).

## Update 2026-12-17 (after 0.88.0)
- Stored annotations (2 rows) built (P7, Grafana annotations API): DONE. Totals now 147 done / 10 partial / 4 missing / 6 N/A.
- Remaining MISSING (4) are user decisions only: SLOs x3 (P2, recommendation: skip), storage explorer (P6, on request).
- Runtime verification: full APM e2e on the 0.88.0 build: 88 passed, 0 failed, 1 flaky, 6 skipped.
