# APM-CORRELATIONS (feature 19)

SQL impact: new read-only queries on raw `otel_traces` only (DC-TXN-07a/b/c, 08, 09). No spanmetrics or service graph source can serve correlations (no span-level attributes). No schema or collector change.

## CHANGELOG

- Transaction detail: the `Latency correlations` and `Failed transaction correlations` tabs are live (they were placeholders).
- Latency correlations: which resource/span attribute values explain the slow tail. Kibana's algorithm is ported to TypeScript (`src/apm/correlations/stats.ts`): 49 percentile ranges, expectations, count correlation, one-sided KS test; significant when correlation > 0.3 and KS p < 0.1; fallback row ("Very low") when nothing is significant. Table: Correlation, Impact, Field name (with a "top 10 field values" popover), Field value, Filter / Exclude.
- Failed transaction correlations: ML `p_value` score per (field, value) with at least 3 failed transactions, normalised score, Impact by p-value, `Advanced statistics` switch (p-value, Failure %, Success %). Needs >= 3 failures, else `No significant correlations`.
- Chart: the group's latency distribution (same log bins as the Latency distribution card), `95p` marker, failed series on the failure tab; hovering (or clicking to pin) a row overlays that value's latency histogram; the top row is the default overlay.
- `Filter` / `Exclude` add a `ResourceAttributes['k']` / `SpanAttributes['k']` pill (`=` / `!=`) to the shared search and go back to the trace samples tab.
- Progress line (`Progress: n%`) and `Refresh`; `Open in Discover` and `Help` popover with Kibana's texts.

## Decision

- Source: RAW only (sm / sg: none). Attributes come from `ARRAY JOIN` over both maps (`ResourceAttributes`, `SpanAttributes`), tagged with their scope so the filter pill uses the right map.
- Candidate fields: every key except identity / free-form ones (`EXCLUDED_FIELDS`), values over 200 chars dropped. OTel names are shown as they are (no ECS renaming).
- Orchestration collapses Kibana's ~28 chunked calls into 3 sequential queries per tab (stats -> pairs -> histograms; failed: pairs -> histograms), the unified-endpoint design (DC-TXN-11).
- Guards for the reference code: KS interpolation on an empty bucket (flat CDF) falls back to the lower x instead of dividing by zero; KS for 23..54 docs uses a fixed evenly spaced subset of the 55 probe points (ES draws random ones).
- Groups over 100k transactions are sampled by `cityHash64(SpanId)` for the latency pair scan (the failure scan is exact).
- Failure = `StatusCode = 'Error'` (the rule of every RAW contract); HTTP 5xx with Unset status is not a failure here.
- Vanilla Grafana: table = `InteractiveTable`, popovers = `Toggletip`, buttons/badges/switch from @grafana/ui. The chart is custom SVG like the Latency distribution card (log latency bins with overlay series have no Grafana panel).
- Shared files touched: `contracts/transaction.ts` (exported `groupScope`, `table`), `pages/TransactionPage.tsx` (the two placeholders only).

## TESTING

| Case | Result |
| --- | --- |
| jest `src/apm/__tests__/correlations.test.ts` (stats, analysis, contracts) | pass |
| `tests/features/apm-correlations.spec.ts` (5 cases) | not run (coordinator) |

## Measurements (lab)

Whole tab (queries + statistics, from navigation to `Progress: 100%`) on the lab, headless Chromium: shipping `POST /ship-order`, 12 h, 982 transactions: 2.6 s. Payment `Charge`, 1 h, 128 transactions: under 2 s.

## Lab validation

- Payment `grpc.oteldemo.PaymentService/Charge` (paymentFailure 10 %), failed tab: `grpc.error_name=Error`, `grpc.error_message=Payment request failed. Invalid token...`, `error.type=Error`; score 0.82, High, failure 100 % / success 0 %, p 6.1e-19. Constant fields (host, service.version...) correctly score 0.
- Slow international shipping, latency tab on shipping `POST /ship-order` (12 h): `http.request.body.size=164` correlation 0.66, High; the overlay is the 5 s tail beyond the 95p. In a 1 h window the slow group has under 23 transactions, so nothing is tested (Kibana's minimum).
- Checkout `PlaceOrder` (1 h): nothing significant (KS p not below 0.1), the fallback row `rpc.grpc.status_code=0` 0.34 is shown as "Very low".
- Group without failures: `No significant correlations`.
- Screenshots: `C:/Users/Ariel/co-wt/apm-correlations-shots/`.

## Deferred

- `Cancel` link while running (queries are sub-second to a few seconds; navigation aborts them).
- ECS display names for OTel fields; `labels.*`.
- Sampling of the failure scan for very large groups; `transaction.result` style synthetic field (HTTP status class).
- Row selection is hover + click-to-pin (Kibana: hover only).

## Fix round (2026-12-16, fix-txnmet)

- Failed-transaction correlations chart: the selected correlation overlay is an outline with a faint fill, so the failed series stays visible when the correlation covers every failure (the solid overlay used to hide it exactly).
