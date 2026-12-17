# APM-METRICS: service Metrics and Infrastructure tabs (features 12, 15)

Spec: `docs/spec/apm/metrics.md` (APM-MET-00..19, copied from the OTel lab spec), `behaviour-signals-alerts.md` APM-SIG-04..08, `rebase/signals-alerts.md`.

No change to existing SQL. New reads: `otel.otel_metrics_{gauge,sum,histogram}` for one service, derived rows (`ScopeName = spanmetricsconnector`) always excluded.

## CHANGELOG
- Service page: the Metrics tab (was a placeholder) and a new Infrastructure tab.
- Metrics tab: instance multi-select (`inst`), "Split by instance" (`split=inst`), runtime badge; dashboard chosen from metric-name evidence (JVM, .NET, Go, Node.js, Python; several runtimes get a switch, `dash`), generic page otherwise.
- Runtime dashboards as data (`src/apm/metrics/panels.ts`): J02 J03 J04 J07 J08 J09 J10 J11 J12; N02..N11; G02..G06; Y02..Y07; P02..P07, plus an Instances table per runtime (click toggles the instance filter, ended instances muted).
- Counters plotted as per-second rates, histograms as per-bucket deltas (throughput, average, interpolated p50/p95/p99); restarts are new series, never negative.
- Requests section: HTTP/RPC server/client duration histograms by operation, status class, latency, operations table (`proto`).
- Other metrics: auto panels (max 6) for metrics no dashboard claims; Metric catalog (search `cq`, kind, unit, series, points).
- "Not emitted by this service (N)" list instead of error badges; panels whose metrics are absent are not drawn.
- Infrastructure tab: Containers / Hosts / Pods sub-tabs (`itab`) from resource attributes, CPU and memory with their source named, CPU and memory per instance charts, system charts when `system.*` exists, collector options when nothing is available.
- Every chart has Edit in Visualize / Open in Discover (needs an Observe data view on the metric table; otherwise disabled with a tooltip saying so).

## Decision
- Vanilla Grafana: tables use `@grafana/ui` InteractiveTable, controls MultiCombobox / Switch / RadioButtonGroup / CollapsableSection. Charts use `ApmChart` (Visualize's own XY chart) instead of `PanelRenderer` timeseries: it is what the Overview charts already use, gives the same look, stacked area/bar and brush-zoom, and keeps one hand-off path. Revisit if panel JSON export is wanted.
- Dispatch by evidence in the metric names (catalog query), the SDK language is only a label.
- `inst` is one comma-separated URL value (at most 20, each at most 200 chars) rather than a repeated key: `ApmSearch.setApm` writes one value per key.
- The Metrics tab uses the shell's compiled search conditions but only those the metrics tables can answer (resource attributes, ServiceName); span-only conditions are ignored.
- Hand-off fidelity: levels open as avg(Value) (exact for one series), counters as Counter rate, histogram panels as sum(Count) (percentiles cannot be expressed); the tooltip states it.
- Query source tag is `raw` in `ContractQuery` (the type has no metrics source); notes in the info tooltip say otherwise.

## Data source per panel
All panels: exporter metric tables (gauge for utilisation/gauges, sum for up-down counters and counters, histogram for durations). Infra table: sum+gauge, one query with CTEs.

## Measurements (lab, 15 min, 1 service)
Catalog 0.9 s (first run), panel queries 180-350 ms each through `docker exec` (includes client start), split mode up to 3 s on the first run (see Deferred).

## TESTING
| Spec | Status |
| --- | --- |
| tests/features/apm-metrics.spec.ts | not run (coordinator) |

## Deferred
- Tab visibility rules (hide Metrics / Infrastructure when the service has no non-derived rows); tabs are always shown, the pages render the empty state.
- J01 heap % and J05 / J06 (heap by pool, pool table), G07 stat tiles, Database (MET-14), Messaging (MET-15) and SDK health (MET-16) sections: their metrics are reachable through the catalog and Other metrics.
- Custom panels / Add as panel (MET-17 persistence), `view` panel full-height mode, Collapse state in localStorage, `interval` URL key, delta-temporality UpDownCounter message, "estimated" marker for histogram quantiles, panel footer notes (partial series).
- Instance resource attribute drawer, Pods drill-in, per-row "Open traces for this operation".
- Export interval probe (EXP): the bucket is at least 60 s.

## Fix round (2026-12-16, fix-txnmet)

- `dash=generic` on a service that emits runtime metrics now says the generic view was requested, names the runtimes and offers "Show the runtime dashboard" (the "SDKs do not publish runtime metrics" text stays for services with none).
- An unknown `inst=` / `node=` value is kept as an option flagged with a warning mark plus a "not seen in this range" warning next to the select (APM-MET-02; `metrics/instanceChoices.ts`).
- Instance select: URL updates push history (like every APM URL change); re-picking the same selection no longer pushes a duplicate entry. Not reproduced as a push/replace bug, see the result file.
- Metric panels show a spinner and the loading state until their first query resolves (no "No data" flash).
- Header search placeholder on service pages no longer suggests `ServiceName:checkout` (the page is already one service); inventory pages keep it.
