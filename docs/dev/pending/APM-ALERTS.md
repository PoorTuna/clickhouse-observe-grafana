# APM-ALERTS: alert rules, header Alerts menu and service Alerts tab (feature 17)

SQL impact: new read-only queries on `otel.otel_metrics_histogram`, `otel.otel_metrics_sum` (spanmetrics) and `otel.otel_traces`, run by Grafana Alerting (not by the page) as rule queries; the flyout preview runs the same SQL through `runQueryRows`. No DDL. Grafana side effects: one folder (`apm-alerts`, "APM alerts"), evaluation groups `apm-<N>m`, alert rules (and optionally contact points) created through Grafana's HTTP API.

## CHANGELOG
- Header "Alerts" menu on every service page: Create threshold rule > Latency / Failed transaction rate, Create error count rule, Manage rules (Grafana's rule list filtered to `apm=true`). No anomaly entry (needs ML).
- Rule flyout (Drawer): rule name, service / environment (read-only, from the page), transaction type and name, latency aggregation (avg / p95 / p99), threshold, window (seconds..days), check interval, "alert after N consecutive matches", contact point (existing, or a new email / webhook one), live preview of what the rule's query returns now (groups above the threshold in red). Defaults: latency 1500 ms, failed rate 30 %, error count 25, window 5 m, every 1 m, delay 1.
- Service Alerts tab (`/services/:service/alerts`): status filter (Active default / All / Recovered), alert instances table (status, last update, rule, group, reason), rules table (type, condition, interval, state: OK / Firing / Pending / Paused / Error / Not evaluated yet) with edit, pause / resume and delete, empty states, link to Grafana's rule list.
- Rules are real Grafana alert rules: folder `APM alerts`, labels `apm=true`, `apm_kind` (Kibana type id), `apm_service`, `apm_txn_type`, `apm_env`; the form values live in the annotation `apm_params` (JSON), so a rule round-trips through the form; `summary` and `apm_value` annotations carry text and the evaluated value for notifications.

## Decision
- Vanilla Grafana Alerting, no own engine: Grafana schedules, keeps state, handles pending/firing, flapping-free notification policies and contact points. The rebase's "own engine" (DC-ALERT-07, `apm_rules` tables) is dropped: nothing to deploy, rules also show up in Grafana's Alerting UI, notifications use contact points. Rules are written with `X-Disable-Provenance` so Grafana's editor can still edit them.
- Air-gapped: the contact point choices are Grafana's own (email, webhook); the form can only create `email` and `webhook` points. No Slack / Teams / PagerDuty anywhere in defaults, code or docs. Email needs the server's SMTP settings; webhook needs a reachable internal URL.
- Rule = 3 stages: A (ClickHouse SQL, time-series format, label columns `service`, `transaction` give one alert instance per group), B Reduce last, C Threshold `gt`. No data = OK (a silent service is not a latency alert); execution error = Error state shown on the tab.
- Executors follow rebase/signals-alerts.md. Latency and failed rate read spanmetrics (cumulative -> window delta between the latest flush `t1` and the flush `window` earlier, +5 s baseline tolerance) when the window is >= 120 s, else raw spans; error count reads raw exception events (`countEqual(Events.Name,'exception')`) per service. `now64(9) - toIntervalSecond(n)` is used everywhere (DateTime64 minus a bare number subtracts nanoseconds). Transaction type maps to span kind (request = SERVER, messaging = CONSUMER). Environment uses the shared `environmentCondition`.
- Threshold is strictly `>` for every kind (Kibana fires failed rate on `>=`; Grafana's threshold stage has only `gt`/`lt`). Documented difference.
- A query returning several numeric columns per group makes Grafana reject the frame (duplicate labels): the failed-rate SQL wraps its counts so only `value` is returned.
- Rule parameters are stored in an annotation, so the Alerts tab never has to parse queries. Rules whose annotation does not parse are ignored.
- Shared files touched, additive: `pages/ServicePage.tsx` (Alerts tab entry, route, `AlertsMenu` in the header controls). All other code is new under `src/apm/alerts/`.

## Data source per panel
| Part | Source | Notes |
| --- | --- | --- |
| Latency rule, window >= 2 min | sm (`traces.span.metrics.duration`) | avg within ~1 % of raw, p95/p99 approximate (bucket bounds) |
| Failed rate rule, window >= 2 min | sm (`traces.span.metrics.calls` by `status.code`) | exact counts |
| Either rule, window < 2 min | raw | |
| Error count rule | raw (exception events) | |
| Alerts tab | Grafana (provisioning API + prometheus-compatible rules API) | polled every 15 s and on Refresh |

## Measurements (lab, container on :3090)
- Rules `failed rate > 5 %`, `latency > 1 ms`, `errors > 0` on `payment` (paymentFailure 10 % on) created through the UI evaluated within the first minute and went Firing with one instance (`grpc.oteldemo.PaymentService/Charge`); screenshots `C:\Users\Ariel\co-wt\apm-alerts-shots\` (`6-tab-firing.png`). Preview values: latency avg 3.2 ms, failed rate 28.6 % on a 5 m window.
- Executor SQL on the lab: SM latency / failed rate and raw error count validated against ClickHouse before wiring (a few ms to tens of ms each; the SM CTEs scan the 5-6 flushes of one service).

## TESTING
| Case | Status |
| --- | --- |
| jest `src/apm/__tests__/alerts.test.ts`: defaults, windows, executor SQL per kind/source, escaping, rule payload and round trip | 12 pass |
| e2e `tests/features/apm-alerts.spec.ts` (menu, prefilled flyout, create, list, delete, empty state) | not run (coordinator) |
| Manual browser check on the lab incl. a rule that evaluates and fires | done |

## Deferred
- Preview is a list of current values per group, not a time-series chart of the metric over the window (APM-SIG-09 rule 3 asks for a chart).
- Rule-level KQL filter, `groupBy` choice and "Alert flapping detection" customisation (Grafana's notification policy and rule editor cover them; open the rule in Grafana for those).
- Anomaly rule (ML, out of scope).
- Alert row flyout and bulk actions (APM-SIG-10 "not observed" in Kibana); Status / Rule / Group / Tags controls beyond the status filter; KQL search of alerts.
- "Recovered" instances: Grafana's rules API only lists active instances; the filter shows an empty list for it until a state-history source is added.
- Error count by exception type / transaction name (grouped per service only).
- Rules are listed from the provisioning API: a viewer without alerting read permission sees the API error on the tab.

## Fix round (manual QA, 2026-12-16)
- Alerts tab Status filter in the URL (`astatus`, absent = active).
- Esc inside an open dropdown of the rule flyout closes the dropdown only (`keepFlyoutOpen`).
- Flyout: Service / Environment are plain read-only text (not disabled inputs); Type / Name use placeholders instead of descriptions so the row aligns.
- Services inventory sort / page in the URL (`sortField`, `sortDirection`, `page`, `pageSize`, same keys and pager as the traces list; `servicesTable.ts`).
