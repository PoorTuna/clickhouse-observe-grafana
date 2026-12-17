# APM-TXN: Transactions tab and transaction detail (features 3 and 8)

SQL impact: new read-only queries on `otel_traces` (latency distribution, trace samples, sample detail) and `otel_logs` (trace logs); the charts and groups reuse the service overview contracts with an optional transaction name. No schema or setting changes.

## CHANGELOG

- APM: service **Transactions** tab: Latency (avg / p95 / p99), Throughput and Failed transaction rate charts with the comparison overlay and brush-zoom, then the full transactions table (sparklines, impact bar, name search, sort, 10 rows per page, Discover hand-off per row).
- APM: **transaction detail** page (`apm/services/:service/transactions/view?txn=&type=`): the same three charts scoped to the transaction group, `Latency distribution` histogram (log bins, log counts, all and failed series, `95p` and `Current sample` markers, click-drag range selection kept in the URL as `sfrom` / `sto` microseconds), and the `Trace sample` card with a pager (`First / Previous / Next / Last`, `n of m`, `sample` URL key), summary line (age, duration and share of the trace, HTTP method / URL / status badge, user agent), `View full trace`, `Open full trace in Discover`, and tabs `Timeline` (`<TraceWaterfall>`), `Metadata` (grouped attributes) and `Logs` (otel_logs by TraceId); tab in `stab`.
- APM: `Trace samples`, `Latency correlations`, `Failed transaction correlations` tabs on the detail page; the two correlation tabs show the pending placeholder (later phase).

## Decision

- Source per panel: charts and groups = spanmetrics when the filters, the bucket (>= 60 s) and the service's root spans allow, raw spans otherwise (same rule as the overview; `transactionName` added to `OverviewInput`, filters `Attributes['span.name']` on sm, `SpanName` on raw). Latency distribution, trace samples, sample detail and trace logs = raw (they need individual spans; spanmetrics' 17 buckets cannot give the Kibana histogram, rebase DC-TXN-01).
- Vanilla Grafana: table = `InteractiveTable`, sparklines = Grafana `Sparkline`, charts = Observe `ApmChart`, tabs/badges/buttons = `@grafana/ui`. The latency distribution is a small custom SVG: Grafana's bar chart / histogram panels have no drag range selection and no log latency axis with per-bin selection, and the bins are already log-spaced so the x axis is the bin index. Waterfall = `<TraceWaterfall>` via its props only.
- One query returns the whole distribution: bounds are computed in SQL from min / max of the group (Kibana's 100 log steps, max x2) and returned with the counts, so TS and SQL cannot disagree on rounding. The `95p` marker is `quantileExact(0.95)`.
- Samples are newest first, capped at 500 (`500+` shown when capped), no `transaction.sampled` (the exporter has no flag). The drag range filters samples only, never the charts or the table (as Kibana).
- Failed = status Error (same rule as spanmetrics), so a failed sample badge reads `Failure` plus the HTTP status badge.
- Extra URL keys (constants.ts, additive): `sfrom`, `sto` (range, microseconds), `stab` (sample card tab). Selecting a range, changing the group or a table link clears `sample` and `span`.
- The transactions table was copied out of ServiceOverview's `TransactionsPanel` into `components/TransactionsTable.tsx` (page size 10, no "View transactions" link) rather than editing the overview; the two can be merged once the overview is free.

## Data source per panel

| Panel | Source |
| --- | --- |
| Latency, Throughput, Failed rate (tab and detail) | sm, raw when needed |
| Transactions table and sparklines | sm, raw when needed |
| Latency distribution, p95 | raw (DC-TXN-01) |
| Trace samples + pager | raw (DC-TXN-02) |
| Sample summary, Metadata | raw point lookup by TraceId + SpanId (DC-TXN-03) |
| Logs tab | `otel_logs` by TraceId (exporter default columns) |

## Measurements (lab, frontend / GET, ClickHouse server time)

| Query | 15 min | 3 h |
| --- | --- | --- |
| DC-TXN-01 distribution | 0.39 s | 1.2 s |
| DC-TXN-02 samples (500) | 0.08 s | 0.17 s |

## TESTING

| Case | Result |
| --- | --- |
| jest `src/apm/__tests__/transaction.test.ts` (contracts, geometry, metadata) | pass |
| e2e `tests/features/apm-txn.spec.ts` (tab, search, pager, drag, sample tabs, placeholders; needs `APM_LAB=1`) | not run (coordinator) |

## Deferred

- Latency / failed correlations (placeholders only).
- `Investigate` menu, Full-trace flyout (the button opens the trace page instead), `Service map` panel on the detail page (APM-TXN-09, 10, 06).
- Table sort / page in the URL (`sortField`, `page`), per-row Alerts / SLO actions.
- Logs tab uses the exporter's default column names; it should read the logs data view's column roles and hide when no logs view is set (APM-LOGS-01).
- `Current sample` is the pager's sample only. Samples stay newest first (the spec says order follows the query; no failed-first ordering).
- Deployment annotations on the charts.

## Fix round (2026-12-16, fix-txnmet)

- Table sort, page and page size of the Transactions tab are now in the URL (`sortField` = name | latency | throughput | failureRate | impact, `sortDirection`, `page`, `pageSize`; default impact desc, 10 rows). Pure state in `transactionsTable.ts`; removes the "table sort / page in the URL" deferral above.
