# APM METRICS spec (area MET) - ClickHouse Observe APM, OTel-collector dataset

Status 2026-12-16. Behaviour source: Kibana 9.6 probes (`kibana-apm/probe/signals-alerts/SPEC.md` APM-SIG-04..08, contracts `probe/contracts/signals-alerts.md` DC-MET-01..10 / DC-INFRA-01..02, re-base `otel-lab/rebase/signals-alerts.md`). Data source: the lab (OpenTelemetry Demo, collector 0.155.0, ClickHouse 26.7, db `otel`; `findings/SCHEMA.md`). Observe building blocks: Visualize `src/lens/` (state `LensState`, hand-off `handoff.ts`, panel import `panelImport.ts` + `sqlRead.ts`, dashboard return `panelSource.ts`), renderer `src/lens/render/LensChart.tsx` (Grafana `PanelRenderer`), URL codec `src/data/urlState.ts`, spec style `docs/spec/20-lens.md`, `30-shared.md`.

**Lab caveat.** Every sample below ran against the live lab on 2026-12-15 22:4x UTC with the fixed window `2026-12-15 22:20:00 .. 22:46:00` and 60 s buckets. The lab was restarted at 22:41 (data gap 22:26-22:40, every process got a new `StartTimeUnix` and, for services that set one, a new `service.instance.id`): that gap and reset are real edge-case evidence used throughout. Sample tables are trimmed ("first N rows") and numbers rounded to 4 significant digits; the SQL is exactly what ran (macros expanded by the harness described in APM-MET-03). Values are shape evidence, not steady-state numbers (the lab was 25 minutes old).

Conventions: `{svc}` service name, `{from}`/`{to}` picker range (`DateTime64(3)`), `{bucket}` seconds, `{inst}` = `Array(String)` of selected instances (empty = all), `{env}` environment ('' = all), `{metric}` the resolved metric name of a semconv panel. `otel.otel_metrics_gauge|sum|histogram` are the exporter default tables (DDL `findings/ddl_*.sql`, sort key `(ServiceName, MetricName, Attributes, TimeUnix)`, TTL 72 h).

Section ids are `APM-MET-NN`; panel ids inside a runtime are `J..` (JVM), `N..` (.NET), `G..` (Go), `Y..` (Node.js), `P..` (Python), `R..` (semconv requests), `D..` (database), `KB..`/`KC..` (Kafka broker / consumer), `S..` (SDK health), `M..` (catalog), `I..` (infrastructure).

---

## APM-MET-00 Summary: Kibana vs what we build

| Topic | Kibana 9.6 (probed) | We build | Why |
| --- | --- | --- | --- |
| What the tab is | Lens dashboard template chosen by agent key `ingestion-sdk-lang`; only `otel_native-otel_other-{java,nodejs,python,go,php}` apply to OTel data; **.NET, C++, Ruby, Rust, web JS get the callout "Runtime metrics are not available for this Agent / SDK type."** | Five runtime dashboards (JVM, .NET, Go, Node.js, Python), plus, on every service, semconv "Requests", "Database", "Messaging" and "SDK health" sections when those metrics exist, plus a metric catalog and custom panels. Languages with no runtime metrics never see a dead end (APM-MET-12) | .NET is 2 of the lab's 18 services and the SDK emits full `dotnet.*` metrics; cpp/rust/php/ruby services still emit `http.server.*`, business counters, SDK metrics |
| Charts | Lens XY/table embeddables, ES\|QL | Grafana `timeseries` / `table` / `stat` through `PanelRenderer` (same adapter as Visualize), series colours from Observe's stable palette | product rule: vanilla Grafana first, same look as Observe |
| Counters | plotted raw: Go `go.memory.allocated` p95, Python `cpython.gc.*` `max()`: a staircase that only rises and resets on restart | per-series **rate** (APM-MET-03 `@RATE`), labelled "/s" or "/min" | a cumulative counter is unreadable; lab measured 18.6 MB -> 40 MB in 2 minutes for `go.memory.allocated` |
| Gauges across instances | Go template: p95 across instances (no split); Node: top-5 instance split; JVM: table per instance | one rule: aggregate over the selected instances by default (avg of levels, sum of rates), `Split by instance` toggle, table per instance on every dashboard (APM-MET-05) | scale (100 pods) and lets the user find the bad pod |
| Instance control | options list `Node name` (field `service.node.name`), not in URL | `Instance` multi-select with per-option last-seen / point count, key `inst` in the URL (shareable), coalesce of `service.instance.id` / `host.name` / `container.id` | lab: `service.instance.id` is on 9 of 18 services, `host.name` on 13, `container.id` on 11 |
| Missing field | red error badge on the panel ("Field jvm.system.cpu.utilization was not found") | panel renders an inline empty state naming the metric; a metric that never appears in the 72 h retention is moved to a collapsed "Not emitted by this service (N)" list instead of a red badge | badges look like bugs; the lab has many valid absences (no `jvm.system.cpu.utilization`, no `process.*` from Node) |
| Search | `Search metrics (E.g. process.pid = "1234")` applies to Lens panels, not to the Node control | the Observe KQL bar (`q`), applied to every panel *and* to the instance options (so the list shows what the filter leaves) | one search bar per page, same as Discover |
| Percentiles | `percentile 95` of gauge values | latency percentiles come from histogram buckets by interpolation (APM-MET-13), shown with an "estimated" marker when the quantile lands in the first or last bucket | histograms are all the SDK exports |
| Edit | "Edit visualization in Lens" per panel | `Edit in Visualize` per panel, with a stated fidelity tier (APM-MET-18) | Observe's Visualize is the builder |
| Infrastructure tab | Containers / Hosts keyed on ECS `container.id` / `host.hostname`, empty for OTel data | Containers / Hosts built from OTel resource attributes and the process metrics the app SDKs emit; honest labels; Pods only when `k8s.pod.name` exists (APM-MET-19) | works without hostmetrics / k8sattributes |

Not in this area: transaction latency / throughput / failure (Overview, from spans or spanmetrics), traces, logs, alerts. Metrics-based **alert rules** on runtime metrics (heap > 90 %) are out of scope here; panels expose the SQL the rule engine can reuse.

---

## APM-MET-01 Placement, route and layout

- **Route** `/a/<plugin>/apm/services/{svc}/metrics`, sibling of Overview / Transactions / Dependencies / Errors / Infrastructure / Logs / Alerts (tab order as Kibana: `Overview | Transactions | Dependencies | Errors | Metrics | Infrastructure | Logs | Alerts`). Back/forward restores state through the URL (APM-MET-02).
- **Tab visibility** (Kibana hides tabs the agent does not support): `Metrics` is shown when the service has at least one **non-derived metric row** (any row in the three tables whose `ScopeName` is not `spanmetricsconnector`) in the retention window (cheap: the sort key starts with `ServiceName`). Rows produced by the spanmetrics connector do not count: they exist for every service and would make the tab always visible. Lab: `frontend-web`, `image-provider`, `telemetry-docs` have only derived rows, so their Metrics tab is hidden (direct URL shows the APM-MET-12 empty state).
- **Layout, top to bottom** (same chrome as the other service tabs: breadcrumb, service title with language badge, tab strip):
  1. **Filter bar** (left to right): KQL bar (placeholder `Search metrics (e.g. process.pid : 1234)`), `Instance` multi-select (APM-MET-05), `Environment` (shared APM control, hidden when no value exists in range, lab has none), time picker + refresh (Observe's picker). Second row: runtime badge (`Java · OpenJDK Runtime Environment 21`, text from `process.runtime.name/version`, else the SDK language), `Split by instance` switch, `Add panel` button (APM-MET-17), overflow menu (`Metric catalog`, `Copy link`, `Open all panels in Visualize` is NOT offered: panels are opened one at a time).
  2. Callouts (only when they apply): "No data in this range" (APM-MET-06), "Runtime metrics not available for this SDK" (APM-MET-12), "Data from several runtimes" (APM-MET-04).
  3. **Section `Runtime`**: the language dashboard (APM-MET-07..11). First element is always the **Instances table** (full width), then panels two per row.
  4. **Section `Requests`** (semconv HTTP/RPC, APM-MET-13), **`Database`** (APM-MET-14), **`Messaging`** (APM-MET-15), **`SDK health`** (APM-MET-16, collapsed by default), **`Custom`** (APM-MET-17). A section is rendered only when the service emits at least one of its metrics (probe `DISP`, APM-MET-04); sections are collapsible, collapse state in `localStorage` per service (a per-viewer convenience, never in the URL).
  5. Footer link list: `Not emitted by this service (N)` (collapsed) and `Metric catalog`.
- **Grid**: Grafana 24-column grid; table panels 24 wide (height 10 rows), time series 12 wide (height 8), stat rows 6 wide (height 4). Below 1000 px width every panel is 24 wide. Panel chrome is Grafana's: title, hover menu (APM-MET-06), no dashed border (Kibana's dashed border is Lens edit chrome).
- **Refresh**: panels query in parallel, max 6 concurrent ClickHouse queries per tab (Observe's query scheduler); each panel shows its own spinner; the Instances table renders first (it also feeds the Instance control defaults). Order of firing: probe `DISP`, `INST`, then Instances table, then panels top to bottom, sections below the fold lazily (when scrolled within 600 px).

---

## APM-MET-02 Controls and URL state

Query-string keys (Observe codec style, validated on read, unknown keys dropped). Names reuse Discover's where the meaning is the same so `Open in Discover` / `Edit in Visualize` links are straight copies.

| Key | Values | Default / absent | Notes |
| --- | --- | --- | --- |
| `from`, `to` | Grafana time expressions or ISO | app default range | `_g` equivalent, shared across APM tabs |
| `refresh` | `5s`..`1d` | paused | as Discover |
| `q` | KQL text | empty | applied to every panel and the Instance options |
| `filters` | filter pills JSON | `[]` | same JSON as Discover (`FilterPill`); fields resolve as in the KQL rule below |
| `environment` | value | all | shared with the other tabs |
| `inst` | repeated, e.g. `inst=b5d9087b-...&inst=d5201b02-...` | all instances | at most 20, each <= 200 chars; values are the coalesced instance label (APM-MET-05); an unknown value is kept and shown as a chip with a warning icon "not seen in this range" (it could be an instance that ended) |
| `split` | `inst` | aggregate | `Split by instance` switch |
| `interval` | `auto`, `1m`, `5m`, `15m`, `1h` ... (same grammar as Discover) | `auto` | minimum bucket; the effective bucket is `max(interval, export interval)` (APM-MET-03) |
| `proto` | `http_server` `rpc_server` `http_client` `rpc_client` | first available | protocol switch of the Requests section (APM-MET-13) |
| `dash` | `java` `dotnet` `go` `nodejs` `python` `generic` | auto dispatch | forces the runtime dashboard (for services that emit two runtimes or are mis-detected); unknown values ignored |
| `sec` | comma list of collapsed section ids | none | optional; default collapse state is from `localStorage` |
| `cat` | `1` | closed | opens the Metric catalog flyout (APM-MET-17); inline on the generic page |
| `cq` | text | empty | catalog search text (APM-MET-17); independent of the KQL bar `q` |
| `cm` | metric name | none | catalog row opened in the detail pane (APM-MET-17) |
| `itab` | `containers` `hosts` `pods` | first visible | sub-tab of the Infrastructure tab (APM-MET-19) |
| `view` | panel id (e.g. `J03`, or a custom panel id `cp_...`) | none | opens that panel full-height (Grafana "view" mode: panel fills the page, `Esc` returns); gives a shareable link to one chart |

**KQL / pills field resolution.** The Metrics tab has no single data view: it reads three tables. The bar's field list is the union of (a) resource attribute keys seen for the service in range (shown bare: `host.name`, `service.instance.id`, `container.id`, `process.pid`), (b) metric attribute keys (shown bare, with a `metric attr` hint: `jvm.memory.type`, `http.route`) and (c) the columns `MetricName`, `ScopeName`, `Unit`. Compilation of a bare field `f`:
- resource key -> `ResourceAttributes['f']`; metric key -> `Attributes['f']`; when both exist the resource one wins and the suggestion list shows `f (metric attr)` as a second entry that compiles to the metric attribute.
- **A resource condition applies to every panel.** A metric-attribute condition is `AND Attributes['f'] ...` inside every panel's SELECT, so panels whose metric lacks that attribute become empty (expected: "narrows to metrics that carry it"); the empty state of a panel states when the cause is `q`: "No points match the search".
- Autocomplete values come from the same lookup as Discover (`SHARED-AUTOCOMPLETE-01`): `SELECT <expr> AS value, count() FROM <union of the three tables, ServiceName = {svc}, time> WHERE value ILIKE '<prefix>%' GROUP BY value ORDER BY count() DESC LIMIT 20`.
- `Instance` and `Split by instance` are shorthand for a pill on the instance expression (APM-MET-05), they do not appear as pills.

---

## APM-MET-03 Data contract: tables, series, buckets, macros

### Which table, which meaning (measured in the lab)

| OTel instrument | Table | Lab examples | Plot as |
| --- | --- | --- | --- |
| Gauge | `otel_metrics_gauge` | `jvm.cpu.recent_utilization`, `nodejs.eventloop.*`, `v8js.memory.heap.used`, `kafka.consumer.*`, `process.cpu.utilization` | level: `avg` per series per bucket |
| UpDownCounter (`IsMonotonic = false`, cumulative) | `otel_metrics_sum` | `jvm.memory.*`, `jvm.thread.count`, `go.goroutine.count`, `go.memory.used`, `dotnet.thread_pool.*`, `process.memory.usage` | level (the value *is* the current state; never rate) |
| Counter (`IsMonotonic = true`, cumulative) | `otel_metrics_sum` | `go.memory.allocated`, `dotnet.gc.collections`, `jvm.cpu.time`, `cpython.gc.collections`, `kafka.message.count` | **rate** (per second) |
| Histogram | `otel_metrics_histogram` | `http.server.request.duration`, `rpc.server.duration`, `jvm.gc.duration`, `v8js.gc.duration`, `db.client.operation.duration` | per-bucket delta -> throughput (Count), average (Sum/Count), percentiles (buckets) |

Lab facts that shape the contract: **all 33 472 sum and histogram points written so far (22 831 + 10 641) are `AggregationTemporality = 2` (cumulative)**; delta (1), unspecified (0), exponential histograms and summaries have **zero rows**. SDK export interval is 60 s on every service (median point spacing measured per service by probe `EXP`, below). A collector or process restart starts a new series (`StartTimeUnix` changes).

### Series identity and instance expression

- **Series** = `MetricName + Attributes + StartTimeUnix + instance` (instance below). A restart changes `StartTimeUnix`, so it is a new series, never a negative delta.
- **Instance expression `$INST`** (also the value of the Instance control):
  `coalesce(nullIf(ResourceAttributes['service.instance.id'],''), nullIf(ResourceAttributes['host.name'],''), nullIf(ResourceAttributes['container.id'],''), '(unnamed)')`.
  Unnamed means "this service has no identifying resource attribute" (lab: only services without metrics worth showing; `currency`, `frontend-proxy`, `email`, `frontend-web`, `image-provider`, `telemetry-docs`).
- Derived rows (`ScopeName = 'spanmetricsconnector'`, and the service-graph rows whose `ServiceName` is empty) are **excluded** from every Metrics-tab query and from instance options. Reason (lab): spanmetrics rows of `accounting` carry another `service.instance.id` (`414aba8b-...`) than the runtime metrics of the same container (`96a924b4-...`), which would add a phantom instance.

### Macros (the SQL below is written with these; the harness that produced the samples expands them verbatim)

| Macro | Expands to |
| --- | --- |
| `$SCOPE` | `ServiceName = {svc:String} $ENVF $INSTF` |
| `$ENVF` | `AND ({env:String} = '' OR ResourceAttributes['deployment.environment.name'] = {env:String})` |
| `$INSTF` | `AND (empty({inst:Array(String)}) OR $INST IN {inst:Array(String)})` |
| `$__timeFilter(TimeUnix)` | `TimeUnix >= {from} AND TimeUnix <= {to}` (Grafana ClickHouse macro) |
| `$__timeInterval(TimeUnix)` | `toStartOfInterval(TimeUnix, INTERVAL {bucket:UInt32} SECOND)` |
| `$TF_LB` | the time filter extended one bucket back (`TimeUnix >= {from} - INTERVAL {bucket} SECOND`), used by rate queries to have a previous point for the first bucket |
| `@K(x)` | series key. Aggregate mode (default): `x`; `Split by instance`: `concat(x, ' / ', $INST)` |
| `@LEVEL(table, where, split, inner, within, across)` | gauge / up-down level, template below |
| `@RATE(table, where, split)` | cumulative monotonic counter -> per-second rate, template below |
| `@HIST(where, split)` | histogram -> per-bucket throughput, average, p50/p95/p99, template below |
| `@HISTT(where, split, err)` | histogram -> one row per `split` over the whole range (tables), template below |

`$KQL` and `filters` are appended by the app to every `WHERE` as ` AND <compiled predicate>`; they are omitted from the printed SQL for readability. Every query always carries `ServiceName` and `MetricName` conditions (both lead the sort key, so a panel reads one service's few metric names, not the table) and a time filter.

**`@LEVEL`** (three aggregation levels: `inner` over the points of one series inside a bucket, `within` over the series that belong to the same instance (memory pools, thread states), `across` over instances):

```sql
SELECT t, k, {across}(v2) AS value FROM (
  SELECT t, k, inst, {within}(v) AS v2 FROM (
    SELECT $__timeInterval(TimeUnix) AS t, {split} AS k, $INST AS inst, cityHash64(MetricName, Attributes) AS sid, {inner}(Value) AS v
    FROM otel.{table}
    WHERE $SCOPE AND $__timeFilter(TimeUnix) AND {where}
    GROUP BY t, k, inst, sid)
  GROUP BY t, k, inst)
GROUP BY t, k ORDER BY k, t
```

**`@RATE`**: per series, the last value of each bucket minus the last value of the previous bucket, divided by the **elapsed seconds between those two points** (not by the bucket length, so a gap or a 300 s bucket stays correct), summed over series. A series that starts inside the window uses baseline `0` at `StartTimeUnix` (cumulative counters start at 0); a series whose first point has no predecessor and started before the look-back is dropped (`no_baseline`); a drop in the value is a counter reset (`c < p`: the point is skipped, never negative). Only `AggregationTemporality = 2`; delta counters use `sum(Value) / elapsed` (rule below, no lab data):

```sql
SELECT t, k, sum(inc / dt) AS per_s FROM (
  SELECT t, k, sid,
         c - p AS inc, greatest(dateDiff('millisecond', pt, tm) / 1000, 1) AS dt
  FROM (
    SELECT t, k, sid, c, tm,
           lagInFrame(c, 1, 0) OVER w AS p,
           lagInFrame(tm, 1, st) OVER w AS pt,
           (lagInFrame(toNullable(c), 1) OVER w IS NULL AND st < {from:DateTime64(3)} - INTERVAL {bucket:UInt32} SECOND) AS no_baseline,
           c < lagInFrame(c, 1, 0) OVER w AS reset
    FROM (
      SELECT $__timeInterval(TimeUnix) AS t, {split} AS k, cityHash64(MetricName, Attributes, StartTimeUnix, $INST) AS sid,
             any(StartTimeUnix) AS st, argMax(Value, TimeUnix) AS c, max(TimeUnix) AS tm
      FROM otel.{table}
      WHERE $SCOPE AND $TF_LB AND AggregationTemporality = 2 AND {where}
      GROUP BY t, k, sid)
    WINDOW w AS (PARTITION BY sid ORDER BY t))
  WHERE NOT no_baseline AND NOT reset AND t >= toStartOfInterval({from:DateTime64(3)}, INTERVAL {bucket:UInt32} SECOND))
GROUP BY t, k ORDER BY k, t
```

**`@HIST`** (same delta logic on `Count`, `Sum` and `BucketCounts`; `pq` is the bucket interpolation, linear inside the bucket, the `+Inf` bucket returns the last finite bound, a quantile inside the first bucket interpolates from `min(0, bound0)`):

```sql
WITH (b, bd, q) -> if(arraySum(b) = 0 OR empty(bd), NULL, arrayMap(i -> if(i > length(bd), bd[length(bd)], (if(i = 1, least(0, bd[1]), bd[i - 1]) + (bd[i] - if(i = 1, least(0, bd[1]), bd[i - 1])) * (q * arraySum(b) - if(i = 1, 0, arrayCumSum(b)[i - 1])) / b[i])), [arrayFirstIndex(x -> x >= q * arraySum(b), arrayCumSum(b))])[1]) AS pq
SELECT t, k, sum(dc / dt) AS per_s, sum(ds / dt) AS sum_per_s, sum(ds) / nullIf(sum(dc), 0) AS avg_v, pq(sumForEach(db), any(bd), 0.5) AS p50, pq(sumForEach(db), any(bd), 0.95) AS p95, pq(sumForEach(db), any(bd), 0.99) AS p99
FROM (
  SELECT t, k, sid, bd,
         c - pc AS dc, s - ps AS ds, arrayMap((x, y) -> x - y, b, pb) AS db, greatest(dateDiff('millisecond', pt, tm) / 1000, 1) AS dt
  FROM (
    SELECT t, k, sid, bd, st, c, s, b, tm,
           lagInFrame(c, 1, toUInt64(0)) OVER w AS pc, lagInFrame(s, 1, toFloat64(0)) OVER w AS ps,
           lagInFrame(b, 1, arrayResize(CAST([], 'Array(UInt64)'), length(b))) OVER w AS pb, lagInFrame(tm, 1, st) OVER w AS pt,
           (lagInFrame(toNullable(c), 1) OVER w IS NULL AND st < {from:DateTime64(3)} - INTERVAL {bucket:UInt32} SECOND) AS no_baseline,
           c < lagInFrame(c, 1, toUInt64(0)) OVER w AS reset
    FROM (
      SELECT $__timeInterval(TimeUnix) AS t, {split} AS k, cityHash64(MetricName, Attributes, StartTimeUnix, $INST) AS sid,
             any(StartTimeUnix) AS st, any(ExplicitBounds) AS bd, argMax(Count, TimeUnix) AS c, argMax(Sum, TimeUnix) AS s,
             argMax(BucketCounts, TimeUnix) AS b, max(TimeUnix) AS tm
      FROM otel.otel_metrics_histogram
      WHERE $SCOPE AND $TF_LB AND AggregationTemporality = 2 AND {where}
      GROUP BY t, k, sid)
    WINDOW w AS (PARTITION BY sid ORDER BY t))
  WHERE NOT no_baseline AND NOT reset AND t >= toStartOfInterval({from:DateTime64(3)}, INTERVAL {bucket:UInt32} SECOND))
GROUP BY t, k, bd ORDER BY k, t
```

**`@HISTT`** is the same inner query grouped by `k` over the whole range, `error_ratio = sumIf(dc, is_err) / sum(dc)`, `per_s = sum(dc) / range seconds`:

```sql
WITH (b, bd, q) -> if(arraySum(b) = 0 OR empty(bd), NULL, arrayMap(i -> if(i > length(bd), bd[length(bd)], (if(i = 1, least(0, bd[1]), bd[i - 1]) + (bd[i] - if(i = 1, least(0, bd[1]), bd[i - 1])) * (q * arraySum(b) - if(i = 1, 0, arrayCumSum(b)[i - 1])) / b[i])), [arrayFirstIndex(x -> x >= q * arraySum(b), arrayCumSum(b))])[1]) AS pq
SELECT k, sum(dc) AS requests, sum(dc) / greatest(dateDiff('second', {from:DateTime64(3)}, {to:DateTime64(3)}), 1) AS per_s,
       sumIf(dc, is_err) / nullIf(sum(dc), 0) AS error_ratio, sum(ds) / nullIf(sum(dc), 0) AS avg_v,
       pq(sumForEach(db), any(bd), 0.5) AS p50, pq(sumForEach(db), any(bd), 0.95) AS p95, pq(sumForEach(db), any(bd), 0.99) AS p99
FROM (
  SELECT t, k, sid, bd, is_err,
         c - pc AS dc, s - ps AS ds, arrayMap((x, y) -> x - y, b, pb) AS db, greatest(dateDiff('millisecond', pt, tm) / 1000, 1) AS dt
  FROM (
    SELECT t, k, sid, bd, is_err, st, c, s, b, tm,
           lagInFrame(c, 1, toUInt64(0)) OVER w AS pc, lagInFrame(s, 1, toFloat64(0)) OVER w AS ps,
           lagInFrame(b, 1, arrayResize(CAST([], 'Array(UInt64)'), length(b))) OVER w AS pb, lagInFrame(tm, 1, st) OVER w AS pt,
           (lagInFrame(toNullable(c), 1) OVER w IS NULL AND st < {from:DateTime64(3)} - INTERVAL {bucket:UInt32} SECOND) AS no_baseline,
           c < lagInFrame(c, 1, toUInt64(0)) OVER w AS reset
    FROM (
      SELECT $__timeInterval(TimeUnix) AS t, {split} AS k, cityHash64(MetricName, Attributes, StartTimeUnix, $INST) AS sid,
             any(StartTimeUnix) AS st, any({err}) AS is_err, any(ExplicitBounds) AS bd, argMax(Count, TimeUnix) AS c, argMax(Sum, TimeUnix) AS s,
             argMax(BucketCounts, TimeUnix) AS b, max(TimeUnix) AS tm
      FROM otel.otel_metrics_histogram
      WHERE $SCOPE AND $TF_LB AND AggregationTemporality = 2 AND {where}
      GROUP BY t, k, sid)
    WINDOW w AS (PARTITION BY sid ORDER BY t))
  WHERE NOT no_baseline AND NOT reset AND t >= toStartOfInterval({from:DateTime64(3)}, INTERVAL {bucket:UInt32} SECOND))
GROUP BY k, bd ORDER BY requests DESC LIMIT 50
```

### Bucket (interval) rule

- Effective bucket = `max(auto bucket, export interval)`. Auto bucket = Observe's rule (about 60 buckets over the range, `interval.ts`); **export interval** = median point spacing of the service's cumulative sums, probe `EXP` (cached per service for the session; default 60 s). Below the export interval a chart would show one point per two or more empty buckets.

```sql
SELECT service, round(quantile(0.5)(dt)) AS export_interval_s, count() AS gaps_sampled FROM (
  SELECT ServiceName AS service, dateDiff('second', lagInFrame(TimeUnix, 1) OVER w, TimeUnix) AS dt
  FROM otel.otel_metrics_sum
  WHERE $SCOPE AND $__timeFilter(TimeUnix) AND ScopeName != 'spanmetricsconnector'
  WINDOW w AS (PARTITION BY MetricName, cityHash64(Attributes, StartTimeUnix) ORDER BY TimeUnix))
WHERE dt > 0 GROUP BY service
```
Result (EXP_cart):
```text
1 rows:
service  export_interval_s  gaps_sampled
cart     60                 611         
```

- A gauge chart with `bucket > export interval` averages the points inside the bucket first (`inner = avg`), so "average" is time-weighted evenly. The Instances table uses the range as one bucket.
- Rate with `bucket = 300`: the rate is between the last point of consecutive buckets (still per elapsed second): the 22:25 bucket below has only one point after the restart gap and is still a correct 60 s rate.

```sql
@RATE(otel_metrics_sum, MetricName = 'go.memory.allocated', @K('allocated'))
```
Result (G03_b300):
```text
4 rows:
t                    k          per_s 
2026-12-15 22:20:00  allocated  219472
2026-12-15 22:25:00  allocated  193855
2026-12-15 22:40:00  allocated  226712
2026-12-15 22:45:00  allocated  114101
```

- **Delta temporality** (not present in the lab, must be supported: SDKs configured with `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=delta` produce it): counter rate = `sum(Value)` per series per bucket divided by the bucket length; histogram deltas are `BucketCounts` / `Count` / `Sum` as they are; a **delta UpDownCounter** has no current value -> its panel shows "This metric is exported with delta temporality; levels cannot be reconstructed." and is listed in `Not emitted`. A panel decides per series from `AggregationTemporality` (it is part of the query, `0` unspecified rows are treated as cumulative).
- **Window edges.** Metrics lag the clock by up to one export interval and a process killed between exports loses up to 60 s: charts end up to 60 s before `to`; this is expected and is not a "no data" state.


---

## APM-MET-04 Dispatch: which dashboard a service gets

**Kibana:** key = `ingestion-sdk-lang` from the agent name (`opentelemetry/<lang>`); the dashboard exists only for java, nodejs, python, go, php; dotnet / cpp / ruby / rust / webjs show a callout.
**We:** dispatch by **evidence in the metrics**, with the SDK language as a label only. Reason: `telemetry.sdk.language` is missing on 2 of 18 lab services and says nothing about whether runtime metrics are enabled (lab: `shipping` is rust, `currency` is cpp, both have no runtime metrics; every `java` service has them).

Probe `DISP` runs once per service per range (3 small reads over the service's metric names, no derived rows). It also drives which sections render.

```sql
SELECT any(lang) AS sdk_language, any(sdk) AS sdk_name,
       arrayFilter(x -> x != '', [if(countIf(startsWith(MetricName, 'jvm.')) > 0, 'java', ''),
                                  if(countIf(startsWith(MetricName, 'dotnet.')) > 0, 'dotnet', ''),
                                  if(countIf(MetricName = 'go.goroutine.count') > 0, 'go', ''),
                                  if(countIf(startsWith(MetricName, 'v8js.') OR startsWith(MetricName, 'nodejs.')) > 0, 'nodejs', ''),
                                  if(countIf(startsWith(MetricName, 'cpython.') OR startsWith(MetricName, 'process.runtime.cpython.')) > 0, 'python', '')]) AS runtimes,
       uniqExact(MetricName) AS metric_names,
       countIf(MetricName IN ('http.server.request.duration', 'http.server.duration')) > 0 AS has_http_server,
       countIf(MetricName IN ('rpc.server.call.duration', 'rpc.server.duration')) > 0 AS has_rpc_server,
       countIf(MetricName IN ('http.client.request.duration', 'http.client.duration', 'rpc.client.call.duration', 'rpc.client.duration')) > 0 AS has_client,
       countIf(startsWith(MetricName, 'db.')) > 0 AS has_db,
       countIf(startsWith(MetricName, 'kafka.')) > 0 AS has_kafka
FROM (
  SELECT ResourceAttributes['telemetry.sdk.language'] AS lang, ResourceAttributes['telemetry.sdk.name'] AS sdk, MetricName
  FROM otel.otel_metrics_gauge WHERE $SCOPE AND $__timeFilter(TimeUnix)
  UNION ALL SELECT ResourceAttributes['telemetry.sdk.language'], ResourceAttributes['telemetry.sdk.name'], MetricName
  FROM otel.otel_metrics_sum WHERE $SCOPE AND $__timeFilter(TimeUnix) AND ScopeName != 'spanmetricsconnector'
  UNION ALL SELECT ResourceAttributes['telemetry.sdk.language'], ResourceAttributes['telemetry.sdk.name'], MetricName
  FROM otel.otel_metrics_histogram WHERE $SCOPE AND $__timeFilter(TimeUnix) AND ScopeName != 'spanmetricsconnector')
```

Result for the lab (one row per service, columns `sdk_language, sdk_name, runtimes, metric_names, has_http_server, has_rpc_server, has_client, has_db, has_kafka`):

| Service | sdk_language | runtimes | metric names | http srv | rpc srv | client | db | kafka |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| kafka | java | `['java']` | 41 | 0 | 0 | 0 | 0 | 1 |
| cart | dotnet | `['dotnet']` | 40 | 1 | 0 | 0 | 0 | 0 |
| accounting | dotnet | `['dotnet']` | 39 | 0 | 0 | 1 | 1 | 0 |
| checkout | go | `['go']` | 39 | 0 | 1 | 1 | 0 | 0 |
| product-catalog | go | `['go']` | 34 | 0 | 1 | 0 | 1 | 0 |
| frontend | nodejs | `['nodejs']` | 17 | 1 | 0 | 1 | 0 | 0 |
| load-generator | python | `['python']` | 50 | 0 | 0 | 1 | 0 | 0 |
| shipping | rust | `[]` | 5 | 1 | 0 | 0 | 0 | 0 |
| currency | cpp | `[]` | 1 | 0 | 0 | 0 | 0 | 0 |
| frontend-web | (none) | `[]` | 0 | 0 | 0 | 0 | 0 | 0 |

Rules:
1. `runtimes` is evidence-based: `jvm.*` -> java, `dotnet.*` -> dotnet, `go.goroutine.count` -> go (the `go.*` prefix alone also matches business metrics such as `go.config.*` on non-Go services, so the sentinel metric is used), `v8js.*` or `nodejs.*` -> nodejs, `cpython.*` or `process.runtime.cpython.*` -> python.
2. One runtime -> that dashboard. Several (a service name reused by two stacks, or a JVM service with a Python sidecar sharing the name) -> segmented control `Java | Python` above the Runtime section (first = the one with more metric names); `dash` selects. Empty -> **generic** dashboard (APM-MET-12).
3. Languages with a published OTel runtime-metrics set but no lab data (PHP `php.*`, Ruby, Rust, C++) get no dashboard now; they land on the generic page whose catalog (APM-MET-17) already lists their metrics, and custom panels cover them. A PHP dashboard (Kibana has one: OPcache, GC, memory) is a later addition keyed on `php.memory.usage`; open question O-6.
4. Sections: Requests if `has_http_server OR has_rpc_server OR has_client`; Database if `has_db`; Messaging if `has_kafka` (broker/consumer metrics) ; SDK health if any `otel.sdk.*` name exists.
5. Language label for the badge: `process.runtime.name` + `version` from resource attributes when present, else the `sdk_language` capitalised, else nothing.

---

## APM-MET-05 Instance selector and "Split by instance"

**Kibana:** `Node name` options list: `Any`, an `Exists` item and one item per `service.node.name` with a document count ("Appears in N documents"); picking filters all panels; state not in URL.
**We:** `Instance` multi-select, same position and look as Observe's filter pills (a combobox with checkboxes). Options come from `INST`:

```sql
SELECT inst AS value, key AS source_key, count() AS points, max(TimeUnix) AS last_seen, any(host) AS host
FROM (
  SELECT $INST AS inst,
         multiIf(ResourceAttributes['service.instance.id'] != '', 'service.instance.id', ResourceAttributes['host.name'] != '', 'host.name',
                 ResourceAttributes['container.id'] != '', 'container.id', '') AS key,
         ResourceAttributes['host.name'] AS host, TimeUnix
  FROM otel.otel_metrics_gauge WHERE $SCOPE AND $__timeFilter(TimeUnix)
  UNION ALL
  SELECT $INST, multiIf(ResourceAttributes['service.instance.id'] != '', 'service.instance.id', ResourceAttributes['host.name'] != '', 'host.name',
                 ResourceAttributes['container.id'] != '', 'container.id', ''), ResourceAttributes['host.name'], TimeUnix
  FROM otel.otel_metrics_sum WHERE $SCOPE AND $__timeFilter(TimeUnix) AND ScopeName != 'spanmetricsconnector'
  UNION ALL
  SELECT $INST, multiIf(ResourceAttributes['service.instance.id'] != '', 'service.instance.id', ResourceAttributes['host.name'] != '', 'host.name',
                 ResourceAttributes['container.id'] != '', 'container.id', ''), ResourceAttributes['host.name'], TimeUnix
  FROM otel.otel_metrics_histogram WHERE $SCOPE AND $__timeFilter(TimeUnix) AND ScopeName != 'spanmetricsconnector')
GROUP BY inst, key ORDER BY points DESC LIMIT 50
```
Result (INST_payment):
```text
4 rows:
value                                 source_key           points  last_seen            host        
217d1b6e-9a4a-4399-9ea0-7d93af66da59  service.instance.id  376     2026-12-15 22:25:44  65b653e8217f
face7589-c7c5-4f47-84eb-d37822b33bd1  service.instance.id  370     2026-12-15 22:45:42  65b653e8217f
ea78e92c-c4d9-4788-b2de-21edb202f5a2  service.instance.id  335     2026-12-15 22:45:45  65b653e8217f
5777ff93-82f9-463b-a5cb-f19af280fb52  service.instance.id  335     2026-12-15 22:25:45  65b653e8217f
```

- **Label** = the coalesced instance value; shown as `ea78e92c...` (first 8 + `...`) with the full value in the tooltip; a grey chip shows the source attribute (`service.instance.id`, `host.name`, `container.id`) so the user knows what the id means; second line `host 65b653e8217f · 335 points · last seen 22:45`. Search box filters by label/host. `Exists`-like entry is not needed (the unnamed bucket is its own option `(unnamed)`).
- **Ended instances.** An instance whose last point is more than 3 export intervals older than the newest point of the service in range is marked `ended` (muted). Lab: `payment` shows **4 instances**: two live Node processes in the same container (`ea78e92c`, `face7589`, both host `65b653e8217f`: a Node cluster/worker pair) and the two processes of before the 22:41 restart, which ended at 22:25. Containers keep their `host.name` across a restart, services that set `service.instance.id` get a new id (lab, checked on kafka, fraud-detection, cart, accounting, checkout, payment and load-generator), so a restart is visible as an ended + a new instance; services identified only by `host.name` / `container.id` do not show restarts as separate instances (lab `product-catalog`: one option, source `host.name`).

```sql
SELECT inst AS value, key AS source_key, count() AS points, max(TimeUnix) AS last_seen, any(host) AS host
FROM (
  SELECT $INST AS inst,
         multiIf(ResourceAttributes['service.instance.id'] != '', 'service.instance.id', ResourceAttributes['host.name'] != '', 'host.name',
                 ResourceAttributes['container.id'] != '', 'container.id', '') AS key,
         ResourceAttributes['host.name'] AS host, TimeUnix
  FROM otel.otel_metrics_gauge WHERE $SCOPE AND $__timeFilter(TimeUnix)
  UNION ALL
  SELECT $INST, multiIf(ResourceAttributes['service.instance.id'] != '', 'service.instance.id', ResourceAttributes['host.name'] != '', 'host.name',
                 ResourceAttributes['container.id'] != '', 'container.id', ''), ResourceAttributes['host.name'], TimeUnix
  FROM otel.otel_metrics_sum WHERE $SCOPE AND $__timeFilter(TimeUnix) AND ScopeName != 'spanmetricsconnector'
  UNION ALL
  SELECT $INST, multiIf(ResourceAttributes['service.instance.id'] != '', 'service.instance.id', ResourceAttributes['host.name'] != '', 'host.name',
                 ResourceAttributes['container.id'] != '', 'container.id', ''), ResourceAttributes['host.name'], TimeUnix
  FROM otel.otel_metrics_histogram WHERE $SCOPE AND $__timeFilter(TimeUnix) AND ScopeName != 'spanmetricsconnector')
GROUP BY inst, key ORDER BY points DESC LIMIT 50
```
Result (INST_product-catalog):
```text
1 rows:
value         source_key  points  last_seen            host        
bf582873270c  host.name   506     2026-12-15 22:45:40  bf582873270c
```

- **Default**: nothing selected = all instances in range. Selection is a filter `$INST IN {inst}` in every query (macro `$INSTF`) and in the Instances table; the table keeps showing all instances with the selected ones highlighted (so the user can add/remove) - the table is the only element that ignores `inst`.
- **Aggregate vs split** (`Split by instance` switch, URL `split=inst`): aggregate (default) draws one series per statistic; levels use `avg` across instances, rates use `sum`, ratios/utilization `avg`. Split draws one series per `statistic / instance`. Sample, `payment` (Node event loop utilization) over the post-restart window, three renderings of one query:

Aggregate (two live instances averaged):
```text
4 rows:
t                    k                       value   
2026-12-15 22:42:00  event loop utilization  0.003678
2026-12-15 22:43:00  event loop utilization  0.003008
2026-12-15 22:44:00  event loop utilization  0.002436
2026-12-15 22:45:00  event loop utilization  0.002008
```

Split (`@K` expands to `concat(x, ' / ', $INST)`; ended instances have no points in this window):
```text
8 rows, first 4:
t                    k              value   
2026-12-15 22:42:00  event loop u…  0.003606
2026-12-15 22:43:00  event loop u…  0.002866
2026-12-15 22:44:00  event loop u…  0.002275
2026-12-15 22:45:00  event loop u…  0.001911
```

One instance selected (`inst=face7589...`):
```text
4 rows:
t                    k                       value   
2026-12-15 22:42:00  event loop utilization  0.003751
2026-12-15 22:43:00  event loop utilization  0.003151
2026-12-15 22:44:00  event loop utilization  0.002597
2026-12-15 22:45:00  event loop utilization  0.002105
```

- **Cap**: split mode draws at most 10 instances (the 10 with most points in range, chosen by the `INST` result; the app passes them as `{inst}` when the user selected none) and says `Showing 10 of 37 instances. Select instances to narrow.` in the panel footer.
- **Not in Kibana**: restart detection ("ended" chip), the source chip, the URL key, the table-driven selection.
- **Cost**: `INST` unions the three tables for one service (sort key prefix), about 1k-10k rows per 15 min per service; it runs once per range change and is cached with the probe.

---

## APM-MET-06 Panel anatomy, rendering and states

**Renderer.** Every chart is a Grafana `timeseries`, `table` or `stat` panel rendered with `PanelRenderer` from `@grafana/runtime` through Observe's `LensChart` adapter pattern (no custom canvas: Visualize draws custom XY only to get click-to-filter, which this tab does not need). A panel is `{ id, title, description, type, unit, decimals, queries: [{sql, format: 'time_series' | 'table'}], options, fieldConfig }`.

**Data shaping.** Time-series SQL returns long rows `(t DateTime, k String, value Float64)` (rates/histograms add columns, see below). The app converts each result to a data frame and applies Grafana's `partitionByValues` (field `k`) so each `k` becomes one series named by `k`; `value` columns beyond the first become extra queries' series (`avg`/`p95`/`p99` of `@HIST` are three series per `k`, named `<k> avg`, `<k> p95`, `<k> p99`, or just `avg`/`p95`/`p99` when `k` is a constant). NULL values stay NULL (gaps).

**Series rules** (all time-series panels):
- Gaps: `custom.insertNulls = 1.5 x bucket` and `spanNulls = false`: a restart gap or a missing export draws a break (lab: 22:26-22:40), never a bridge.
- At most 10 series; extra series are dropped from the plot and counted in the footer (`+3 more`); stacked area panels group the remainder into `Other` (additive quantities only: memory pools, thread states, rate by status class).
- Colours: Observe's stable per-value colour (FNV-1a hash into the 10-colour palette, `seriesColors.ts`), so `Heap` is the same colour in Visualize and here.
- Legend: `table`, bottom, columns `Mean`, `Max`, `Last *`, shown when there are 2-8 series; `list` for 9-10; hidden for one series. Tooltip: `multi` sorted descending. Y axis: unit-aware, min 0 for levels and rates, `0..1` fixed max for percentunit panels only when the data stays within it (CPU utilization can exceed 1 on multi-core JVM process metrics: no fixed max).
- Units (OTel `MetricUnit` -> Grafana): `By` -> `bytes` (IEC, like Observe's Bytes (1024)), `s` -> `s`, `ms` -> `ms`, `1` on a name ending `utilization` -> `percentunit`, `{thread}`/`{class}`/`{goroutine}` -> `short`, `%` -> `percent`, rates add `/s` (`reqps` for requests, `binBps` for bytes, `ops`/`cps` for counts, `short` + "/s" in the title for the rest). Thousands separators, no abbreviation (Observe rule `LENS-XY-01`).
- Panel title = what is drawn, with the unit in the axis, not the OTel metric name; the **info icon** lists the exact metric names, table, kind (gauge / up-down / counter / histogram), unit and how it is computed ("rate of cumulative counter"), so a developer can find them in the metric catalog.

**Panel menu** (Grafana panel chrome, ordered): `View` (full height, URL `view=<id>`), `Inspect` (Grafana inspector: Data, Stats, JSON, **Query** shows the expanded SQL), `Edit in Visualize` (APM-MET-18), `Explore points in Discover` (only when the admin has a data view on the metric table; it passes `MetricName` + service filters; absent otherwise), `Copy link`.

**States** (each is one of Observe's standard panel bodies):

| State | Trigger | Body |
| --- | --- | --- |
| Loading | query in flight | spinner + skeleton axes; the panel keeps its last data greyed while refreshing |
| No data in range | query returned 0 rows, metric exists in the last 72 h | "No data for `jvm.thread.count` in this range." + actions `Zoom out to 24 h`, `Clear search` (when `q`/`filters` active), `Clear instance` (when `inst` active) |
| Not emitted | metric not found at all in the 72 h retention (probe `M01` has no row) | panel is **not drawn**; its name goes to the footer list `Not emitted by this service (N)` with the metric names (Kibana: red badge) |
| Unsupported | delta UpDownCounter / exponential histogram without conversion | "This metric is exported as <x>; this panel supports <y>." and listed in the footer |
| Error | ClickHouse error or timeout (10 s per panel, `max_execution_time = 10`) | message from the server, `Retry`, `Copy SQL`; other panels unaffected |
| Partial | some series have fewer points | footer note, e.g. `1 instance reports every 5 min` |
| Estimated | a histogram quantile fell in the first or last bucket | the value is marked with `~` in the tooltip and legend: "<= 5 ms" for the first bucket (the value is only known to be below the first bound), ">= 10 s" for the last |

**Rule: no panel invents data.** A ratio whose denominator is missing is NULL (never 0): `avgOrNull`, `nullIf(x, 0)` appear in every SQL here for that reason (a plain `avgIf` over no rows returned `nan` in the lab).

**Performance budget.** One tab view fires about 12-20 queries (runtime 8-12, requests 2-4, others 0-3); each touches only the service's metric names; lab timings from `system.query_log` (25 min of data, ~7-20 k rows read per query): `@LEVEL` avg 18 ms / max 66 ms (75 runs), `@RATE` 21 / 80 ms (36), `@HIST` 40 / 104 ms (34), probe `DISP` 31 / 48 ms, peak memory 13 MB. Budget for production: panel p95 < 1.5 s at 7 d of data per service; if a panel exceeds 3 s the Inspect Stats tab shows `rows_read`. If the window exceeds 24 h the app raises `interval` so a panel never returns more than 300 buckets x 10 series.


---

## APM-MET-07 JVM dashboard

**Services in the lab:** `ad`, `fraud-detection`, `kafka`, `recommendation` (OpenTelemetry Java agent, scope `io.opentelemetry.runtime-telemetry-java*`, stable `jvm.*` names, Serial GC). **Kibana:** `otel_native-otel_other-java` ("JVM-Dashboard - otel-native"): overview table, CPU, absolute memory, relative memory by pool, pool table, threads, loaded classes.

**Emitted (lab):** gauge `jvm.cpu.recent_utilization` (1); up-down sums `jvm.memory.{used,committed,limit,used_after_last_gc}` (By; attrs `jvm.memory.type` = `heap`/`non_heap`, `jvm.memory.pool.name`), `jvm.thread.count` ({thread}; `jvm.thread.state`, `jvm.thread.daemon`), `jvm.class.count`, `jvm.cpu.count`; counters `jvm.cpu.time` (s), `jvm.class.loaded/unloaded`; histogram `jvm.gc.duration` (s; attrs `jvm.gc.name` `Copy`/`MarkSweepCompact`, `jvm.gc.action`; bounds `[0.01, 0.1, 1, 10]`). **Not emitted:** `jvm.system.cpu.utilization` (Kibana's "System average/max" series), `jvm.buffer.*`.

| Id | Panel | Type, size | Metrics (table, kind) | Unit | Kibana |
| --- | --- | --- | --- | --- | --- |
| J01 | JVM instances | table 24x10 | cpu (gauge), memory/threads (up-down) | mixed | "JVM (Top 10)" table, kept (no top-10 cap: all instances, 100 max) |
| J02 | CPU utilization (process) | line 12x8 | `jvm.cpu.recent_utilization` | percentunit | CPU chart (without the missing system series) |
| J11 | CPU time (cores used) | line 12x8 | `jvm.cpu.time` rate | `cores` (short) | new |
| J03 | Heap memory | line | `jvm.memory.{used,committed,limit}` heap | bytes | "Limit & Committed & Used" |
| J04 | Non-heap memory | line | same, non_heap | bytes | same panel for non-heap |
| J05 | Heap usage by pool | line | used / limit per pool | percentunit | "Memory usage" relative by pool |
| J06 | Memory pools | table 24x8 | used, limit, committed, after-GC | bytes, % | "Heap Memory Region Statistics" |
| J07 | Threads by state | stacked area | `jvm.thread.count` | short | "Thread Count" |
| J08 | Loaded classes | line | `jvm.class.count` | short | "Loaded Classes" |
| J09 | Garbage collections / min | line by `jvm.gc.name` | `jvm.gc.duration` Count rate x 60 | `short` per min | new (classic chart) |
| J12 | Time in GC | line by `jvm.gc.name` | `jvm.gc.duration` Sum rate | percentunit (s/s) | new |
| J10 | Heap after last GC | line | `jvm.memory.used_after_last_gc` heap | bytes | column of the pool table; promoted to a chart (leak signal) |

Order on the page: J01; J02 J11; J03 J04; J05 J06; J07 J08; J09 J12; J10.

### J01 JVM instances (table)

Columns: `Instance` (label + chip, click toggles the Instance filter), `Host` (`host.name`), `CPU avg` (percentunit), `Heap used %` (heap used / heap limit), `Heap used` (bytes), `Non-heap used` (bytes), `Threads max`, `Last seen`. Sort `Last seen` desc; ended instances muted. Kibana: same columns minus `Last seen` plus `Host name` first. Row actions: Filter for / Filter out / Copy (Observe cell actions). Heap % is NULL when the instance reports no limit (shown `-`).

Fixes vs the Kibana contract (lab-measured): `avgIf` returned `nan` for missing series (use `avgIfOrNull`); thread counts are split per `state`/`daemon` series, so an instance's total is the **sum** of its series (kafka 106 = runnable 23 + timed_waiting 63 + waiting 20), not `max`.

```sql
SELECT inst, any(host) AS host, avgOrNull(cpu) AS cpu, avgOrNull(hu / nullIf(hl, 0)) AS heap_pct, avgOrNull(hu) AS heap_used,
       avgOrNull(ou) AS non_heap_used, max(thr) AS threads_max, max(t) AS last_seen
FROM (
  SELECT t, inst, host,
         sumIf(v, MetricName = 'jvm.memory.used' AND mtype = 'heap') AS hu,
         sumIf(v, MetricName = 'jvm.memory.used' AND mtype = 'non_heap') AS ou,
         sumIf(v, MetricName = 'jvm.memory.limit' AND mtype = 'heap') AS hl,
         sumIf(v, MetricName = 'jvm.thread.count') AS thr,
         avgIf(v, MetricName = 'jvm.cpu.recent_utilization') AS cpu
  FROM (
    SELECT $__timeInterval(TimeUnix) AS t, $INST AS inst, ResourceAttributes['host.name'] AS host, MetricName, Attributes['jvm.memory.type'] AS mtype,
           cityHash64(MetricName, Attributes) AS sid, avg(Value) AS v
    FROM (SELECT ServiceName, TimeUnix, ResourceAttributes, MetricName, Attributes, Value FROM otel.otel_metrics_gauge
          UNION ALL
          SELECT ServiceName, TimeUnix, ResourceAttributes, MetricName, Attributes, Value FROM otel.otel_metrics_sum)
    WHERE $SCOPE AND $__timeFilter(TimeUnix)
      AND MetricName IN ('jvm.cpu.recent_utilization', 'jvm.memory.used', 'jvm.memory.limit', 'jvm.thread.count')
    GROUP BY t, inst, host, MetricName, mtype, sid)
  GROUP BY t, inst, host)
GROUP BY inst ORDER BY last_seen DESC LIMIT 100
```
Result (J01):
```text
2 rows:
inst                                  host          cpu       heap_pct  heap_used  non_heap_used  threads_max  last_seen          
b5d9087b-1ee0-40ee-a818-383ddcf4221d  30c5d8aa5dec  0.001556  0.6376    258536890  98751870       106          2026-12-15 22:45:00
d5201b02-dcaa-4057-b9c9-77529f21fa86  30c5d8aa5dec  0.001534  0.6187    250884271  100107155      107          2026-12-15 22:25:00
```

Restart evidence: `kafka` shows two rows, the pre-restart process `d5201b02...` (last seen 22:25) and `b5d9087b...`, on the same host `30c5d8aa5dec`.

### J02 CPU utilization, J11 CPU time

`jvm.cpu.recent_utilization` is the recent CPU load of the JVM process as a 0..1 ratio of all CPUs (lab: 0.0004-0.003, shown as 0.13 %). One point per export, so avg = max; with a longer bucket the series is the avg of the points in it and the legend's `Max` column shows the peak (Kibana drew avg and max as separate lines; we use the legend calc, one line per instance). `jvm.cpu.time` (cumulative seconds of CPU) as a rate gives cores in use, comparable across JVMs.

```sql
@LEVEL(otel_metrics_gauge, MetricName = 'jvm.cpu.recent_utilization', @K('process CPU'), avg, avg, avg)
```
Result (J02):
```text
10 rows, first 3:
t                    k            value   
2026-12-15 22:20:00  process CPU  0       
2026-12-15 22:21:00  process CPU  0.00263 
2026-12-15 22:22:00  process CPU  0.002218
```

```sql
@RATE(otel_metrics_sum, MetricName = 'jvm.cpu.time', @K('CPU cores used'))
```
Result (J11):
```text
10 rows, first 4:
t                    k               per_s  
2026-12-15 22:20:00  CPU cores used  0.3882 
2026-12-15 22:21:00  CPU cores used  0.0525 
2026-12-15 22:22:00  CPU cores used  0.04433
2026-12-15 22:23:00  CPU cores used  0.031  
```

### J03 Heap memory, J04 Non-heap memory

One query per panel; series `used`, `committed`, `limit` (the three metrics in one `IN`, `k` from the name). Pools of the same instance are **summed** (`within = sum`), instances averaged. `limit` is drawn as a dashed line; a series absent for the type is simply not drawn (lab non-heap: `Metaspace` has no limit, so non-heap `limit` is the sum of the other pools only and the panel says nothing about it; the info text states "limit excludes pools that report none"). Stack: none (overlapping lines).

```sql
@LEVEL(otel_metrics_sum, MetricName IN ('jvm.memory.used','jvm.memory.committed','jvm.memory.limit') AND Attributes['jvm.memory.type'] = 'heap', @K(replaceOne(MetricName, 'jvm.memory.', '')), avg, sum, avg)
```
Result (J03):
```text
30 rows, first 4:
t                    k          value    
2026-12-15 22:20:00  committed  405471232
2026-12-15 22:21:00  committed  405471232
2026-12-15 22:22:00  committed  405471232
2026-12-15 22:23:00  committed  405471232
```

```sql
@LEVEL(otel_metrics_sum, MetricName IN ('jvm.memory.used','jvm.memory.committed','jvm.memory.limit') AND Attributes['jvm.memory.type'] = 'non_heap', @K(replaceOne(MetricName, 'jvm.memory.', '')), avg, sum, avg)
```
Result (J04):
```text
30 rows, first 3:
t                    k          value    
2026-12-15 22:20:00  committed  94306304 
2026-12-15 22:21:00  committed  99549184 
2026-12-15 22:22:00  committed  103546880
```

### J05 Heap usage by pool, J06 Memory pools

J05: per bucket, per pool `used / limit` of the heap pools, averaged over instances; at most 3 heap pools here (`Eden Space`, `Survivor Space`, `Tenured Gen` for Serial GC; `G1 Eden Space`... under G1; the pool list is data-driven, Kibana's `G1 Old Gen` is only an example). Y axis percentunit 0-1.

```sql
SELECT t, pool AS k, avg(used / nullIf(lim, 0)) AS value FROM (
  SELECT $__timeInterval(TimeUnix) AS t, Attributes['jvm.memory.pool.name'] AS pool, $INST AS inst,
         avgIfOrNull(Value, MetricName = 'jvm.memory.used') AS used, avgIfOrNull(Value, MetricName = 'jvm.memory.limit') AS lim
  FROM otel.otel_metrics_sum
  WHERE $SCOPE AND $__timeFilter(TimeUnix) AND MetricName IN ('jvm.memory.used', 'jvm.memory.limit') AND Attributes['jvm.memory.type'] = 'heap'
  GROUP BY t, pool, inst)
GROUP BY t, pool ORDER BY pool, t
```
Result (J05):
```text
30 rows, first 4:
t                    k           value 
2026-12-15 22:20:00  Eden Space  0.3491
2026-12-15 22:21:00  Eden Space  0.6515
2026-12-15 22:22:00  Eden Space  0.9016
2026-12-15 22:23:00  Eden Space  0.1305
```

J06: one row per pool over the **range**: `Limit`, `Used (avg)`, `Used %`, `Max after GC`, `Max after GC %`, `Committed (avg)`, `Committed (max)`; heap pools first, then non-heap. A pool with no limit shows `-` in both `%` columns (Metaspace). Pool names contain single quotes in some JVMs (`CodeHeap 'non-nmethods'`): they travel as values of a parameterised filter, never concatenated into SQL. Pool names differ per service (`ad` runs a JDK with `CodeCache`, the others with `CodeHeap` segments); the table is data-driven.

```sql
SELECT pool, anyLast(type) AS type, avgOrNull(lim) AS limit_b, avgOrNull(used) AS used_b, avgOrNull(used) / nullIf(avgOrNull(lim), 0) AS used_pct,
       maxOrNull(after_gc) AS max_after_gc, maxOrNull(after_gc) / nullIf(avgOrNull(lim), 0) AS after_gc_pct, avgOrNull(committed) AS committed_avg, maxOrNull(committed) AS committed_max
FROM (
  SELECT $__timeInterval(TimeUnix) AS t, Attributes['jvm.memory.pool.name'] AS pool, Attributes['jvm.memory.type'] AS type, $INST AS inst,
         avgIfOrNull(Value, MetricName = 'jvm.memory.limit') AS lim, avgIfOrNull(Value, MetricName = 'jvm.memory.used') AS used,
         avgIfOrNull(Value, MetricName = 'jvm.memory.used_after_last_gc') AS after_gc, avgIfOrNull(Value, MetricName = 'jvm.memory.committed') AS committed
  FROM otel.otel_metrics_sum
  WHERE $SCOPE AND $__timeFilter(TimeUnix) AND MetricName IN ('jvm.memory.limit', 'jvm.memory.used', 'jvm.memory.used_after_last_gc', 'jvm.memory.committed')
  GROUP BY t, pool, type, inst)
GROUP BY pool ORDER BY type DESC, pool
```
Result (J06):
```text
6 rows:
pool                    type      limit_b     used_b      used_pct  max_after_gc  after_gc_pct  committed_avg  committed_max
CodeCache               non_heap  50331648    11585433.6  0.2302    NULL          NULL          11612979.2     12648448     
Compressed Class Space  non_heap  1073741824  6458093.6   0.006015  NULL          NULL          6730547.2      6750208      
Metaspace               non_heap  NULL        58172137.6  NULL      NULL          NULL          58720256       58851328     
Eden Space              heap      35782656    5551783.2   0.1552    0             0             18219008       18284544     
Survivor Space          heap      4456448     1211241.6   0.2718    1730312       0.3883        2228224        2228224      
Tenured Gen             heap      89522176    38458296.8  0.4296    27220704      0.3041        45266944       45371392     
```

### J07 Threads, J08 Loaded classes

J07 stacked area by `jvm.thread.state`; daemon/non-daemon series are summed per state (`within = sum`). In the lab kafka has runnable 23 / timed_waiting 63 / waiting 20; `blocked` appears only when a thread is blocked. J08 `jvm.class.count` (currently loaded; empty in Kibana's ES fixture, present here).

```sql
@LEVEL(otel_metrics_sum, MetricName = 'jvm.thread.count', @K(Attributes['jvm.thread.state']), avg, sum, avg)
```
Result (J07):
```text
30 rows, first 3:
t                    k         value
2026-12-15 22:20:00  runnable  23   
2026-12-15 22:21:00  runnable  23   
2026-12-15 22:22:00  runnable  23   
```

```sql
@LEVEL(otel_metrics_sum, MetricName = 'jvm.class.count', @K('loaded classes'), avg, sum, avg)
```
Result (J08):
```text
10 rows, first 3:
t                    k               value
2026-12-15 22:20:00  loaded classes  13115
2026-12-15 22:21:00  loaded classes  13604
2026-12-15 22:22:00  loaded classes  13624
```

### J09 Garbage collections per minute, J12 Time in GC, J10 Heap after last GC

J09/J12 read the same query (`@HIST` on `jvm.gc.duration`, series per `jvm.gc.name`): J09 plots `per_s x 60`, J12 plots `sum_per_s` (seconds of GC per second = share of wall time, percentunit). A series whose first point is the whole history since process start (startup GCs) lands in the first bucket (baseline 0 at `StartTimeUnix`): `ad` shows 14 collections/min in its first minute then 0. The histogram bounds are `[0.01, 0.1, 1, 10]` s, too coarse for GC pause percentiles: panels show only count and total time (the sample's p95 column of 9.5 ms is the interpolated upper edge of the first bucket, not a measurement) and the p50/p95/p99 columns are not plotted for this metric (rule: do not plot a quantile when fewer than 5 bounds exist). J10 shows the heap live set after the last collection; a rising floor is a leak.

```sql
@HIST(MetricName = 'jvm.gc.duration', @K(Attributes['jvm.gc.name']))
```
Result (J09):
```text
20 rows, first 4:
t                    k     per_s   sum_per_s  avg_v     p50    p95     p99   
2026-12-15 22:21:00  Copy  0.2409  0.000826   0.003429  0.005  0.0095  0.0099
2026-12-15 22:22:00  Copy  0       0          NULL      NULL   NULL    NULL  
2026-12-15 22:23:00  Copy  0       0          NULL      NULL   NULL    NULL  
2026-12-15 22:24:00  Copy  0       0          NULL      NULL   NULL    NULL  
```

```sql
@LEVEL(otel_metrics_sum, MetricName = 'jvm.memory.used_after_last_gc' AND Attributes['jvm.memory.type'] = 'heap', @K('heap after last GC'), avg, sum, avg)
```
Result (J10):
```text
10 rows, first 3:
t                    k                   value   
2026-12-15 22:20:00  heap after last GC  63714976
2026-12-15 22:21:00  heap after last GC  63714976
2026-12-15 22:22:00  heap after last GC  63714976
```

**Edge cases (JVM):** (a) `jvm.memory.limit` can be `-1` on some JVMs (unbounded): treat `limit <= 0` as missing. (b) JVMs with G1 report `G1 Eden Space / G1 Old Gen / G1 Survivor Space`; ZGC/Shenandoah different names: never hard-code pools. (c) Two JVMs behind one `service.name` with different GCs have different pool names: the pool table lists the union, per-instance filter narrows. (d) `jvm.memory.used_after_last_gc` is empty until the first GC of that pool (Eden after-GC = 0 in the lab).

---

## APM-MET-08 .NET dashboard (new, no Kibana equivalent)

**Services in the lab:** `accounting`, `cart` (OpenTelemetry .NET, scope `System.Runtime` + `OpenTelemetry.Instrumentation.Process`). **Kibana:** `otel_native-otel_other-dotnet` does **not exist** (callout "not available"; only a `classic_apm` template with legacy names `process.runtime.dotnet.*`). The legacy names are **absent in the lab**; semantic-convention names are used (all `otel_metrics_sum`, cumulative):

| Concept | Metric | Unit | Kind | Attributes |
| --- | --- | --- | --- | --- |
| Working set | `dotnet.process.memory.working_set` (also `process.memory.usage`, same value) | By | up-down | - |
| Virtual memory | `process.memory.virtual` | By | up-down | - |
| CPU time | `dotnet.process.cpu.time` (also `process.cpu.time`) | s | counter | `cpu.mode` user/system |
| Available CPUs | `dotnet.process.cpu.count` | {cpu} | up-down | - |
| GC collections | `dotnet.gc.collections` | {collection} | counter | `gc.heap.generation` gen0/gen1/gen2 |
| Heap size after last GC | `dotnet.gc.last_collection.heap.size` (+ `.fragmentation.size`) | By | up-down | gen0/gen1/gen2/loh/poh |
| GC committed | `dotnet.gc.last_collection.memory.committed_size` | By | up-down | - |
| GC pause | `dotnet.gc.pause.time` | s | counter | - |
| Allocated bytes | `dotnet.gc.heap.total_allocated` | By | counter | - |
| Thread pool | `dotnet.thread_pool.thread.count`, `.queue.length`, `.work_item.count` | {thread}, {work_item} | up-down, up-down, counter | - |
| Process threads | `process.thread.count` | {thread} | up-down | - |
| Exceptions | `dotnet.exceptions` | {exception} | counter | `error.type` |
| JIT, locks | `dotnet.jit.compiled_methods`, `dotnet.jit.compilation.time`, `dotnet.monitor.lock_contentions`, `dotnet.timer.count`, `dotnet.assembly.count` | | counters / up-down | - |
| Kestrel (cart) | `kestrel.active_connections`, `kestrel.queued_connections`, `kestrel.queued_requests`, `http.server.active_requests` | | up-down | transport, address |

Note `dotnet.gc.last_collection.heap.size` is the size **at the last collection**, not the live heap (semantic conventions): panel title says "after last GC".

| Id | Panel | Type | Unit |
| --- | --- | --- | --- |
| N01 | .NET instances | table | mixed |
| N02 | Memory | line: working set, virtual, GC committed | bytes |
| N03 | CPU (cores used) | line by `cpu.mode`, `available CPUs` dashed | short (cores) |
| N04 | GC collections / min | stacked bars by generation | per min |
| N05 | Heap size after last GC | stacked area by generation (gen0..poh) | bytes |
| N06 | Time paused by GC | line | percentunit (s/s) |
| N07 | Allocation rate | line | binBps |
| N08 | Threads and queue | line: pool threads, process threads, queue length | short |
| N09 | Exceptions / s | stacked by `error.type`, top 10 + Other | ops |
| N10 | Runtime activity / s | line: work items, lock contentions, JIT methods | ops |
| N11 | Kestrel (conditional on `kestrel.*`) | line: active/queued connections, queued requests, active requests | short |

### N01 .NET instances (table)

Columns: `Instance`, `Host`, `Working set`, `CPU (cores)` (increase of `dotnet.process.cpu.time` over the range / elapsed), `Threads` (`process.thread.count`, last), `GC gen0 / gen1 / gen2` (collections in range: `last - first` per series, or `last` for a series born inside the range), `Exceptions` (increase in range), `Last seen`. Because the range-increase is computed from the first and last point inside the range it misses the increase between the last point before `from` and the first in range (up to one export interval); the column header tooltip says "approx., from the first to the last report in range".

```sql
WITH ser AS (
  SELECT $INST AS inst, ResourceAttributes['host.name'] AS host, MetricName, Attributes['gc.heap.generation'] AS gen, any(StartTimeUnix) AS st,
         argMin(Value, TimeUnix) AS v0, argMax(Value, TimeUnix) AS v1, min(TimeUnix) AS t0, max(TimeUnix) AS t1
  FROM otel.otel_metrics_sum
  WHERE $SCOPE AND $__timeFilter(TimeUnix)
    AND MetricName IN ('dotnet.process.memory.working_set', 'dotnet.process.cpu.time', 'process.thread.count', 'dotnet.gc.collections', 'dotnet.exceptions')
  GROUP BY inst, host, MetricName, gen, cityHash64(Attributes, StartTimeUnix))
SELECT inst, any(host) AS host,
       argMaxIf(v1, t1, MetricName = 'dotnet.process.memory.working_set') AS working_set,
       sumIf(v1 - if(st >= {from:DateTime64(3)}, 0, v0), MetricName = 'dotnet.process.cpu.time')
         / nullIf(sumIf(dateDiff('second', if(st >= {from:DateTime64(3)}, st, t0), t1), MetricName = 'dotnet.process.cpu.time') / countIf(MetricName = 'dotnet.process.cpu.time'), 0) AS cpu_cores,
       argMaxIf(v1, t1, MetricName = 'process.thread.count') AS threads,
       sumIf(v1 - if(st >= {from:DateTime64(3)}, 0, v0), MetricName = 'dotnet.gc.collections' AND gen = 'gen0') AS gc_gen0,
       sumIf(v1 - if(st >= {from:DateTime64(3)}, 0, v0), MetricName = 'dotnet.gc.collections' AND gen = 'gen1') AS gc_gen1,
       sumIf(v1 - if(st >= {from:DateTime64(3)}, 0, v0), MetricName = 'dotnet.gc.collections' AND gen = 'gen2') AS gc_gen2,
       sumIf(v1 - if(st >= {from:DateTime64(3)}, 0, v0), MetricName = 'dotnet.exceptions') AS exceptions,
       max(t1) AS last_seen
FROM ser GROUP BY inst ORDER BY last_seen DESC LIMIT 100
```
Result (N01):
```text
2 rows:
inst                                  host          working_set  cpu_cores  threads  gc_gen0  gc_gen1  gc_gen2  exceptions  last_seen          
666a1388-9664-4af3-ab76-b4aae1f86ff6  99fe53d3312c  107520000    0.04132    30       3        1        3        155         2026-12-15 22:45:43
a225d9fe-3f94-471a-9f52-b62e28984c41  99fe53d3312c  107823104    0.009742   29       1        1        0        0           2026-12-15 22:25:44
```

Lab fact worth surfacing: `accounting` throws up to **476 exceptions per second** (post-restart instance, cumulative since start: `PostgresException` 54 009, `DbUpdateException` 24 004, `ArgumentException` 8 839, a handful of `HttpRequestException` / `IOException` / `SocketException`): N01 and N09 are where a user sees it; the span-based Overview shows nothing unusual.

### N02 Memory, N03 CPU

N02 series `working set`, `GC committed`, `virtual` (virtual is ~27x larger (2.9 GB vs 108 MB in the lab), so it is drawn on the right axis). N03: rate of `dotnet.process.cpu.time` by mode; a second query draws `dotnet.process.cpu.count` (20 in the lab) as a dashed reference line so "cores used" reads against capacity.

```sql
@LEVEL(otel_metrics_sum, MetricName IN ('dotnet.process.memory.working_set','dotnet.gc.last_collection.memory.committed_size','process.memory.virtual'), @K(multiIf(MetricName = 'dotnet.process.memory.working_set', 'working set', MetricName = 'process.memory.virtual', 'virtual', 'GC committed')), avg, sum, avg)
```
Result (N02):
```text
30 rows, first 3:
t                    k             value   
2026-12-15 22:21:00  GC committed  19202048
2026-12-15 22:22:00  GC committed  19202048
2026-12-15 22:23:00  GC committed  20115456
```

```sql
@RATE(otel_metrics_sum, MetricName = 'dotnet.process.cpu.time', @K(Attributes['cpu.mode']))
```
Result (N03):
```text
20 rows, first 3:
t                    k       per_s   
2026-12-15 22:21:00  system  0.003599
2026-12-15 22:22:00  system  0.001444
2026-12-15 22:23:00  system  0.001637
```

### N04..N07 GC

```sql
@RATE(otel_metrics_sum, MetricName = 'dotnet.gc.collections', @K(Attributes['gc.heap.generation']))
```
Result (N04):
```text
30 rows, first 3:
t                    k     per_s  
2026-12-15 22:21:00  gen0  0.01667
2026-12-15 22:22:00  gen0  0      
2026-12-15 22:23:00  gen0  0.01667
```

```sql
@LEVEL(otel_metrics_sum, MetricName = 'dotnet.gc.last_collection.heap.size', @K(Attributes['gc.heap.generation']), avg, sum, avg)
```
Result (N05):
```text
50 rows, first 3:
t                    k     value
2026-12-15 22:21:00  gen0  32896
2026-12-15 22:22:00  gen0  32896
2026-12-15 22:23:00  gen0  0    
```

```sql
@RATE(otel_metrics_sum, MetricName = 'dotnet.gc.pause.time', @K('GC pause'))
```
Result (N06):
```text
10 rows, first 3:
t                    k         per_s    
2026-12-15 22:21:00  GC pause  0.0002326
2026-12-15 22:22:00  GC pause  0        
2026-12-15 22:23:00  GC pause  8.309e-05
```

```sql
@RATE(otel_metrics_sum, MetricName = 'dotnet.gc.heap.total_allocated', @K('allocated'))
```
Result (N07):
```text
10 rows, first 3:
t                    k          per_s 
2026-12-15 22:21:00  allocated  167950
2026-12-15 22:22:00  allocated  35438 
2026-12-15 22:23:00  allocated  39064 
```

### N08 Threads and queue, N09 Exceptions, N10 Activity, N11 Kestrel

`N09` is capped at the 10 most frequent `error.type` values per range, the rest summed into `Other` (accounting returns 74 (type, bucket) rows over 8 types; the top 3 carry 99.9 % of the volume).

```sql
@LEVEL(otel_metrics_sum, MetricName IN ('dotnet.thread_pool.thread.count','dotnet.thread_pool.queue.length','process.thread.count'), @K(multiIf(MetricName = 'dotnet.thread_pool.thread.count', 'pool threads', MetricName = 'process.thread.count', 'process threads', 'queue length')), avg, sum, avg)
```
Result (N08):
```text
30 rows, first 3:
t                    k             value
2026-12-15 22:21:00  pool threads  5    
2026-12-15 22:22:00  pool threads  5    
2026-12-15 22:23:00  pool threads  5    
```

```sql
@RATE(otel_metrics_sum, MetricName = 'dotnet.exceptions', @K(Attributes['error.type']))
```
Result (N09):
```text
74 rows, first 4:
t                    k                  per_s
2026-12-15 22:21:00  ArgumentException  17.94
2026-12-15 22:22:00  ArgumentException  26.39
2026-12-15 22:23:00  ArgumentException  42.7 
2026-12-15 22:24:00  ArgumentException  42.68
```

```sql
@RATE(otel_metrics_sum, MetricName IN ('dotnet.thread_pool.work_item.count','dotnet.monitor.lock_contentions','dotnet.jit.compiled_methods'), @K(multiIf(MetricName = 'dotnet.thread_pool.work_item.count', 'work items', MetricName = 'dotnet.monitor.lock_contentions', 'lock contentions', 'JIT methods')))
```
Result (N10):
```text
30 rows, first 3:
t                    k            per_s
2026-12-15 22:21:00  JIT methods  118.7
2026-12-15 22:22:00  JIT methods  8.567
2026-12-15 22:23:00  JIT methods  5.767
```

```sql
@LEVEL(otel_metrics_sum, MetricName IN ('kestrel.active_connections','kestrel.queued_connections','kestrel.queued_requests','http.server.active_requests'), @K(replaceOne(MetricName, 'kestrel.', '')), avg, sum, avg)
```
Result (N11):
```text
40 rows, first 4:
t                    k                   value
2026-12-15 22:21:00  active_connections  2    
2026-12-15 22:22:00  active_connections  2    
2026-12-15 22:23:00  active_connections  2    
2026-12-15 22:24:00  active_connections  2    
```

**Edge cases (.NET):** (a) `os.type`, `process.runtime.*` resource attributes are **absent on `cart`** (lab, re-checked 2026-12-16) but present on `accounting` (`.NET` 11.0.1, `Ubuntu 26.04.1 LTS`): the badge falls back to "dotnet" per service when missing; the Instances/Infrastructure tables show `-`. (b) Two series of `dotnet.process.cpu.time` (user/system) and a duplicate `process.cpu.time`: panels use the `dotnet.*` name only, to avoid double counting (resolution order `dotnet.* > process.*`). (c) `dotnet.gc.pause.time` is a counter in seconds: J-style "time in GC" = rate. (d) Exceptions are counted by the runtime even when handled: a high rate is a smell, not an outage.


---

## APM-MET-09 Go dashboard

**Services in the lab:** `checkout`, `product-catalog`, `flagd` (OpenTelemetry Go `runtime` instrumentation, semantic-convention `go.*` names). **Kibana:** `otel_native-otel_other-go` / "Go Runtime Metrics": four unnamed line charts, each the 95th percentile (over instances) of `go.memory.used` + `go.memory.allocated` + `go.memory.allocations`; `go.processor.limit`; `go.goroutine.count`; `go.memory.gc.goal`.

**Emitted (all `otel_metrics_sum`, cumulative):** up-down `go.goroutine.count` ({goroutine}), `go.memory.used` (By; `go.memory.type` = `stack`/`other`), `go.memory.limit` (By), `go.memory.gc.goal` (By), `go.processor.limit` ({thread} = GOMAXPROCS), `go.config.gogc` (%); counters `go.memory.allocated` (By), `go.memory.allocations` ({allocation}). All six fields of Kibana's template exist (Kibana's fixture had two).

What we change: Kibana plots the two counters raw, so "Memory" is a staircase of cumulative bytes (lab: `go.memory.allocated` 18.6 MB -> 64 MB in 5 minutes, then a new series at 18 MB after the restart) mixed with `go.memory.used`. We split it: memory levels in G02, allocation **rate** in G03/G04. p95-over-instances becomes avg-over-instances (aggregate) or one line per instance (split); for one instance they are identical, for several a p95 hides the bad one.

| Id | Panel | Type | Metrics | Unit |
| --- | --- | --- | --- | --- |
| G01 | Go instances | table | goroutines, memory used, GC goal, GOMAXPROCS | mixed |
| G02 | Memory in use | stacked area by `go.memory.type`, `limit` dashed | `go.memory.used`, `go.memory.limit` | bytes |
| G03 | Allocation rate | line | `go.memory.allocated` rate | binBps |
| G04 | Allocations / s | line | `go.memory.allocations` rate | ops |
| G05 | Goroutines | line | `go.goroutine.count` | short |
| G06 | GC goal | line | `go.memory.gc.goal` | bytes |
| G07 | Runtime config | stat row (3 tiles) | `go.processor.limit`, `go.config.gogc`, `go.memory.limit` | short, percent, bytes |

Order: G01; G02 G03; G05 G06; G04 G07.

### G01 Go instances

Columns: `Instance`, `Host`, `Goroutines` (last), `Memory used` (last, stack + other), `GC goal` (last), `GOMAXPROCS`, `Last seen`. `memory_used` sums the `stack` and `other` series **at the instance's newest timestamp** (summing all points would double count).

```sql
SELECT inst, any(host) AS host,
       argMaxIf(v, t, MetricName = 'go.goroutine.count') AS goroutines,
       sumIf(v, MetricName = 'go.memory.used' AND t = tmax) AS memory_used,
       argMaxIf(v, t, MetricName = 'go.memory.gc.goal') AS gc_goal,
       argMaxIf(v, t, MetricName = 'go.processor.limit') AS gomaxprocs,
       max(t) AS last_seen
FROM (
  SELECT $INST AS inst, ResourceAttributes['host.name'] AS host, MetricName, cityHash64(Attributes) AS sid, argMax(Value, TimeUnix) AS v, max(TimeUnix) AS t,
         max(max(TimeUnix)) OVER (PARTITION BY $INST, MetricName) AS tmax
  FROM otel.otel_metrics_sum
  WHERE $SCOPE AND $__timeFilter(TimeUnix) AND MetricName IN ('go.goroutine.count', 'go.memory.used', 'go.memory.gc.goal', 'go.processor.limit')
  GROUP BY inst, host, MetricName, sid)
GROUP BY inst ORDER BY last_seen DESC LIMIT 100
```
Result (G01):
```text
2 rows:
inst                                  host          goroutines  memory_used  gc_goal  gomaxprocs  last_seen          
7cbd13cf-99f2-4c23-91a7-4aa707641c1b  24b52a9f22d4  96          22259992     5802848  20          2026-12-15 22:45:24
681ca5fc-24e3-4b44-938e-20b24bbdfdc8  24b52a9f22d4  97          20723976     5478696  20          2026-12-15 22:25:30
```

### G02 Memory in use, G03/G04 allocation, G05 goroutines, G06 GC goal

G02: `go.memory.used` stacked by `go.memory.type`; `go.memory.limit` drawn as a dashed line **only when `Value < 9.2e18`** (an unlimited runtime reports `MaxInt64`, the same trap as Kibana's cgroup `9223372036854771712` check). Lab: the demo sets a 16 MiB soft limit (`16 777 216`) and `checkout` uses 18-22 MB, i.e. above its limit: exactly what the dashboard exists to show. Series `limit`, `used / stack`, `used / other` (separator ` / ` from `@K`).

```sql
@LEVEL(otel_metrics_sum, (MetricName = 'go.memory.used') OR (MetricName = 'go.memory.limit' AND Value < 9.2e18), @K(if(MetricName = 'go.memory.used', concat('used · ', Attributes['go.memory.type']), 'limit')), avg, sum, avg)
```
Result (G02):
```text
43 rows, first 4:
t                    k      value   
2026-12-15 22:21:00  limit  16777216
2026-12-15 22:22:00  limit  16777216
2026-12-15 22:23:00  limit  16777216
2026-12-15 22:24:00  limit  16777216
```

G03 allocation rate (bytes/s, the first bucket of a series born in range is its average since start: 310 KB/s then 80 KB/s):

```sql
@RATE(otel_metrics_sum, MetricName = 'go.memory.allocated', @K('allocated'))
```
Result (G03):
```text
9 rows, first 5:
t                    k          per_s 
2026-12-15 22:21:00  allocated  310559
2026-12-15 22:22:00  allocated  79849 
2026-12-15 22:23:00  allocated  280133
2026-12-15 22:24:00  allocated  207319
2026-12-15 22:25:00  allocated  193855
```

If the range starts inside the post-restart process, the old process is simply absent (new `StartTimeUnix`):

```text
4 rows:
t                    k          per_s 
2026-12-15 22:42:00  allocated  343085
2026-12-15 22:43:00  allocated  119288
2026-12-15 22:44:00  allocated  217769
2026-12-15 22:45:00  allocated  114101
```

G04, G05, G06 are the same shapes on `go.memory.allocations` (rate), `go.goroutine.count` (level, goroutine leaks show as a line that only rises) and `go.memory.gc.goal` (level; the heap size at which the next GC starts):

```sql
@RATE(otel_metrics_sum, MetricName = 'go.memory.allocations', @K('allocations'))
```
Result (G04):
```text
9 rows, first 3:
t                    k            per_s
2026-12-15 22:21:00  allocations  1284 
2026-12-15 22:22:00  allocations  188.8
2026-12-15 22:23:00  allocations  1513 
```

```sql
@LEVEL(otel_metrics_sum, MetricName = 'go.goroutine.count', @K('goroutines'), avg, sum, avg)
```
Result (G05):
```text
9 rows, first 3:
t                    k           value
2026-12-15 22:21:00  goroutines  92   
2026-12-15 22:22:00  goroutines  92   
2026-12-15 22:23:00  goroutines  94   
```

```sql
@LEVEL(otel_metrics_sum, MetricName = 'go.memory.gc.goal', @K('GC goal'), avg, sum, avg)
```
Result (G06):
```text
9 rows, first 3:
t                    k        value  
2026-12-15 22:21:00  GC goal  5206600
2026-12-15 22:22:00  GC goal  5350192
2026-12-15 22:23:00  GC goal  5408592
```

G07: three `stat` tiles with the last value (`argMax`), titled `GOMAXPROCS`, `GOGC` and `Memory limit` (`Unlimited` when >= 9.2e18):

```sql
SELECT MetricName AS metric, argMax(Value, TimeUnix) AS value, any(MetricUnit) AS unit
FROM otel.otel_metrics_sum
WHERE $SCOPE AND $__timeFilter(TimeUnix) AND MetricName IN ('go.processor.limit', 'go.config.gogc', 'go.memory.limit')
GROUP BY MetricName ORDER BY MetricName
```
Result (G07):
```text
3 rows:
metric              value     unit    
go.config.gogc      100       %       
go.memory.limit     16777216  By      
go.processor.limit  20        {thread}
```

**Edge cases (Go):** (a) `product-catalog` and `flagd` have no `service.instance.id`: the instance label falls back to `host.name`; a restart is invisible as an instance change (same container) but visible as the new series in the rate panels. (b) `checkout` also exports `db.sql`-style and `rpc.*` metrics: they belong to Requests/Database sections. (c) `go.processor.limit` is GOMAXPROCS of the process (20 in the lab), which can exceed the container's CPU quota: the tile shows the number as exported and does not claim it is the quota.

---

## APM-MET-10 Node.js dashboard

**Services in the lab:** `frontend`, `payment` (`@opentelemetry/instrumentation-runtime-node`). **Kibana:** `otel_native-otel_other-nodejs` draws Event Loop Utilization and Event Loop Delay (`p90`, `p50`), one series per instance (top 5); the classic template adds Process Memory and Process CPU.

**Emitted:** gauges `nodejs.eventloop.delay.{min,max,mean,stddev,p50,p90,p99}` (s), `nodejs.eventloop.utilization` (1), `v8js.memory.heap.used` (By; attr `v8js.heap.space.name`, 13 spaces incl. `new_space`, `old_space`, `code_space`, `large_object_space`, `shared_space`, ...), `v8js.memory.heap.space.physical_size`, `v8js.memory.heap.space.available_size`, `v8js.resource.active` ({resource}); counter `nodejs.eventloop.time` (s; `nodejs.eventloop.state` active/idle); up-down `v8js.memory.heap.space.size`; histogram `v8js.gc.duration` (s; `v8js.gc.type` as emitted; bounds `[0.005 ... 10]`). **Not emitted:** any `process.*` (no process CPU, no RSS): Kibana's classic "Process Memory / CPU" panels have no source; the info text of the table says "Process CPU and RSS are not reported by the runtime instrumentation; enable `@opentelemetry/host-metrics` to get them" and I-tab CPU/Memory for Node uses heap only (APM-MET-19).

| Id | Panel | Type | Metrics | Unit |
| --- | --- | --- | --- | --- |
| Y01 | Node.js instances | table | ELU, delay p99, heap used | mixed |
| Y02 | Event loop utilization | line | `nodejs.eventloop.utilization` | percentunit |
| Y03 | Event loop delay | line p50/p90/p99/max | `nodejs.eventloop.delay.*` | s |
| Y04 | V8 heap used by space | stacked area (non-zero spaces) | `v8js.memory.heap.used` | bytes |
| Y05 | Heap: used / committed / available | line | `v8js.memory.heap.*` (sums over spaces) | bytes |
| Y06 | Garbage collection | line by `v8js.gc.type`: collections/min + time share | `v8js.gc.duration` | per min, percentunit |
| Y07 | Event loop active vs idle | stacked area | `nodejs.eventloop.time` rate | percentunit (s/s) |

Order: Y01; Y02 Y03; Y04 Y05; Y06 Y07.

### Y01 .. Y03

Y01 columns: `Instance`, `Host`, `Loop utilization` (last), `Delay p99` (last), `Heap used` (sum of spaces at the newest timestamp), `Last seen`. `payment` has **four** instances in the lab (two live Node processes in one container, two before the restart): a table row each.

```sql
SELECT inst, any(host) AS host,
       argMaxIf(v, t, MetricName = 'nodejs.eventloop.utilization') AS elu,
       argMaxIf(v, t, MetricName = 'nodejs.eventloop.delay.p99') AS delay_p99,
       sumIf(v, MetricName = 'v8js.memory.heap.used' AND t = tmax) AS heap_used,
       max(t) AS last_seen
FROM (
  SELECT $INST AS inst, ResourceAttributes['host.name'] AS host, MetricName, cityHash64(Attributes) AS sid, argMax(Value, TimeUnix) AS v, max(TimeUnix) AS t,
         max(max(TimeUnix)) OVER (PARTITION BY $INST, MetricName) AS tmax
  FROM otel.otel_metrics_gauge
  WHERE $SCOPE AND $__timeFilter(TimeUnix) AND MetricName IN ('nodejs.eventloop.utilization', 'nodejs.eventloop.delay.p99', 'v8js.memory.heap.used')
  GROUP BY inst, host, MetricName, sid)
GROUP BY inst ORDER BY last_seen DESC LIMIT 100
```
Result (Y01):
```text
4 rows:
inst                                  host          elu       delay_p99  heap_used  last_seen          
ea78e92c-c4d9-4788-b2de-21edb202f5a2  65b653e8217f  0.001911  0.01026    22918056   2026-12-15 22:45:45
face7589-c7c5-4f47-84eb-d37822b33bd1  65b653e8217f  0.002105  0.01026    30242272   2026-12-15 22:45:42
5777ff93-82f9-463b-a5cb-f19af280fb52  65b653e8217f  0.003063  0.01035    22689600   2026-12-15 22:25:45
217d1b6e-9a4a-4399-9ea0-7d93af66da59  65b653e8217f  0.003242  0.01037    30913072   2026-12-15 22:25:44
```

Y02 (ELU): active share of the loop, 0..1 (lab 0.027-0.033 for `frontend`).

```sql
@LEVEL(otel_metrics_gauge, MetricName = 'nodejs.eventloop.utilization', @K('event loop utilization'), avg, avg, avg)
```
Result (Y02):
```text
10 rows, first 3:
t                    k                       value  
2026-12-15 22:21:00  event loop utilization  0.02994
2026-12-15 22:22:00  event loop utilization  0.02719
2026-12-15 22:23:00  event loop utilization  0.03337
```

Y03: `inner = avg`, `within = max` (`max` across spaces/series of one instance), `across = avg`. The delay gauges are in seconds with a **10 ms floor**: `monitorEventLoopDelay` has a 10 ms resolution (lab p50 = 0.0101 s), so p50/p90 look flat at 10 ms on a healthy loop and the interesting series is `p99`/`max` (15-24 ms in the sample). The legend uses ms (unit `s` is auto-scaled by Grafana).

```sql
@LEVEL(otel_metrics_gauge, MetricName IN ('nodejs.eventloop.delay.p50','nodejs.eventloop.delay.p90','nodejs.eventloop.delay.p99','nodejs.eventloop.delay.max'), @K(replaceOne(MetricName, 'nodejs.eventloop.delay.', '')), avg, max, avg)
```
Result (Y03):
```text
40 rows, first 4:
t                    k    value  
2026-12-15 22:21:00  max  0.01357
2026-12-15 22:22:00  max  0.01521
2026-12-15 22:23:00  max  0.02402
2026-12-15 22:24:00  max  0.01943
```

### Y04 .. Y07

Y04 stacks `v8js.memory.heap.used` by space; spaces whose values are all 0 in range (`code_large_object_space`, `read_only_space`, `trusted_*`...) are dropped from the legend (13 spaces returned, about 5 are non-zero). Y05 sums over spaces: `used`, `committed (physical)`, `available`.

```sql
@LEVEL(otel_metrics_gauge, MetricName = 'v8js.memory.heap.used', @K(Attributes['v8js.heap.space.name']), avg, sum, avg)
```
Result (Y04):
```text
130 rows, first 3:
t                    k                        value
2026-12-15 22:21:00  code_large_object_space  0    
2026-12-15 22:22:00  code_large_object_space  0    
2026-12-15 22:23:00  code_large_object_space  0    
```

```sql
@LEVEL(otel_metrics_gauge, MetricName IN ('v8js.memory.heap.space.physical_size','v8js.memory.heap.space.available_size','v8js.memory.heap.used'), @K(multiIf(MetricName = 'v8js.memory.heap.used', 'used', MetricName = 'v8js.memory.heap.space.physical_size', 'committed (physical)', 'available')), avg, sum, avg)
```
Result (Y05):
```text
30 rows, first 3:
t                    k          value   
2026-12-15 22:21:00  available  10839224
2026-12-15 22:22:00  available  6648872 
2026-12-15 22:23:00  available  8850352 
```

Y06: `@HIST` on `v8js.gc.duration` by `v8js.gc.type`: count rate x 60 and `sum_per_s` (share of time in GC). Percentile columns are plotted only when the metric has >= 5 explicit bounds (it has 14), so p95 of GC pause is allowed here (interpolated); the sample's `incremental` GC has p95 ~ 4.8 ms, i.e. in the first bucket, marked `<= 5 ms` (estimated).

```sql
@HIST(MetricName = 'v8js.gc.duration', @K(Attributes['v8js.gc.type']))
```
Result (Y06):
```text
30 rows, first 3:
t                    k            per_s    sum_per_s  avg_v      p50     p95      p99    
2026-12-15 22:21:00  incremental  0.1338   8.764e-05  0.000655   0.0025  0.00475  0.00495
2026-12-15 22:22:00  incremental  0.06667  3.43e-05   0.0005145  0.0025  0.00475  0.00495
2026-12-15 22:23:00  incremental  0.08333  5.097e-05  0.0006117  0.0025  0.00475  0.00495
```

Y07: rate of `nodejs.eventloop.time` by state: the active series is the utilization again (0.0866 s/s in the first minute against ELU 0.0299: the first bucket of a series born in range is its average since process start), idle takes the rest.

```sql
@RATE(otel_metrics_sum, MetricName = 'nodejs.eventloop.time', @K(Attributes['nodejs.eventloop.state']))
```
Result (Y07):
```text
20 rows, first 3:
t                    k       per_s  
2026-12-15 22:21:00  active  0.08658
2026-12-15 22:22:00  active  0.02719
2026-12-15 22:23:00  active  0.03337
```

**Edge cases (Node):** (a) `frontend` has no `service.instance.id`, instance = container hostname `9dfa61c9200b`. (b) Two instances of `payment` in one container share `host.name`: Instance control must show the id, not the host. (c) `v8js.resource.active` is not charted (resource-type breakdown is noise); it is in the catalog.

---

## APM-MET-11 Python dashboard

**Service in the lab:** `load-generator` (Locust, OpenTelemetry Python with `opentelemetry-instrumentation-system-metrics`). **Kibana:** `otel_native-otel_other-python` ("Python metrics upstream otel"): `Memory usage` = avg `process.runtime.cpython.memory` where `type = rss`; `GC stats` = `max` of `cpython.gc.collected_objects` / `collections` / `uncollectable_objects` by generation.

**Two metric generations coexist** (the lab SDK exports both): new semconv `process.cpu.time`, `process.memory.usage`, `process.memory.virtual`, `process.thread.count`, `process.open_file_descriptor.count`, `process.context_switches`, `cpython.gc.*` (attrs `cpython.gc.generation` **and** a duplicate `generation`), and legacy `process.runtime.cpython.{memory,cpu_time,thread_count,context_switches,gc_count}` (+ `process.runtime.cpython.cpu.utilization`, which is **always 0** in the lab). Resolution rule: new names first, legacy as fallback (a panel's SQL takes the name from the resolved alias list, one name per panel, never both, or values double). Gauge `process.cpu.utilization` (psutil ratio, lab 0.0017-0.0029) and `system.*` (host level, APM-MET-19).

| Id | Panel | Type | Metrics | Unit |
| --- | --- | --- | --- | --- |
| P01 | Python instances | table | cpu util, RSS, threads, fds | mixed |
| P02 | Process memory | line: RSS, virtual | `process.memory.usage`, `process.memory.virtual` | bytes |
| P03 | Process CPU utilization | line | `process.cpu.utilization` | percentunit |
| P04 | CPU time | line by `type` user/system | `process.cpu.time` rate | short (cores) |
| P05 | GC | line by metric x generation | `cpython.gc.collections`, `.collected_objects`, `.uncollectable_objects` rate | ops |
| P06 | Threads and file descriptors | line | `process.thread.count`, `process.open_file_descriptor.count` | short |
| P07 | Context switches / s | line by `type` voluntary/involuntary | `process.context_switches` rate | ops |

### Panels

```sql
SELECT inst, any(host) AS host,
       argMaxIf(v, t, MetricName = 'process.cpu.utilization') AS cpu_util,
       argMaxIf(v, t, MetricName = 'process.memory.usage') AS rss,
       argMaxIf(v, t, MetricName = 'process.thread.count') AS threads,
       argMaxIf(v, t, MetricName = 'process.open_file_descriptor.count') AS open_fds,
       max(t) AS last_seen
FROM (
  SELECT $INST AS inst, ResourceAttributes['host.name'] AS host, MetricName, Attributes['type'] AS mtype, cityHash64(Attributes) AS sid, argMax(Value, TimeUnix) AS v, max(TimeUnix) AS t
  FROM (SELECT ServiceName, TimeUnix, ResourceAttributes, MetricName, Attributes, Value FROM otel.otel_metrics_gauge
        UNION ALL SELECT ServiceName, TimeUnix, ResourceAttributes, MetricName, Attributes, Value FROM otel.otel_metrics_sum)
  WHERE $SCOPE AND $__timeFilter(TimeUnix)
    AND MetricName IN ('process.cpu.utilization', 'process.memory.usage', 'process.thread.count', 'process.open_file_descriptor.count')
  GROUP BY inst, host, MetricName, mtype, sid)
GROUP BY inst ORDER BY last_seen DESC LIMIT 100
```
Result (P01):
```text
2 rows:
inst                                  host  cpu_util  rss       threads  open_fds  last_seen          
f6e157a2-5fba-4e00-9ffc-59a1a71472fd        0.0017    93376512  1        21        2026-12-15 22:45:41
03eb76d7-47a0-490f-bbfc-0df425587a7a        0.00285   97091584  1        21        2026-12-15 22:25:58
```

P02 (Kibana's single-series RSS panel, plus virtual on the right axis):

```sql
@LEVEL(otel_metrics_sum, MetricName IN ('process.memory.usage','process.memory.virtual'), @K(if(MetricName = 'process.memory.usage', 'RSS', 'virtual')), avg, sum, avg)
```
Result (P02):
```text
20 rows, first 3:
t                    k    value    
2026-12-15 22:21:00  RSS  102031360
2026-12-15 22:22:00  RSS  99528704 
2026-12-15 22:23:00  RSS  99545088 
```

P03 and P04 (CPU as ratio and as cores; P03 reads `process.cpu.utilization`, not the always-zero CPython-runtime gauge):

```sql
@LEVEL(otel_metrics_gauge, MetricName IN ('process.cpu.utilization','process.runtime.cpython.cpu.utilization'), @K(if(MetricName = 'process.cpu.utilization', 'process (psutil)', 'CPython runtime')), avg, avg, avg)
```
Result (P03):
```text
20 rows, first 3:
t                    k                value
2026-12-15 22:21:00  CPython runtime  0    
2026-12-15 22:22:00  CPython runtime  0    
2026-12-15 22:23:00  CPython runtime  0    
```

```sql
@RATE(otel_metrics_sum, MetricName = 'process.cpu.time', @K(coalesce(nullIf(Attributes['cpu.mode'], ''), Attributes['type'])))
```
Result (P04):
```text
20 rows, first 3:
t                    k       per_s   
2026-12-15 22:21:00  system  0.003739
2026-12-15 22:22:00  system  0.001831
2026-12-15 22:23:00  system  0.002327
```

P05 turns Kibana's rising `max()` lines into rates (collections/s by generation; gen0 collects ~900 objects/s in the sample). Series name `<metric> / gen<n>`; the three metrics have very different magnitudes, so the panel is a **drop-down switch** (`Collections | Collected objects | Uncollectable`, default Collections) and one query.

```sql
@RATE(otel_metrics_sum, MetricName IN ('cpython.gc.collections','cpython.gc.collected_objects','cpython.gc.uncollectable_objects'), @K(concat(replaceOne(MetricName, 'cpython.gc.', ''), ' / gen', Attributes['cpython.gc.generation'])))
```
Result (P05):
```text
90 rows, first 3:
t                    k                         per_s
2026-12-15 22:21:00  collected_objects / gen0  906.1
2026-12-15 22:22:00  collected_objects / gen0  954.1
2026-12-15 22:23:00  collected_objects / gen0  975.2
```

```sql
@LEVEL(otel_metrics_sum, MetricName IN ('process.thread.count','process.open_file_descriptor.count'), @K(if(MetricName = 'process.thread.count', 'threads', 'open file descriptors')), avg, sum, avg)
```
Result (P06):
```text
20 rows, first 3:
t                    k                      value
2026-12-15 22:21:00  open file descriptors  20   
2026-12-15 22:22:00  open file descriptors  21   
2026-12-15 22:23:00  open file descriptors  21   
```

```sql
@RATE(otel_metrics_sum, MetricName = 'process.context_switches', @K(Attributes['type']))
```
Result (P07):
```text
20 rows, first 3:
t                    k            per_s
2026-12-15 22:21:00  involuntary  4.869
2026-12-15 22:22:00  involuntary  2.629
2026-12-15 22:23:00  involuntary  1.795
```

**Edge cases (Python):** (a) `load-generator` has no `host.name` and no `container.id`: instance = `service.instance.id` only, Host column `-`, Infrastructure tab uses system metrics keyed by instance (APM-MET-19). (b) In multi-process deployments (several Locust workers) each process is an instance; `process.pid` is not a resource attribute in the lab, so only `service.instance.id` tells them apart. (c) `process.runtime.cpython.gc_count` has unit `By` (a typo in the legacy instrumentation): never format it as bytes; it is in the catalog only.


---

## APM-MET-12 Services with no runtime dashboard (generic page)

**Lab services:** `currency`, `frontend-proxy` (C++), `quote` (PHP), `email` (Ruby), `shipping` (Rust), `frontend-web` (web JS), `image-provider`, `telemetry-docs` (nginx, no SDK attributes). **Kibana:** a single callout "Runtime metrics are not available for this Agent / SDK type." and nothing else (tab body empty; for a service without agent info "No metrics data found for the selected time range").

**We:** never an empty tab. Dispatch result `runtimes = []` produces the **generic page**:

1. **Info callout** (dismissible per service via `localStorage`): "No runtime metrics for this service. <Language> SDKs do not publish runtime metrics by default. Showing the metrics it does report." Text for a service whose language is unknown: "The service reports no runtime metrics."
2. **Requests** section when it reports `http.server.*` / `rpc.*` (lab: `shipping` has `http.server.request.duration`, `.request.body.size`, `.response.body.size`, `http.server.active_requests`) - APM-MET-13.
3. **Other metrics**: automatic panels for every metric that no section claims (below), at most 6, ordered by points descending; the rest are reachable through the catalog.
4. **SDK health** when `otel.sdk.*` exist (APM-MET-16).
5. **Metric catalog**, expanded (it is the content of such a page): APM-MET-17.
6. If the service has **no non-derived metrics at all** (lab: `frontend-web`, `image-provider`, `telemetry-docs`; their only rows are spanmetrics): empty state "No metrics reported by this service. Only span-derived metrics exist, and they are shown on Overview." with the three collector options (APM-MET-19, "Collector options") as links to docs. The tab is hidden (APM-MET-01) but the URL still renders this state.

**Claimed metrics** (never auto-panelled): prefixes `jvm.`, `dotnet.`, `go.`, `v8js.`, `nodejs.`, `cpython.`, `process.` (runtime only when a dashboard exists for the service, else shown as Other), `http.server.`, `http.client.`, `rpc.`, `db.`, `kafka.`, `otel.sdk.`, `kestrel.`, `aspnetcore.`, `system.`, `dns.`, and the derived `traces.span.metrics.*`, `traces_service_graph_*`.

**Auto panel rule** for one unclaimed metric: kind from the table (counter -> `@RATE`, gauge/up-down -> `@LEVEL` avg, histogram -> `@HIST` rate + avg); title = metric name (its `MetricDescription` as info text); unit from `MetricUnit` (empty -> `short`); **split key** = the attribute key with the fewest distinct values between 2 and 10 in range (`demo.exchange.to` has 3: CAD, ...), none when no key qualifies (`quotes` has `number_of_items` with 17 values: no split, plotted as a total). Business metrics of the demo that land here: `demo.exchange.conversions_counter` (currency), `quotes` (quote), `demo.notification.confirmations` (email), `demo.shipping.items_shipped` (shipping), `feature_flag.*`, `demo.ad.requests`, `demo.payment.transactions`, `demo.business.*`.

```sql
@RATE(otel_metrics_sum, MetricName = 'demo.exchange.conversions_counter', @K(Attributes['demo.exchange.to']))
```
Result (O01):
```text
25 rows, first 4:
t                    k    per_s  
2026-12-15 22:25:00  CAD  0.01111
2026-12-15 22:42:00  CAD  0.03333
2026-12-15 22:43:00  CAD  0      
2026-12-15 22:44:00  CAD  0      
```

```sql
@RATE(otel_metrics_sum, MetricName = 'quotes', @K('quotes'))
```
Result (O02):
```text
9 rows, first 3:
t                    k       per_s 
2026-12-15 22:22:00  quotes  0.1435
2026-12-15 22:23:00  quotes  0.2044
2026-12-15 22:24:00  quotes  0.1702
```

Edge cases: (a) `demo.shipping.items_shipped` has no attributes and no unit: one total line. (b) a counter that is `0` for the whole range still draws (flat zero), "no data" is only for no rows. (c) the instance table is replaced by the catalog's `Series` column when the service has no runtime table; the Instance control and `split` still work.

---

## APM-MET-13 Requests (semconv HTTP and RPC metrics)

**Purpose.** Spanmetrics (Overview) know only service / span name / kind / status and are built from sampled-or-not spans of every kind; the SDK's semantic-convention duration histograms add what the spans' metrics cannot group by: `http.route`, response status code, `rpc.grpc.status_code`, `error.type`, downstream `server.address`, per instance. They are supplementary: **throughput and latency of the service itself stay the Overview's** (one definition, from spans); this section answers "which route, which status, which downstream".

**Kibana:** none on this tab (Kibana's Metrics tab never draws request metrics).

**Metric resolution (alias table).** One metric name per protocol per service per range is chosen: the first present in the order below (probe `DISP`, then `SELECT MetricName, any(MetricUnit), count() ...`); if a service emits two generations (the lab does not, a library upgrade can) the one with more points in range wins and the other is listed under "Not drawn".

| Protocol (switch label) | Preferred | Legacy | Unit | Operation label | Status attribute | Error rule (`is_err`) |
| --- | --- | --- | --- | --- | --- | --- |
| HTTP server (`http_server`) | `http.server.request.duration` | `http.server.duration` (ms) | s / ms | `http.request.method` + `http.route`, legacy `http.method` + `http.target`; **no route -> method only** | `http.response.status_code` / `http.status_code` | status >= 500 |
| HTTP client (`http_client`) | `http.client.request.duration` | `http.client.duration` (ms; lab Python) | s / ms | `server.address` (legacy `http.host`, `net.peer.name`) | same | status >= 400 or `error.type != ''` |
| RPC server (`rpc_server`) | `rpc.server.call.duration` (s, new semconv; lab product-catalog) | `rpc.server.duration` (ms; lab checkout, flagd, ad, recommendation) | s / ms | `rpc.service` + `/` + `rpc.method` (new: `rpc.method` already holds the full name) | `rpc.response.status_code` (name) / `rpc.grpc.status_code` (number) | `error.type != ''` or gRPC code in `{2, 4, 12, 13, 14, 15}` (UNKNOWN, DEADLINE_EXCEEDED, UNIMPLEMENTED, INTERNAL, UNAVAILABLE, DATA_LOSS): `NOT_FOUND`, `CANCELLED`, `INVALID_ARGUMENT` are client errors and are **not** server errors (lab: product-catalog `CANCELLED` x8 has no `error.type`, `DEADLINE_EXCEEDED` x12 and `INTERNAL` x8 do) |
| RPC client (`rpc_client`) | `rpc.client.call.duration` | `rpc.client.duration` (ms; lab checkout, ad) | s / ms | as server | as server | any non-OK code or `error.type != ''` |

A panel never mixes two names: the lab's `checkout` emits `rpc.server.duration` in **ms** while `product-catalog` emits `rpc.server.call.duration` in **s**; the unit on the panel is the metric's own and the Y axis auto-scales. URL key `proto=http_server|rpc_server|http_client|rpc_client` (absent = first available in that order).

**Panels** (switch `HTTP server | RPC server | HTTP client | RPC client`, only protocols with data; the four panels below re-bind to the selected metric):

| Id | Panel | Type | Query |
| --- | --- | --- | --- |
| R01 | Throughput by operation | line, top 10 operations by requests | `@HIST` `per_s` |
| R02 | Throughput by status class | stacked bars `2xx 3xx 4xx 5xx` (RPC: `OK`, `client error`, `server error`) | `@HIST` `per_s` by class |
| R03 | Latency | line: avg, p50, p95, p99 | `@HIST` aggregated into one series |
| R04 | Operations | table: operation, requests, req/s, error %, avg, p50, p95, p99 | `@HISTT` |

Row actions on R04: `Filter for operation` (a pill on the operation attribute, narrows R01-R03), `Open traces for this operation` (Observe trace/Discover link filtered on the span attribute `http.route` / `rpc.method`, same service, same range), `Edit in Visualize` is on the panel menu.

### R01 Throughput, R03 Latency (samples)

R01 is `@HIST` split by `method + ' ' + route`; the response gives `per_s` (plotted), `avg_v`, `p50/p95/p99`. **R03 uses the same query with `@K('all requests')`** (one series, three plotted columns avg / p95 / p99).

```sql
@HIST(MetricName = {metric:String}, @K(Attributes['http.request.method'] || ' ' || Attributes['http.route']))
```
Result (R01):
```text
30 rows, first 3:
t                    k                                   per_s   sum_per_s  avg_v      p50       p95      p99    
2026-12-15 22:21:00  POST /oteldemo.CartService/AddItem  0.1668  0.0003087  0.001851   0.002632  0.005    0.022  
2026-12-15 22:22:00  POST /oteldemo.CartService/AddItem  0.1833  0.0001512  0.0008249  0.0025    0.00475  0.00495
2026-12-15 22:23:00  POST /oteldemo.CartService/AddItem  0.2667  0.0002427  0.00091    0.0025    0.00475  0.00495
```

`frontend` (Next.js) emits `http.server.request.duration` **without `http.route`**: operations collapse to `GET` and `POST` (an empty route must not render as `GET ` with a trailing space: the label rule is `method + ' ' + coalesce(route, '(no route)')`):

```sql
@HIST(MetricName = {metric:String}, @K(Attributes['http.request.method'] || ' ' || Attributes['http.route']))
```
Result (R01_fe):
```text
20 rows, first 3:
t                    k     per_s  sum_per_s  avg_v   p50       p95     p99  
2026-12-15 22:21:00  GET   9.263  1.359      0.1468  0.004019  1.24    2.357
2026-12-15 22:22:00  GET   8.602  0.8732     0.1012  0.003969  0.665   2.026
2026-12-15 22:23:00  GET   8.917  0.9749     0.1093  0.004167  0.7569  2.054
```

```sql
@HIST(MetricName = {metric:String}, @K('all requests'))
```
Result (R03):
```text
10 rows, first 3:
t                    k             per_s  sum_per_s  avg_v     p50       p95       p99     
2026-12-15 22:21:00  all requests  1.159  0.003604   0.003109  0.002613  0.004964  0.05762 
2026-12-15 22:22:00  all requests  1.2    0.001775   0.001479  0.0025    0.00475   0.00495 
2026-12-15 22:23:00  all requests  1.383  0.002382   0.001722  0.002594  0.004928  0.008617
```

### R02 Status classes

Class = first digit of the status + `xx` (`?xx` when no status attribute). For RPC the class is `OK` (code 0 / `OK`), `client error` (1, 3, 5, 6, 7, 8, 9, 10, 11, 16 and the equivalents by name) or `server error` (the set above).

```sql
@HIST(MetricName = {metric:String}, @K(concat(substring(coalesce(nullIf(Attributes['http.response.status_code'], ''), nullIf(Attributes['http.status_code'], ''), '?'), 1, 1), 'xx')))
```
Result (R02):
```text
10 rows, first 3:
t                    k    per_s  sum_per_s  avg_v     p50       p95       p99     
2026-12-15 22:21:00  2xx  1.159  0.003604   0.003109  0.002613  0.004964  0.05762 
2026-12-15 22:22:00  2xx  1.2    0.001775   0.001479  0.0025    0.00475   0.00495 
2026-12-15 22:23:00  2xx  1.383  0.002382   0.001722  0.002594  0.004928  0.008617
```

### R04 Operations (table) and the other protocols

`flagd` (Go, `http.server.request.duration` with `http.route`), 8 operations over the range:

```sql
@HISTT(MetricName = {metric:String}, Attributes['http.request.method'] || ' ' || Attributes['http.route'], toUInt16OrZero(coalesce(nullIf(Attributes['http.response.status_code'], ''), nullIf(Attributes['http.status_code'], ''), '0')) >= 500)
```
Result (R04):
```text
8 rows, first 4:
k                                             requests  per_s    error_ratio  avg_v      p50       p95       p99     
POST /flagd.…                                 2935      1.881    0            0.009608   0.002908  0.06292   0.2214  
POST /flagd.evaluation.v1.Service/ResolveAll  152       0.09744  0            0.001028   0.002517  0.004781  0.004983
POST /flagd.…                                 150       0.09615  0            3.787      3.82      5.357     9.643   
POST /ofrep/v1/evaluate/flags/{key}           57        0.03654  0            0.0003936  0.0025    0.00475   0.00495 
```

RPC server, legacy ms metric (`checkout`; `error_ratio` uses the gRPC code set, `grpc.health.v1.Health/Check` = 1 % `UNKNOWN`/`DEADLINE_EXCEEDED`, `PlaceOrder` 25 % = 4 of 16):

```sql
@HISTT(MetricName = {metric:String}, concat(Attributes['rpc.service'], '/', Attributes['rpc.method']), Attributes['error.type'] != '' OR Attributes['rpc.grpc.status_code'] IN ('2', '4', '12', '13', '14', '15'))
```
Result (R05):
```text
2 rows:
k                                    requests  per_s    error_ratio  avg_v  p50   p95    p99 
grpc.health.v1.Health/Check          96        0.06154  0.01042      37.08  22    107.5  260 
oteldemo.CheckoutService/PlaceOrder  16        0.01026  0.25         2087   1500  4667   4933
```

RPC server, new semconv in seconds (`product-catalog`, `error.type` carries the error; `ListProducts` 1.6 % = the `DEADLINE_EXCEEDED` and `INTERNAL` ones, the `CANCELLED` ones are not counted):

```sql
@HISTT(MetricName = {metric:String}, concat(Attributes['rpc.service'], '/', Attributes['rpc.method']), Attributes['error.type'] != '' OR Attributes['rpc.grpc.status_code'] IN ('2', '4', '12', '13', '14', '15'))
```
Result (R05_new):
```text
2 rows:
k                                             requests  per_s   error_ratio  avg_v   p50     p95     p99  
/oteldemo.ProductCatalogService/GetProduct    2235      1.433   0            0.6739  0.44    2.29    4.324
/oteldemo.ProductCatalogService/ListProducts  633       0.4058  0.0158       0.2631  0.1617  0.9632  2.214
```

HTTP client: operation = downstream host (`frontend` -> `otel-collector` (telemetry export, 46 % errors during the lab's collector restart), `shipping`, `169.254.169.254` (cloud metadata probe, 1 request, 100 % errors)):

```sql
@HISTT(MetricName = {metric:String}, coalesce(nullIf(Attributes['server.address'], ''), nullIf(Attributes['http.host'], ''), '(unknown)'), toUInt16OrZero(coalesce(nullIf(Attributes['http.response.status_code'], ''), nullIf(Attributes['http.status_code'], ''), '0')) >= 400 OR Attributes['error.type'] != '')
```
Result (R06):
```text
4 rows:
k                          requests  per_s     error_ratio  avg_v    p50       p95    p99  
otel-collector             488       0.3128    0.4611       0.2744   0.002773  2.926  4.733
shipping                   80        0.05128   0.0125       0.2882   0.009     3.125  5.5  
169.254.169.254            2         0.001282  1            0.06422  0.05      0.235  0.247
metadata.google.internal.  2         0.001282  1            0.683    0.075     2.35   2.47 
```

Legacy Python client metric in ms (`load-generator`):

```sql
@HISTT(MetricName = {metric:String}, coalesce(nullIf(Attributes['server.address'], ''), nullIf(Attributes['http.host'], ''), '(unknown)'), toUInt16OrZero(coalesce(nullIf(Attributes['http.response.status_code'], ''), nullIf(Attributes['http.status_code'], ''), '0')) >= 400 OR Attributes['error.type'] != '')
```
Result (R06_py):
```text
3 rows:
k               requests  per_s    error_ratio  avg_v  p50    p95   p99  
frontend-proxy  411       0.2635   0.01946      652.8  208.1  3408  6722 
flagd           58        0.03718  0            4.138  2.9    16.3  23.26
agent           36        0.02308  0            3937   3750   4875  4975 
```

### Fidelity (measured, range 22:20-22:46)

| Operation | Metric (this panel) | RAW spans (`SpanKind='Server'`) | Reading |
| --- | --- | --- | --- |
| cart `GetCart` | 651 req, avg 3.66 ms, p95 5.1 ms | 626 spans, avg 2.15 ms, p95 3.49 ms | count +4 % (metrics include requests up to the last export); avg +70 % because the first delta of a process is its whole history since start, warm-up requests included; **p95 5.1 ms is the interpolated edge of the first bucket (<= 5 ms): marked estimated** |
| product-catalog `GetProduct` | 2 235 req, avg 0.674 s, p95 2.29 s | 2 090 spans, avg 0.677 s, p95 1.915 s | count +7 %, avg -0.4 %, **p95 +20 % (the quantile falls inside the (1, 2.5] s bucket)** |
| checkout `PlaceOrder` | 16 req, avg 2 087 ms, p95 4 667 ms | 20 spans, avg 2 315 ms, p95 5 088 ms | count -20 % (a process killed between exports loses its last interval), avg -10 %, p95 -8 % |

Rules that follow: (1) quantiles are labelled `~` (estimated) always, and `<=`/`>=` when inside the first/last bucket; (2) the sample SDK default bounds (`0.005 ... 10` s, 14 bounds, or ms `0 ... 10000`, 15 bounds) give +-20 % at the 95th percentile in sparse buckets; use the spans-based Overview for exact latency; (3) the section header carries an info text "Estimated from histogram buckets"; (4) nothing is plotted for histograms with fewer than 5 explicit bounds or with an empty `ExplicitBounds` (lab: Java's `otel.sdk.exporter.operation.duration` has none: only count/avg).

**Edge cases:** (a) `flagd` sets `service.name` as a *metric attribute* too (`http.server.request.duration` attrs include `service.name`): ignored. (b) `http.server.active_requests` is an up-down counter with method/route attributes: not part of this section (kept in Kestrel/other panels). (c) A service with both HTTP and RPC server metrics (gRPC-over-HTTP/2 in .NET: lab `cart` reports `http.server.request.duration` with routes like `POST /oteldemo.CartService/GetCart`) shows both in the switch: the HTTP view is the more complete, the RPC one may be empty. (d) Histograms with bounds that differ between instances of one service cannot be merged: the `HISTT`/`HIST` `GROUP BY ... bd` keeps them apart, the panel then shows the group with most requests and a footer note.

---

## APM-MET-14 Database client and connection pools

**Section visible when** `has_db` (names starting `db.`). Lab: `accounting` (.NET Npgsql: `db.client.operation.duration` without operation name, `db.client.connection.count|max`, `db.client.operation.failed`, `npgsql.*`), `product-catalog` (Go `database/sql` instrumentation: `db.client.operation.duration` with `db.operation.name`, `db.system.name`, `error.type`; `db.sql.connection.open|max_open|wait|wait_duration|closed_*`).

| Id | Panel | Type | Source |
| --- | --- | --- | --- |
| D01 | Operations / s and latency by operation | line (req/s) + latency avg/p95 | `db.client.operation.duration` `@HIST` |
| D02 | Operations (table) | table: operation, ops, ops/s, error %, avg, p50, p95, p99 | `@HISTT`, `err = error.type != ''` |
| D03 | Connection pool (semconv / .NET) | line: idle, used, max | `db.client.connection.count` by `db.client.connection.state`, `db.client.connection.max` |
| D04 | Connection pool (Go `database/sql`) | line: open / idle, open / inuse, max open | `db.sql.connection.open` (gauge), `db.sql.connection.max_open` |
| D05 | Pool waits and closes / s | line | `db.sql.connection.wait`, `closed_max_idle`, `closed_max_idle_time`, `closed_max_lifetime` rates |

Operation label = `db.system.name + ' ' + db.operation.name`, `(all)` when no operation attribute. **Lab finding:** Go `otelsql` reports `db.operation.name` as the *driver method* (`sql.conn.query`, `sql.rows`, `sql.conn.reset_session`, `sql.conn.ping`), not SQL verbs, and `sql.rows` is row iteration time: the table is correct but its labels are not `SELECT`/`INSERT`; the info text says so. Npgsql (`accounting`) reports no operation name: one row `postgresql (all)`.

```sql
@HISTT(MetricName = {metric:String}, concat(Attributes['db.system.name'], ' ', coalesce(nullIf(Attributes['db.operation.name'], ''), '(all)')), Attributes['error.type'] != '')
```
Result (D02):
```text
4 rows:
k                                  requests  per_s     error_ratio  avg_v     p50        p95       p99    
postgresql sql.conn.query          2865      1.837     0            0.06756   0.028      0.4217    0.5991 
postgresql sql.rows                2865      1.837     0.001745     0.04351   0.008257   0.3642    0.4915 
postgresql sql.conn.reset_session  1887      1.21      0            0.001007  0.0006548  0.004543  0.02397
postgresql sql.conn.ping           2         0.001282  0            0.002805  0.003      0.0048    0.00496
```

```sql
@HISTT(MetricName = {metric:String}, concat(Attributes['db.system.name'], ' ', coalesce(nullIf(Attributes['db.operation.name'], ''), '(all)')), Attributes['error.type'] != '')
```
Result (D02_acc):
```text
1 rows:
k                 requests  per_s  error_ratio  avg_v      p50        p95       p99     
postgresql (all)  14014     8.983  0            0.0006007  0.0005415  0.002399  0.004501
```

D01 (same query, per-bucket):

```sql
@HIST(MetricName = {metric:String}, @K(concat(Attributes['db.system.name'], ' ', coalesce(nullIf(Attributes['db.operation.name'], ''), '(all)'))))
```
Result (D01):
```text
40 rows, first 3:
t                    k                         per_s     sum_per_s  avg_v    p50    p95     p99    
2026-12-15 22:21:00  postgresql sql.conn.ping  0.008327  2.356e-05  0.00283  0.003  0.0048  0.00496
2026-12-15 22:22:00  postgresql sql.conn.ping  0         0          NULL     NULL   NULL    NULL   
2026-12-15 22:23:00  postgresql sql.conn.ping  0         0          NULL     NULL   NULL    NULL   
```

Pools: D03 (`accounting`: `idle`, `used`, `max` lines; the `db.client.connection.max` series shows the configured limit as a dashed line), D04 (`product-catalog`; `max open = 0` means **unlimited** and is hidden, not drawn at 0), D05 (rates of the cumulative counters).

```sql
@LEVEL(otel_metrics_sum, MetricName IN ('db.client.connection.count','db.client.connection.max'), @K(if(MetricName = 'db.client.connection.max', 'max', coalesce(nullIf(Attributes['db.client.connection.state'], ''), 'connections'))), avg, sum, avg)
```
Result (D03):
```text
27 rows, first 3:
t                    k     value
2026-12-15 22:21:00  idle  1    
2026-12-15 22:22:00  idle  1    
2026-12-15 22:23:00  idle  1    
```

```sql
@LEVEL(otel_metrics_gauge, MetricName IN ('db.sql.connection.open','db.sql.connection.max_open'), @K(if(MetricName = 'db.sql.connection.max_open', 'max open', concat('open / ', Attributes['status']))), avg, sum, avg)
```
Result (D04):
```text
30 rows, first 3:
t                    k         value
2026-12-15 22:21:00  max open  0    
2026-12-15 22:22:00  max open  0    
2026-12-15 22:23:00  max open  0    
```

```sql
@RATE(otel_metrics_sum, MetricName IN ('db.sql.connection.wait','db.sql.connection.closed_max_idle','db.sql.connection.closed_max_idle_time','db.sql.connection.closed_max_lifetime'), @K(replaceOne(MetricName, 'db.sql.connection.', '')))
```
Result (D05):
```text
40 rows, first 3:
t                    k                per_s
2026-12-15 22:21:00  closed_max_idle  1.757
2026-12-15 22:22:00  closed_max_idle  1.554
2026-12-15 22:23:00  closed_max_idle  1.316
```

---

## APM-MET-15 Messaging: Kafka broker and consumer client

**Section visible when** names starting `kafka.` exist. Two flavours, decided per metric name (not per service):
- **Broker** (JMX metrics collected by the Java agent, lab service `kafka`): `kafka.message.count`, `kafka.request.count|failed|queue|time.total|time.50p|time.99p`, `kafka.network.io`, `kafka.partition.count|offline|underReplicated`, `kafka.lag.max`, `kafka.purgatory.size`, `kafka.isr.operation.count`, `kafka.leaderElection.unclean.count`, `kafka.controller.active.count`, `kafka.logs.flush.*`.
- **Consumer client** (`kafka.consumer.*`, 57 gauges + 27 counters on lab `fraud-detection`, attrs `client-id`, `messaging.kafka.cluster.id`, `topic`, `partition`). Producer (`kafka.producer.*`) and Kafka Streams names follow the same pattern and are not in the lab: the section lists them in the catalog and offers the same two panel shapes through "Add panel".

**Kibana:** nothing (Kafka JMX metrics would appear nowhere on the APM Metrics tab).

| Id | Panel | Source (table) | Unit |
| --- | --- | --- | --- |
| KB1 | Broker traffic: messages in/s, requests/s by type, failed requests/s by type | `kafka.message.count`, `kafka.request.count`, `kafka.request.failed` (sum, counters) rate | ops |
| KB2 | Network I/O by direction | `kafka.network.io` rate | binBps |
| KB3 | Request time p50 / p99 by request type | `kafka.request.time.50p|99p` (gauge, ms) | ms |
| KB4 | Controller, partitions, purgatory | `kafka.controller.active.count`, `kafka.partition.*`, `kafka.purgatory.size` (up-down) | short |
| KB5 | Max lag (replica) | `kafka.lag.max` (gauge) | short |
| KC1 | Consumer lag by topic / partition | `kafka.consumer.records_lag_max` (gauge) | short |
| KC2 | Consumer throughput | `kafka.consumer.records_consumed_rate`, `fetch_rate`, `commit_rate` (gauges, already rates) | ops |
| KC3 | Latency | `fetch_latency_avg|max`, `commit_latency_avg` (gauge, ms) | ms |
| KC4 | Assignment and polling | `assigned_partitions`, `last_poll_seconds_ago` | short, s |

Rules: Kafka's own rate gauges (`*_rate`, `*_avg`) are plotted as received (`@LEVEL`, avg); only the `*_total` counters are `@RATE`d. KB3 request types: `Produce`, `FetchConsumer`, `FetchFollower`. KB5 is **replica** lag (`kafka.lag.max`), not consumer-group lag (use KC1); the info text says so.

```sql
@RATE(otel_metrics_sum, MetricName IN ('kafka.message.count','kafka.request.count','kafka.request.failed'), @K(multiIf(MetricName = 'kafka.message.count', 'messages in', MetricName = 'kafka.request.count', concat('requests / ', Attributes['type']), concat('failed / ', Attributes['type']))))
```
Result (KB1):
```text
40 rows, first 3:
t                    k               per_s
2026-12-15 22:21:00  failed / fetch  0    
2026-12-15 22:22:00  failed / fetch  0    
2026-12-15 22:23:00  failed / fetch  0    
```

```sql
@RATE(otel_metrics_sum, MetricName = 'kafka.network.io', @K(Attributes['direction']))
```
Result (KB2):
```text
16 rows, first 3:
t                    k   per_s  
2026-12-15 22:21:00  in  5836   
2026-12-15 22:22:00  in  12256.3
2026-12-15 22:23:00  in  12285  
```

```sql
@LEVEL(otel_metrics_gauge, MetricName IN ('kafka.request.time.50p','kafka.request.time.99p'), @K(concat('p', extract(MetricName, '(\d+)p$'), ' / ', Attributes['type'])), avg, max, avg)
```
Result (KB3):
```text
48 rows, first 3:
t                    k                    value
2026-12-15 22:21:00  p50 / FetchConsumer  501  
2026-12-15 22:22:00  p50 / FetchConsumer  1    
2026-12-15 22:23:00  p50 / FetchConsumer  1    
```

```sql
@LEVEL(otel_metrics_sum, MetricName IN ('kafka.partition.count','kafka.partition.underReplicated','kafka.partition.offline','kafka.controller.active.count','kafka.purgatory.size'), @K(replaceOne(MetricName, 'kafka.', '')), avg, sum, avg)
```
Result (KB4):
```text
40 rows, first 3:
t                    k                        value
2026-12-15 22:21:00  controller.active.count  1    
2026-12-15 22:22:00  controller.active.count  1    
2026-12-15 22:23:00  controller.active.count  1    
```

```sql
@LEVEL(otel_metrics_gauge, MetricName = 'kafka.lag.max', @K('max lag (messages)'), avg, max, max)
```
Result (KB5):
```text
8 rows, first 3:
t                    k                   value
2026-12-15 22:21:00  max lag (messages)  0    
2026-12-15 22:22:00  max lag (messages)  0    
2026-12-15 22:23:00  max lag (messages)  0    
```

Consumer (`fraud-detection`; the lab flag `kafkaQueueProblems` keeps a backlog on topic `orders`: lag 7 766 draining to 7 526 over five minutes, then 20 449 after the 22:41 restart, a new consumer instance with a larger backlog; the cause is not visible in these metrics):

```sql
@LEVEL(otel_metrics_gauge, MetricName = 'kafka.consumer.records_lag_max', @K(concat(Attributes['topic'], ' / ', Attributes['partition'])), max, max, max)
```
Result (KC1):
```text
9 rows, first 4:
t                    k           value
2026-12-15 22:21:00  orders / 0  7766 
2026-12-15 22:22:00  orders / 0  7706 
2026-12-15 22:23:00  orders / 0  7646 
2026-12-15 22:24:00  orders / 0  7586 
```

```sql
@LEVEL(otel_metrics_gauge, MetricName IN ('kafka.consumer.records_consumed_rate','kafka.consumer.fetch_rate','kafka.consumer.commit_rate'), @K(replaceRegexpOne(replaceOne(MetricName, 'kafka.consumer.', ''), '_rate$', '')), avg, sum, sum)
```
Result (KC2):
```text
30 rows, first 3:
t                    k       value  
2026-12-15 22:21:00  commit  0.01667
2026-12-15 22:22:00  commit  0.04429
2026-12-15 22:23:00  commit  0.04434
```

```sql
@LEVEL(otel_metrics_gauge, MetricName IN ('kafka.consumer.fetch_latency_avg','kafka.consumer.fetch_latency_max','kafka.consumer.commit_latency_avg'), @K(replaceOne(MetricName, 'kafka.consumer.', '')), avg, avg, avg)
```
Result (KC3):
```text
13 rows, first 3:
t                    k                   value
2026-12-15 22:21:00  commit_latency_avg  51   
2026-12-15 22:22:00  commit_latency_avg  43.5 
2026-12-15 22:23:00  commit_latency_avg  59.5 
```

```sql
@LEVEL(otel_metrics_gauge, MetricName IN ('kafka.consumer.assigned_partitions','kafka.consumer.last_poll_seconds_ago'), @K(replaceOne(MetricName, 'kafka.consumer.', '')), avg, sum, max)
```
Result (KC4):
```text
20 rows, first 3:
t                    k                    value
2026-12-15 22:21:00  assigned_partitions  1    
2026-12-15 22:22:00  assigned_partitions  1    
2026-12-15 22:23:00  assigned_partitions  1    
```

---

## APM-MET-16 SDK health (collapsed section)

**Section visible when** any `otel.sdk.*` metric exists (lab: Go, Java and Python services; .NET, Node, others do not emit them). Shows whether the service's own telemetry reaches the collector; this is the panel that explains "missing data" complaints. Collapsed by default, with a red dot in the section header when there are failed exports in range.

| Id | Panel | Query | Unit |
| --- | --- | --- | --- |
| S01 | Telemetry exports / s by signal and result | `@RATE` of `otel.sdk.exporter.{span,metric_data_point,log}.exported`; `ok` / `failed` by `error.type != ''` | ops |
| S02 | Processor queue fill | `queue.size / queue.capacity` of `otel.sdk.processor.{span,log}.queue.*` per signal | percentunit |
| S03 | Export duration | `@HIST` of `otel.sdk.exporter.operation.duration` by `otel.component.name` (+ ` (failed)`) | s |

**Lab evidence.** S01 on `kafka` (Java): the **log** exporter fails at 0.7-0.95 exports/s for the whole 22:21-22:25 window (error `java.net.ConnectException` / `InterruptedIOException`: the collector had no logs pipeline then and rejected OTLP logs) and not at all after the 22:41 restart that added one. Every service also shows a short burst of failed exports in the first minute after a start while the collector is not yet reachable (Python: 1.0 span exports/s failing at 22:21 and 1.3/s at 22:41; Java log burst 37/s at 22:20 and 31/s at 22:42; error `ConnectionError`, `*errors.joinError` on Go). A user reading this panel sees the cause of missing data immediately; Kibana has nothing equivalent. The query below is the Python service's:

```sql
@RATE(otel_metrics_sum, MetricName IN ('otel.sdk.exporter.span.exported','otel.sdk.exporter.metric_data_point.exported','otel.sdk.exporter.log.exported'), @K(concat(splitByChar('.', MetricName)[4], ' / ', if(Attributes['error.type'] != '', 'failed', 'ok'))))
```
Result (S01_py):
```text
53 rows, first 3:
t                    k             per_s 
2026-12-15 22:21:00  log / failed  0.6547
2026-12-15 22:22:00  log / failed  0     
2026-12-15 22:23:00  log / failed  0     
```

S02 (`kafka`; spans queue is empty here, queues are drained each batch):

```sql
SELECT t, k, avg(fill) AS value FROM (
  SELECT t, k, inst, avgIf(v, MetricName LIKE '%queue.size') / nullIf(avgIf(v, MetricName LIKE '%queue.capacity'), 0) AS fill FROM (
    SELECT $__timeInterval(TimeUnix) AS t, splitByChar('.', MetricName)[4] AS k, $INST AS inst, MetricName, cityHash64(Attributes) AS sid, avg(Value) AS v
    FROM otel.otel_metrics_sum
    WHERE $SCOPE AND $__timeFilter(TimeUnix) AND MetricName IN ('otel.sdk.processor.span.queue.size', 'otel.sdk.processor.span.queue.capacity', 'otel.sdk.processor.log.queue.size', 'otel.sdk.processor.log.queue.capacity')
    GROUP BY t, k, inst, MetricName, sid)
  GROUP BY t, k, inst)
GROUP BY t, k ORDER BY k, t
```
Result (S02):
```text
10 rows, first 3:
t                    k    value
2026-12-15 22:20:00  log  0    
2026-12-15 22:21:00  log  0    
2026-12-15 22:22:00  log  0    
```

S03: Java's exporter-duration histogram has **no explicit bounds** (count and sum only), so only `avg` is plotted (p50/p95/p99 are NULL by the empty-bounds rule); Python's has 15:

```sql
@HIST(MetricName = 'otel.sdk.exporter.operation.duration', @K(concat(Attributes['otel.component.name'], if(Attributes['error.type'] != '', ' (failed)', ''))))
```
Result (S03):
```text
22 rows, first 2:
t                    k                         per_s   sum_per_s  avg_v     p50   p95   p99 
2026-12-15 22:42:00  otlp_http_log_exporter/0  0.1727  0.1244     0.72      NULL  NULL  NULL
2026-12-15 22:43:00  otlp_http_log_exporter/0  0.1333  0.0003329  0.002497  NULL  NULL  NULL
```

```sql
@HIST(MetricName = 'otel.sdk.exporter.operation.duration', @K(concat(Attributes['otel.component.name'], if(Attributes['error.type'] != '', ' (failed)', ''))))
```
Result (S03_py):
```text
53 rows, first 3:
t                    k                         per_s   sum_per_s  avg_v     p50    p95    p99 
2026-12-15 22:21:00  otlp_http_log_exporter/0  0.5895  0.08959    0.152     2.576  4.894  8.3 
2026-12-15 22:22:00  otlp_http_log_exporter/0  0.5658  0.001436   0.002538  2.5    4.75   4.95
2026-12-15 22:23:00  otlp_http_log_exporter/0  0.7147  0.002476   0.003464  2.5    4.75   4.95
```

---

## APM-MET-17 Metric catalog and custom panels

**Window of every sample in MET-17..19: `2026-12-16 06:20:00 .. 06:50:00` UTC (the newest 30 min when written, lab data from 2026-12-15 22:20 on), 60 s buckets unless stated.** Each service shows one live instance in this window (`payment` two Node workers); the instances of the 22:41 restart described in the caveat are outside it.

**Purpose.** Runtime dashboards (MET-07..11) and sections (MET-13..16) draw what we know about. The catalog answers "what does this service emit at all, and is any panel drawing it?" and turns any metric into a panel. It is also the content of the generic page (MET-12) and the source of the footer list `Not emitted by this service (N)` (MET-06).

**Kibana:** nothing. The tab shows a fixed Lens dashboard; to see another metric the user leaves for Discover or builds a Lens chart by hand with `Field jvm.xxx was not found` as the only hint.

### Entry points and layout

- Entry: footer link `Metric catalog`, overflow menu `Metric catalog`, button `Add panel` (opens the catalog with the `Add as panel` column emphasised), URL `cat=1`. Presentation: **right flyout** (Grafana `Drawer`, width 60 % / min 520 px, `Esc` closes, same chrome as Observe's document flyout); on the generic page (MET-12 rule 5) the same component renders inline as a section titled `Metric catalog` without the close button.
- Header: title `Metric catalog - {svc}`, count `41 metrics · 81 series`, a muted line `Search bar and filters on the page do not apply here. Instance and environment do.` (the catalog answers what exists: it honours `inst` and `environment` through `$SCOPE` and ignores `q` / `filters`, otherwise a metric-attribute condition would hide metrics that lack the attribute).
- Toolbar: search box (placeholder `Search name, description, unit, scope`, URL `cq`), group chips with counts `All 41 · Runtime 12 · Messaging 19 · SDK health 10` (single-select; `All` default), type multi-select (`Gauge`, `Up-down counter`, `Counter`, `Histogram`), switch `Not drawn only` (rows whose `In panel` is empty: the discovery view), column sort (click header; default group order then name).
- Table, virtualised, 40 px rows, columns:

| Column | Content |
| --- | --- |
| Metric | name (mono, ellipsis, full name in tooltip) + one-line `MetricDescription` below in muted text; click opens the detail pane (`cm`) |
| Group | chip `Runtime` / `Requests` / `Database` / `Messaging` / `SDK health` / `System` / `Other` (rule below) |
| Type | icon + label `Gauge`, `Up-down counter`, `Counter`, `Histogram` (from the table and `IsMonotonic`); tooltip names the table |
| Unit | `MetricUnit` as emitted (`By`, `s`, `{thread}`, empty shown `-`) |
| Series | distinct (`Attributes`, instance) pairs in range; `>1000` shows a warning chip `high cardinality` |
| Points | rows in range |
| Last seen | relative (`12 s ago`), absolute in tooltip; muted `stale` when older than 3 export intervals before the service's newest point (the metric stopped being reported) |
| In panel | chips with the ids of the dashboard / section panels that draw it (`J03`, `J04`, `R01`), computed client-side from the resolved panel list; empty means no panel draws it; custom panels show `cp` chips |
| (actions) | `Add as panel` (primary, icon button), `...` menu: `Copy name`, `Copy SQL` (the preview query), `Explore points in Discover` (only with a data view on the table, as in MET-06) |

- **Detail pane** (inside the flyout, replaces the table, breadcrumb `Catalog / jvm.memory.used`, URL `cm`): description, type, unit, scope(s), first/last seen, temporality (`cumulative`, from `AggregationTemporality`), histogram bounds (count and first/last bound), then the **attribute keys** table (probe `M17d`): key, distinct values, up to 5 sample values (click a value adds a pill filter `Attributes.<key> : <value>` to the page and closes the flyout), `points`. Keys with more than 10 distinct values carry `high cardinality`. Below: resource attributes seen (host, container, instance, language) as chips. Buttons: `Add as panel`, `Open in Discover`.
- States: loading skeleton rows; `No metrics match "xyz"` with `Clear search`; service without non-derived metrics -> the MET-12 rule 6 empty state, never an empty table; truncated (500 rows) -> footer `Showing the first 500 of N. Search to narrow.` and search becomes server-side (below).

### Probe M01: the catalog query

(Sample ids `M17_*`, `L0*`, `C0*`, `I0*` in this and the next two sections name the harness runs of `spec/q`, window above.)

One round trip over the three tables for one service (sort-key prefix `ServiceName, MetricName`), derived rows excluded as everywhere. `kind` splits the sum table by `IsMonotonic`. Group is a prefix rule and is only a first guess: the client refines it (a `process.*` name is `Runtime` only when the service has a runtime dashboard that claims it, else `Other`; claim list in MET-12).

```sql
SELECT multiIf(startsWith(MetricName, 'jvm.') OR startsWith(MetricName, 'dotnet.') OR MetricName = 'go.goroutine.count' OR startsWith(MetricName, 'go.') OR startsWith(MetricName, 'v8js.') OR startsWith(MetricName, 'nodejs.') OR startsWith(MetricName, 'cpython.') OR startsWith(MetricName, 'process.'), 'Runtime',
               MetricName LIKE 'http.%' OR MetricName LIKE 'rpc.%' OR startsWith(MetricName, 'kestrel.') OR startsWith(MetricName, 'aspnetcore.'), 'Requests',
               startsWith(MetricName, 'db.') OR startsWith(MetricName, 'npgsql.'), 'Database',
               startsWith(MetricName, 'kafka.'), 'Messaging',
               startsWith(MetricName, 'otel.sdk.'), 'SDK health',
               startsWith(MetricName, 'system.'), 'System',
               'Other') AS grp,
       MetricName AS metric, any(kind) AS kind, any(MetricUnit) AS unit, uniqExact(sid) AS series, count() AS points, max(TimeUnix) AS last_seen, any(ScopeName) AS scope
FROM (
  SELECT 'gauge' AS kind, ScopeName, MetricName, MetricUnit, TimeUnix, cityHash64(Attributes, $INST) AS sid, ServiceName, ResourceAttributes FROM otel.otel_metrics_gauge
  UNION ALL SELECT if(IsMonotonic, 'counter', 'updown'), ScopeName, MetricName, MetricUnit, TimeUnix, cityHash64(Attributes, $INST), ServiceName, ResourceAttributes FROM otel.otel_metrics_sum
  UNION ALL SELECT 'histogram', ScopeName, MetricName, MetricUnit, TimeUnix, cityHash64(Attributes, $INST), ServiceName, ResourceAttributes FROM otel.otel_metrics_histogram)
WHERE $SCOPE AND $__timeFilter(TimeUnix) AND ScopeName NOT IN ('spanmetricsconnector', 'servicegraphconnector')
GROUP BY MetricName ORDER BY grp, metric LIMIT 500
```
Result (M17_kafka):
```text
41 rows, first 6:
grp        metric                              kind     unit           series  points  last_seen            scope               
Messaging  kafka.controller.active.count       updown   {controllers}  1       30      2026-12-16 06:49:48  io.opentelemetry.jmx
Messaging  kafka.isr.operation.count           updown   {operations}   2       60      2026-12-16 06:49:48  io.opentelemetry.jmx
Messaging  kafka.lag.max                       gauge    {messages}     1       30      2026-12-16 06:49:48  io.opentelemetry.jmx
Messaging  kafka.leaderElection.unclean.count  counter  {elections}    1       30      2026-12-16 06:49:48  io.opentelemetry.jmx
Messaging  kafka.logs.flush.Count              counter  ms             1       30      2026-12-16 06:49:48  io.opentelemetry.jmx
Messaging  kafka.logs.flush.time.50p           gauge    ms             1       30      2026-12-16 06:49:48  io.opentelemetry.jmx
```

The window gave 41 names (Runtime 12, Messaging 19, SDK health 10), the same 41 as the run of 2026-12-15 (one process, new instance id `80101b2b...`). `Series` 8 for `jvm.memory.used` = 8 pools of one instance; after a restart inside the range it would double (old and new instance), which is the honest count of series in range.

Business metrics land in `Other` (MET-12 auto panels):

```text
1 rows:
grp    metric                             kind     unit  series  points  last_seen            scope                    
Other  demo.exchange.conversions_counter  counter        3       90      2026-12-16 06:49:29  demo.exchange.conversions
```

A service whose only rows are derived (`frontend-web`, `image-provider`, `telemetry-docs` in the lab) returns:

```text
0 rows:
grp  metric  kind  unit  series  points  last_seen  scope
(0 rows)
```

Lab scale for sizing (distinct names / series per service, all services, same window): the busiest are

```sql
SELECT service, count() AS metric_names, sum(series) AS series, max(last_seen) AS last_seen FROM (
  SELECT ServiceName AS service, MetricName, uniqExact(cityHash64(Attributes, ResourceAttributes['service.instance.id'])) AS series, max(TimeUnix) AS last_seen
  FROM (SELECT ServiceName, MetricName, Attributes, ResourceAttributes, TimeUnix FROM otel.otel_metrics_gauge WHERE $__timeFilter(TimeUnix) AND ScopeName NOT IN ('spanmetricsconnector', 'servicegraphconnector')
        UNION ALL SELECT ServiceName, MetricName, Attributes, ResourceAttributes, TimeUnix FROM otel.otel_metrics_sum WHERE $__timeFilter(TimeUnix) AND ScopeName NOT IN ('spanmetricsconnector', 'servicegraphconnector')
        UNION ALL SELECT ServiceName, MetricName, Attributes, ResourceAttributes, TimeUnix FROM otel.otel_metrics_histogram WHERE $__timeFilter(TimeUnix) AND ScopeName NOT IN ('spanmetricsconnector', 'servicegraphconnector'))
  WHERE ServiceName != '' GROUP BY service, MetricName)
GROUP BY service ORDER BY series DESC LIMIT 6
```
```text
6 rows:
service          metric_names  series  last_seen          
load-generator   50            422     2026-12-16 06:49:51
fraud-detection  107           161     2026-12-16 06:49:35
payment          17            142     2026-12-16 06:49:31
flagd            12            113     2026-12-16 06:49:29
checkout         39            88      2026-12-16 06:49:13
kafka            41            81      2026-12-16 06:49:48
```

`fraud-detection` has 107 names (Kafka consumer client), `load-generator` 422 series (psutil per CPU / disk / NIC); the largest single metric has 80 series (`system.cpu.utilization`, 1 per CPU per state). The 500-row cap and the 1000-series warning are more than 10x above the lab maximum (107 names, 80 series).

**Rules.**
1. Row key is (`MetricName`, kind). The lab never has one name in two tables, but a name under several instrumentation scopes is common (`otel.sdk.exporter.operation.duration` has 2-3 scopes on 6 services; `frontend` `http.client.request.duration` has 2): the row aggregates them and `Scope` shows the first with a `+N` badge. A name with two kinds (a library changed gauge to counter) is two rows.
2. `MetricUnit` can legitimately differ between instances during a rollout; the row shows the most frequent and a `mixed units` chip when `uniqExact(MetricUnit) > 1` (probe `M17g` below found no multi-unit or multi-kind metric in the lab; its 7 rows are multi-scope names).
3. The `Not emitted by this service (N)` list of MET-06 is `expected names of the resolved dashboards and sections` minus the names of this probe; no extra query. A name found here but absent from the 72 h retention cannot exist, so one probe also serves "never emitted".
4. Sections of MET-01 are shown from `DISP`; the catalog is the only place that lists unclaimed names, so a metric never disappears from the UI.

```sql
SELECT ServiceName AS service, MetricName AS metric, groupUniqArray(kind) AS kinds, groupUniqArray(MetricUnit) AS units, uniqExact(ScopeName) AS scopes
FROM (SELECT 'gauge' AS kind, ServiceName, MetricName, MetricUnit, ScopeName FROM otel.otel_metrics_gauge WHERE $__timeFilter(TimeUnix) AND ScopeName NOT IN ('spanmetricsconnector', 'servicegraphconnector')
      UNION ALL SELECT if(IsMonotonic, 'counter', 'updown'), ServiceName, MetricName, MetricUnit, ScopeName FROM otel.otel_metrics_sum WHERE $__timeFilter(TimeUnix) AND ScopeName NOT IN ('spanmetricsconnector', 'servicegraphconnector')
      UNION ALL SELECT 'histogram', ServiceName, MetricName, MetricUnit, ScopeName FROM otel.otel_metrics_histogram WHERE $__timeFilter(TimeUnix) AND ScopeName NOT IN ('spanmetricsconnector', 'servicegraphconnector'))
WHERE ServiceName != '' GROUP BY service, metric HAVING length(kinds) > 1 OR length(units) > 1 OR scopes > 1 ORDER BY service, metric LIMIT 10
```
Result (M17g):
```text
7 rows:
service          metric                                kinds          units  scopes
ad               otel.sdk.exporter.operation.duration  ['histogram']  ['s']  3     
checkout         otel.sdk.exporter.operation.duration  ['histogram']  ['s']  3     
fraud-detection  otel.sdk.exporter.operation.duration  ['histogram']  ['s']  3     
frontend         http.client.request.duration          ['histogram']  ['s']  2     
kafka            otel.sdk.exporter.operation.duration  ['histogram']  ['s']  2     
product-catalog  otel.sdk.exporter.operation.duration  ['histogram']  ['s']  3     
recommendation   otel.sdk.exporter.operation.duration  ['histogram']  ['s']  3     
```

### Search

Client-side over the loaded rows: case-insensitive, whitespace-separated tokens ANDed, each token matched against name, description, unit and scope (`memory` finds 4 `jvm.memory.*`). When the probe was truncated at 500 the same text goes to the server (ILIKE on name / description, equality on unit), limit 500:

```sql
SELECT multiIf(startsWith(MetricName, 'jvm.') OR startsWith(MetricName, 'dotnet.') OR MetricName = 'go.goroutine.count' OR startsWith(MetricName, 'go.') OR startsWith(MetricName, 'v8js.') OR startsWith(MetricName, 'nodejs.') OR startsWith(MetricName, 'cpython.') OR startsWith(MetricName, 'process.'), 'Runtime',
               MetricName LIKE 'http.%' OR MetricName LIKE 'rpc.%' OR startsWith(MetricName, 'kestrel.') OR startsWith(MetricName, 'aspnetcore.'), 'Requests',
               startsWith(MetricName, 'db.') OR startsWith(MetricName, 'npgsql.'), 'Database',
               startsWith(MetricName, 'kafka.'), 'Messaging',
               startsWith(MetricName, 'otel.sdk.'), 'SDK health',
               startsWith(MetricName, 'system.'), 'System',
               'Other') AS grp,
       MetricName AS metric, any(kind) AS kind, any(MetricUnit) AS unit, any(MetricDescription) AS description, uniqExact(sid) AS series, count() AS points, max(TimeUnix) AS last_seen, any(ScopeName) AS scope
FROM (
  SELECT 'gauge' AS kind, ScopeName, MetricName, MetricUnit, MetricDescription, TimeUnix, cityHash64(Attributes, $INST) AS sid, ServiceName, ResourceAttributes FROM otel.otel_metrics_gauge
  UNION ALL SELECT if(IsMonotonic, 'counter', 'updown'), ScopeName, MetricName, MetricUnit, MetricDescription, TimeUnix, cityHash64(Attributes, $INST), ServiceName, ResourceAttributes FROM otel.otel_metrics_sum
  UNION ALL SELECT 'histogram', ScopeName, MetricName, MetricUnit, MetricDescription, TimeUnix, cityHash64(Attributes, $INST), ServiceName, ResourceAttributes FROM otel.otel_metrics_histogram)
WHERE $SCOPE AND $__timeFilter(TimeUnix) AND ScopeName NOT IN ('spanmetricsconnector', 'servicegraphconnector')
  AND ({metric:String} = '' OR MetricName ILIKE concat('%', {metric:String}, '%') OR MetricDescription ILIKE concat('%', {metric:String}, '%') OR MetricUnit = {metric:String})
GROUP BY MetricName ORDER BY grp, metric LIMIT 500
```
Result (M17_search):
```text
4 rows:
grp      metric                         kind    unit  description                        series  points  last_seen            scope                                   
Runtime  jvm.memory.committed           updown  By    Measure of memory committed.       8       240     2026-12-16 06:49:48  io.opentelemetry.runtime-telemetry-java8
Runtime  jvm.memory.limit               updown  By    Measure of max obtainable memory.  7       210     2026-12-16 06:49:48  io.opentelemetry.runtime-telemetry-java8
Runtime  jvm.memory.used                updown  By    Measure of memory used.            8       240     2026-12-16 06:49:48  io.opentelemetry.runtime-telemetry-java8
Runtime  jvm.memory.used_after_last_gc  updown  By    Measure of m…                      3       90      2026-12-16 06:49:48  io.opentelemetry.runtime-telemetry-java8
```

Search is debounced 250 ms, written to `cq`, and highlights matches in name and description. `/` focuses the box (Observe shortcut).

### Metric detail: attribute keys (probe M17d)

The table is chosen from the row's type (`otel_metrics_gauge|sum|histogram`); `{metric}` and `{svc}` are parameters (never concatenated).

```sql
SELECT k AS attribute, uniqExact(v) AS distinct_values, groupUniqArray(5)(v) AS sample_values, count() AS points
FROM otel.{table} ARRAY JOIN mapKeys(Attributes) AS k, mapValues(Attributes) AS v
WHERE $SCOPE AND $__timeFilter(TimeUnix) AND MetricName = {metric:String}
GROUP BY k ORDER BY distinct_values, k LIMIT 50
```

Results (up-down `jvm.memory.used`, business counter `quotes`, gauge `system.memory.utilization`):

```text
2 rows:
attribute             distinct_values  sample_values        points
jvm.memory.type       2                ['heap','non_heap']  240   
jvm.memory.pool.name  8                ['Eden Space…        240   
```
```text
1 rows:
attribute        distinct_values  sample_values              points
number_of_items  29               ['10','12','13','1','11']  859   
```
```text
1 rows:
attribute  distinct_values  sample_values             points
state      3                ['free','used','cached']  90    
```

Lab findings: (a) `jvm.memory.pool.name` has 8 values (5 shown) and the pool names contain quotes (`CodeHeap 'non-nmethods'`): sample values are escaped in the UI and arrive as bind parameters in filters. (b) `quotes.number_of_items` has **29** distinct values in 30 min (17 in the 25 min of 2026-12-15): unbounded growth, so it is never a default split. (c) The attribute of `system.memory.utilization` is `state` (`free`, `used`, `cached`), not the semconv `system.memory.state`: key names come from this probe, never from a hard-coded list (the earlier re-base doc used the semconv name and would return an empty series).

### Add as panel (custom panels)

Flow: `Add as panel` on a row (or on the detail pane) opens the panel editor drawer: left form, right live preview (Grafana `timeseries` through `PanelRenderer`, the same renderer as every panel). `Save` adds the panel to the `Custom` section (MET-01 item 4) and closes. A panel's menu has `Duplicate to custom` for dashboard panels (copies its definition to `Custom`, editable) and custom panels have `Edit`, `Delete`.

**Form** (all values validated; defaults from the auto panel rule of MET-12):

| Field | Control | Default / rule |
| --- | --- | --- |
| Title | text, <= 120 chars | metric name; the description becomes the info text |
| Metric | read-only chip | the catalog row (changeable: opens the catalog) |
| Show | segmented, per kind | gauge: `Average` `Min` `Max`; up-down: `Level` (sum of series of one instance, average over instances: `@LEVEL ... avg, sum, avg`) or `Average`; counter: `Rate per second` `Rate per minute` `Total increase in range`; histogram: any of `Rate`, `Average`, `p50`, `p95`, `p99` (multi, default `Rate` + `Average`) |
| Split by | combobox of attribute keys from probe M17d, plus `Instance`, `None` | auto rule: the key with the fewest distinct values between 2 and 10 (`jvm.memory.type` 2, `demo.exchange.to` 3, `state` 3); none when no key qualifies (`quotes`: 29 -> `None`) |
| Top | number 1-10 | 10, rest grouped as `Other` for additive quantities only |
| Visualization | `Line` `Area (stacked)` `Bars` `Stat` `Table` | `Line`; counters with `Total increase` default `Stat`; `Table` = last value per split |
| Unit | combobox, Grafana units | from `MetricUnit` (MET-06 map); `{x}` units -> `short` |
| Filters | pill editor, same as the KQL bar | none (the page `q` still applies at render time, as for every panel) |
| Scope | radio `This service` / `All services` | `This service` |

**SQL generated per kind** (the macros of MET-03; `Show` picks the macro). Samples, window above:

Counter (`@RATE`, split `demo.exchange.to`, service `currency`; 3 series x 30 buckets):

```sql
@RATE(otel_metrics_sum, MetricName = 'demo.exchange.conversions_counter', @K(Attributes['demo.exchange.to']))
```
Result (C01):
```text
90 rows, first 4:
t                    k    per_s
2026-12-16 06:20:00  CAD  0    
2026-12-16 06:21:00  CAD  0    
2026-12-16 06:22:00  CAD  0    
2026-12-16 06:23:00  CAD  0    
```

Up-down counter (`@LEVEL`, `jvm.memory.used` split `jvm.memory.type`; pools summed within an instance):

```sql
@LEVEL(otel_metrics_sum, MetricName = 'jvm.memory.used', @K(Attributes['jvm.memory.type']), avg, sum, avg)
```
Result (C02):
```text
60 rows, first 4:
t                    k     value    
2026-12-16 06:20:00  heap  336182504
2026-12-16 06:21:00  heap  350765344
2026-12-16 06:22:00  heap  255746904
2026-12-16 06:23:00  heap  272592504
```

Gauge (`@LEVEL`, `system.memory.utilization` split `state`; `Average`, 3 series):

```sql
@LEVEL(otel_metrics_gauge, MetricName = 'system.memory.utilization', @K(Attributes['state']), avg, avg, avg)
```
Result (C03):
```text
90 rows, first 4:
t                    k       value 
2026-12-16 06:20:00  cached  0.3244
2026-12-16 06:21:00  cached  0.3143
2026-12-16 06:22:00  cached  0.3242
2026-12-16 06:23:00  cached  0.3182
```

Histogram (`@HIST`, `jvm.gc.duration` split `jvm.gc.name`; `Rate` + `Average` + percentiles requested):

```sql
@HIST(MetricName = 'jvm.gc.duration', @K(Attributes['jvm.gc.name']))
```
Result (C04):
```text
60 rows, first 4:
t                    k     per_s    sum_per_s  avg_v  p50    p95     p99   
2026-12-16 06:20:00  Copy  0        0          NULL   NULL   NULL    NULL  
2026-12-16 06:21:00  Copy  0        0          NULL   NULL   NULL    NULL  
2026-12-16 06:22:00  Copy  0.01667  0.0005167  0.031  0.055  0.0955  0.0991
2026-12-16 06:23:00  Copy  0        0          NULL   NULL   NULL    NULL  
```

The first bucket of a rate is plotted (baseline 0 from `StartTimeUnix` when the series was born in range, MET-03); empty histogram buckets return NULL (no `0 ms` latency). Histograms with fewer than 5 explicit bounds get `Rate` and `Average` only (percentile options disabled with the reason, MET-13 rule 4).

**Definition object** (what is stored, version 1; everything is untrusted on read):

```json
{ "id": "cp_1765868401234_k3f9", "title": "Conversions by currency", "metric": "demo.exchange.conversions_counter",
  "kind": "counter", "show": ["rate_s"], "split": { "from": "attributes", "key": "demo.exchange.to" }, "top": 10,
  "viz": "line", "unit": "short", "filters": [], "created": "2026-12-16T06:50:00Z" }
```

`kind` is re-resolved from the catalog at render time (a metric that changed type shows the Unsupported state of MET-06 with `Edit`), `show` in `rate_s|rate_min|increase|avg|min|max|level|count_s|avg_v|p50|p95|p99`, `split.from` in `attributes|resource|instance`, `viz` in `line|area|bar|stat|table`. Limits: 50 panels per scope, title 120, metric 200, key 200, 10 filters, whole payload <= 64 KB; unknown keys dropped.

### Persistence of custom panels

| Option | Shared | Needs | Verdict |
| --- | --- | --- | --- |
| Browser `localStorage` | no, per browser | nothing | **fallback only**: used when the shared write is refused; flagged in the section header `Saved in this browser only` |
| Plugin `jsonData` | yes | admin to write | no: users cannot save, and jsonData is rewritten as a whole |
| **Grafana dashboard saved object** | yes, with Grafana permissions, audit, versions | dashboard create right | **chosen**: the same store Observe uses for shared saved searches (DECISIONS D50, D61) |

Shape: one dashboard per scope, tagged `observe-apm-metric-panels`, in the existing Observe folder when it can be written (General otherwise, as D61), title `APM metric panels - {svc}` (or `... - all services`), uid `apmmp_<hash of svc>` so lookup is a GET by uid (no search), payload in a custom top-level field `observeApmPanels: { version: 1, service, panels: [definition...] }`, the dashboard's `panels` array left empty (so Grafana's dashboard list shows an empty dashboard rather than a second source of truth; see open question O-3 for mirroring). Reads: one GET per tab open (cached per session, revalidated on `Custom` section expand); writes use Grafana's optimistic `version` lock, `412` shows `Someone else changed these panels. Reload` with a diff-free merge by `id`. `All services` panels render on every service that emits the metric; a panel whose metric is absent shows nothing (no empty card), listed under `Not emitted`.

Edge cases: (a) a user without dashboard rights sees `Custom` read-only for shared panels and can still add browser-local ones; (b) deleting the service's last panel deletes the dashboard; (c) a renamed service keeps its old dashboard (no migration); (d) the `view=cp_...` link works for any viewer who can read the dashboard; (e) the definition never holds SQL: SQL is always regenerated from the definition, so a tampered payload can only choose names and enums that pass through the cleaners and bind parameters.

---

## APM-MET-18 Edit in Visualize (fidelity tiers)

Samples: window of MET-17 (`06:20-06:50`), service and bucket in each title. The hand-off code is `src/lens/handoff.ts` (`visualizeUrl`, read-only here) plus the APM wrapper pattern of `src/apm/handoff.ts`; nothing below changes either.

**Kibana:** `Edit visualization in Lens` opens the same Lens state the panel renders, so the numbers are identical by construction. **We:** panels are SQL (macros of MET-03), Visualize is a different compiler (`src/lens/compile.ts`: one table, date histogram + terms + Lens functions). A panel can therefore only be handed off when its meaning can be expressed in Lens, and the product says how well, per panel, before the click.

### Menu item and tiers

Panel menu entry `Edit in Visualize` (MET-06 menu) carries a tier badge in the item and the same text in the tooltip:

| Tier | Badge | Meaning | Visualize shows |
| --- | --- | --- | --- |
| Exact | none | same series, same values (to float rounding) | no note |
| Approximate | `~` | same shape, values differ in stated ways | note strip under the toolbar listing the differences |
| Partial | `partial` | some series / columns cannot be expressed and are dropped | note strip listing what was dropped |
| Not available | item disabled | cannot be expressed or no data view | tooltip with the reason |

The note strip reuses `PanelImportNote` (kind `partial`, a `notes` list), so the wording and look match `Edit in Visualize` of dashboard panels (LENS-SAVE-02): `Opened from APM metrics: <panel title>. Not carried over: ...`. The tier is **computed, not hand-tagged**: from the panel's macro and the current state (instances, bucket, export interval), shown in the panel info text as well.

**Prerequisite: data views.** Visualize reads one table through a data view. The three metric tables each need one: plugin setting `apm.metricsViewIds: { gauge, sum, histogram }` (like `tracesViewId` / `logsViewId` in `src/apm/settings.ts`; unset = the first shared view on a table named `otel_metrics_gauge|sum|histogram`, same `pickView` rule). Time field `TimeUnix`, metric column `Value` (number), maps `Attributes` / `ResourceAttributes` published as fields. A missing view disables the item: `No data view on otel_metrics_sum. Add one in Settings > APM.` (open question O-1).

### What goes into the URL

`visualizeUrl(context, lens)` = `/a/poortuna-clickhouse-observe-app/visualize?` + `encodeLogsState` params (`q`, `filters`, `from`, `to`, `ds`; no `cols`, no `interval`, no `bd`) + `lens=<JSON of LensState>`.

| Panel state | Becomes |
| --- | --- |
| time range | `from`, `to` copied raw (relative strings stay relative: `now-30m`) |
| service | pill `ServiceName = {svc}` (as `handoffContext` does for traces) |
| derived rows | pill `ScopeName != spanmetricsconnector` (MET-03: otherwise the phantom instance of the spanmetrics rows enters) |
| metric name(s) | KQL `MetricName : "jvm.cpu.time"` (several: `MetricName : ("a" or "b")`) in `q`, ANDed with the page `q` |
| page `q` / `filters` | appended to `q` / `filters` (resource and metric attributes keep the dotted names: `Attributes.jvm.memory.type : heap`, `ResourceAttributes.host.name`) |
| `inst` | KQL on the source key of the instance (`ResourceAttributes.service.instance.id : (...)`, or `host.name` / `container.id` by the chip); `(unnamed)` cannot be expressed: dropped and noted |
| `environment` | `ResourceAttributes.deployment.environment.name : "{env}"` |
| bucket | `date_histogram` on `TimeUnix`, `interval` = the export interval (`1m`) when the bucket is a multiple of it (see Exact rule below), never `auto` |
| split by attribute | `terms` bucket, `field` = SQL expression (`Attributes['jvm.memory.type']`), `size` <= 10, `other: true` for stacked additive panels |
| split by instance | `terms` on the instance source expression, size 10 |
| metric | `MetricDim` on `Value`: `avg` / `sum` / `max` / `min` / `percentile` / `counter_rate` (`normalize: 's'`) / `formula` |
| unit | `format`: `By` -> bytes, `percentunit` -> percent, `s`/`ms` -> duration (`durationUnit`), else number |
| chart | `timeseries` line -> `line`, stacked area -> `area` + `subType: stacked`, bars -> `bar`, stat -> `metric`, table -> `table` |
| series colours, legend calcs, dashed `limit` style | not carried (Visualize's palette hashes the value the same way, so colours of equal values match) |

Worked example, J11 `CPU time (cores used)` of `kafka` (counter; decoded parameters, URL-encoding omitted):

```text
/a/poortuna-clickhouse-observe-app/visualize
  ?q=MetricName : "jvm.cpu.time"
  &filters=[{"id":"p1","field":"ServiceName","op":"=","value":"kafka"}]
  &from=now-30m&to=now&ds=<sum table data view id>
  &lens={"chartType":"line","buckets":[{"kind":"date_histogram","id":"b1","field":"TimeUnix","label":"TimeUnix","interval":"1m"}],
         "metrics":[{"kind":"metric","id":"m1","op":"counter_rate","field":"Value","fieldLabel":"Value","numeric":true,"normalize":"s","name":"CPU cores used"}]}
```

(719 characters encoded; J03 heap memory with three metric names and a heap-type condition is 936. The `lens` JSON of a panel is far below the 16 000 character cap that `observeVisualize` uses for dashboard panels.) The link opens in the same tab (APM state lives in the URL, Back returns); ctrl/cmd-click opens a new tab.

### Tier by panel kind (rules, with lab evidence)

Evidence queries compute what Visualize computes (the Lens SQL of `calc.ts`: `counter_rate` = increase of `max(Value)` per bucket divided by the bucket length, first bucket empty, a drop read as a reset) next to the panel's own macro, same window.

**1. Gauge level, no sum within an instance (J02, Y02, Y03, P03, G05, G06, KB3, KB5, KC1, KC3): Exact** when every series has the same number of points per bucket (always true when the bucket equals the export interval). `@LEVEL(... avg, avg, avg)` of `nodejs.eventloop.utilization` on `payment` (two instances) vs Lens `avg(Value)`:

Spec macro, then the Lens-equivalent query:

```sql
@LEVEL(otel_metrics_gauge, MetricName = 'nodejs.eventloop.utilization', @K('event loop utilization'), avg, avg, avg)
```
Result (L03s):
```text
30 rows, first 3:
t                    k                       value   
2026-12-16 06:20:00  event loop utilization  0.001666
2026-12-16 06:21:00  event loop utilization  0.001376
2026-12-16 06:22:00  event loop utilization  0.001433
```
```sql
SELECT $__timeInterval(TimeUnix) AS t, 'event loop utilization' AS k, avg(Value) AS lens_avg
FROM otel.otel_metrics_gauge WHERE $SCOPE AND $__timeFilter(TimeUnix) AND MetricName = 'nodejs.eventloop.utilization'
GROUP BY t, k ORDER BY t
```
Result (L03):
```text
30 rows, first 3:
t                    k                       lens_avg
2026-12-16 06:20:00  event loop utilization  0.001666
2026-12-16 06:21:00  event loop utilization  0.001376
2026-12-16 06:22:00  event loop utilization  0.001433
```

Identical to the last digit. With a longer bucket the spec averages per series first and Lens averages points: equal unless series report unequal counts (a 5-minute instance next to a 1-minute one: `Approximate`, note `values averaged per point, not per instance`).

**2. Up-down with pools summed (J03, J04, J07, G02, Y04, N05): Exact only for one instance at bucket = export interval; otherwise Approximate.** Lens has no "sum within instance, then average across instances"; the hand-off uses `sum(Value)` with `interval = export interval`. Spec macro `@LEVEL(..., avg, sum, avg)` vs Lens `sum` / `avg` on `kafka` `jvm.memory.used` heap (one instance, 3 pools, 06:20 bucket):

Spec (`C02`, 60 s) then Lens (`L04`, 60 s):

```text
60 rows, first 2:
t                    k     value    
2026-12-16 06:20:00  heap  336182504
2026-12-16 06:21:00  heap  350765344
```
```sql
SELECT $__timeInterval(TimeUnix) AS t, Attributes['jvm.memory.type'] AS k, avg(Value) AS lens_avg, sum(Value) AS lens_sum
FROM otel.otel_metrics_sum WHERE $SCOPE AND $__timeFilter(TimeUnix) AND MetricName = 'jvm.memory.used'
GROUP BY t, k ORDER BY k, t
```
Result (L04_60):
```text
60 rows, first 2:
t                    k     lens_avg   lens_sum 
2026-12-16 06:20:00  heap  112060835  336182504
2026-12-16 06:21:00  heap  116921781  350765344
```

At bucket 60 s: spec `heap` 336 182 504 = Lens `sum` 336 182 504 (Lens `avg` 112 060 834 is the mean of the 3 pools, wrong for this panel, so the hand-off picks `sum`). With two live instances Lens `sum` is x2 the spec (spec averages across instances): the hand-off then **adds an instance split** (`terms` on the instance expression), each line exact, and the note says `One line per instance instead of the average of instances`. At bucket 300 s the same panel returns (spec | Lens `sum`):

Spec (300 s) then Lens (300 s):

```text
12 rows, first 2:
t                    k     value    
2026-12-16 06:20:00  heap  300380488
2026-12-16 06:25:00  heap  308964864
```
```text
12 rows, first 2:
t                    k     lens_avg   lens_sum  
2026-12-16 06:20:00  heap  100126829  1501902440
2026-12-16 06:25:00  heap  102988288  1544824320
```

Spec 300 380 488 vs Lens 1 501 902 440 (x5, five points per bucket): the hand-off therefore always sets the date histogram to the export interval (`1m`), never the panel's bucket, and notes `Buckets are 1 min (the export interval), the panel used 5 min.` (`Approximate` badge in that case).

**3. Counter rate (J11, G03, G04, N04, N07, N09, Y07, P04, KB1, KB2, D05...): Approximate.** Lens `counter_rate` is computed on `max(Value)` of all series in a bucket, so (a) exact for one series; (b) **wrong with several series in the same bucket**: it takes the max, not the sum; (c) the first bucket of the range is empty (no predecessor), where `@RATE` uses a `StartTimeUnix` baseline; (d) it divides by the bucket length, not the elapsed seconds; (e) a restart bucket is read as a reset with the full new value as the increase. Evidence, `kafka` `jvm.cpu.time` (one series), spec `I08` vs Lens `L01a`:

The Lens-equivalent query (`L01a`; the `{...}` filled with `jvm.cpu.time`, one series):

```sql
SELECT t, k, multiIf(p IS NULL, NULL, m >= p, m - p, m) / {bucket:UInt32} AS lens_rate FROM (
  SELECT t, k, m, lagInFrame(toNullable(m), 1, NULL) OVER (PARTITION BY k ORDER BY t ROWS BETWEEN 1 PRECEDING AND CURRENT ROW) AS p FROM (
    SELECT $__timeInterval(TimeUnix) AS t, 'CPU cores used' AS k, max(Value) AS m
    FROM otel.otel_metrics_sum WHERE $SCOPE AND $__timeFilter(TimeUnix) AND MetricName = 'jvm.cpu.time'
    GROUP BY t, k))
ORDER BY k, t
```

Spec (`I08`, `@RATE`) then Lens (`L01a`):

```text
30 rows, first 4:
t                    k                        per_s   
2026-12-16 06:20:00  jvm.cpu.time / 80101b2b  0.009833
2026-12-16 06:21:00  jvm.cpu.time / 80101b2b  0.009   
2026-12-16 06:22:00  jvm.cpu.time / 80101b2b  0.0095  
2026-12-16 06:23:00  jvm.cpu.time / 80101b2b  0.009167
```
```text
30 rows, first 4:
t                    k               lens_rate
2026-12-16 06:20:00  CPU cores used  NULL     
2026-12-16 06:21:00  CPU cores used  0.009    
2026-12-16 06:22:00  CPU cores used  0.0095   
2026-12-16 06:23:00  CPU cores used  0.009167 
```

Values match from the second bucket (`0.0090` both); the 06:20 bucket is `NULL` in Visualize. Evidence with two instances, `payment` `nodejs.eventloop.time` `idle`, 300 s, spec `L02` vs Lens `L01b`:

Spec (`L02`) then Lens (`L01b`), same window:

```text
6 rows:
t                    k     per_s
2026-12-16 06:20:00  idle  1.997
2026-12-16 06:25:00  idle  1.997
2026-12-16 06:30:00  idle  1.996
2026-12-16 06:35:00  idle  1.997
2026-12-16 06:40:00  idle  1.997
2026-12-16 06:45:00  idle  1.996
```
```text
6 rows:
t                    k     lens_rate
2026-12-16 06:20:00  idle  NULL     
2026-12-16 06:25:00  idle  0.9986   
2026-12-16 06:30:00  idle  0.9981   
2026-12-16 06:35:00  idle  0.9986   
2026-12-16 06:40:00  idle  0.9986   
2026-12-16 06:45:00  idle  0.9983   
```

Visualize shows `0.9986` where the panel shows `1.9970`: **-50 %** (two instances, max instead of sum). Rule: when `inst` has more than one live instance in range (probe `INST`), the hand-off **splits by instance** (each line equals that instance's panel line) and the note says `One line per instance: the panel shows their sum`; with one instance it keeps the single series and notes `First bucket is empty; rate is per bucket length.`

**4. Ratios and multi-metric formulas (J05 used/limit, J09..J12, Y06, S02): Approximate.** Expressed as `formula`: `average(Value, kql='MetricName : "jvm.memory.used"') / average(Value, kql='MetricName : "jvm.memory.limit"')` split by pool: ratio of averages vs the panel's average of ratios; identical with one instance at the export interval. Rule as in 2 for instances.

**5. Histogram panels (R01..R03, D01, S03, J09, J12, Y06): Partial.** Lens has no function over `BucketCounts`/`ExplicitBounds`. Carried: throughput `counter_rate(max(Count))` (as 3, so Approximate) and average `counter_rate(max(Sum)) / counter_rate(max(Count))`. **Dropped: p50 / p95 / p99** and the `~` estimated markers (percentiles exist only as interpolation over bucket arrays; Visualize's `percentile` works on the `Value` column of gauge tables only). Note text: `Percentiles are not available in Visualize (histogram buckets).`

**6. Tables (J01, N01, G01, Y01, P01, J06, R04, D02): Partial or Not available.** Instance / pool tables read gauge and sum tables together (`UNION ALL`): Visualize reads one table, so only the columns of the table of the first metric are carried (J01 -> `jvm.memory.used` sum table: `Heap used`, `Non-heap used` via `sum` with `kql` conditions; `CPU avg` needs the gauge table: dropped) and `Last seen`, ended chips and the Host chip are dropped (`Partial`). Histogram tables (R04, D02: counts, error %, percentiles) are **Not available**: per-series first/last deltas have no Lens equivalent; the item is disabled with `Use the throughput line chart (Edit in Visualize) for counts.`

**7. Stat tiles (G07 runtime config): Exact** (`metric` chart, `last_value(Value)` per metric). **8. Custom panels (MET-17): same tier as their kind**, since their definitions use only the rules above; `Show: p95` on a histogram makes the item `Partial` (percentile dropped).

**Panel -> tier index** (examples of MET ids; the app derives it):

| Tier | Panels |
| --- | --- |
| Exact | J02, Y02, Y03, P03, G05, G06, G07, KB3, KB5, KC1, KC3 |
| Approximate | every other `@LEVEL` panel with a `sum` within an instance (J03, J04, J07, J08, J10, G02, Y04, Y05, KB4, KC2, KC4: exact for one instance at the export interval, else approximate); J05, S02 (ratios); J11, G03, G04, N04, N07, N09, Y07, P04, KB1, KB2, D05, S01 (rates) |
| Partial | R01, R02, R03, D01, S03, J09, J12, Y06 (histograms); J01, N01, G01, Y01, P01, J06 (tables of one table) |
| Not available | R04, D02 (histogram tables); any panel whose table has no data view |

Rules: (1) the badge is computed on every refresh (instance count and bucket change it); (2) the hand-off never changes the series silently: any difference is in `notes`; (3) from Visualize the user can `Save` to a dashboard like any chart (LENS-SAVE-01), but `Save and return` to the APM tab is **not** offered (the tab is not a dashboard panel; it needs `dash`/`panel` ids): Back returns; (4) `Explore points in Discover` (MET-06) is independent and uses the same `ServiceName` + `MetricName` scope pills.

---

## APM-MET-19 Infrastructure tab

Window `2026-12-16 06:20:00 .. 06:50:00`, 60 s buckets. Re-base DC-INFRA-01/02 (`otel-lab/rebase/signals-alerts.md`) established the data limits; this section is the product spec.

**Kibana (APM-SIG-08, DC-INFRA-02):** sub-tabs `Containers` (default) and `Hosts`, `Pods` only when `kubernetes.pod.uid` exists; the tables (`metricsDataAccess`) look up ECS `container.id` / `host.hostname` / `kubernetes.pod.name` in infrastructure metrics (`system.*`, `container.*` from Metricbeat / `hostmetrics`). With OTel data both tabs render "No results match your search criteria" (probed 2026-12-14). **We:** a table built from the **resource attributes the SDKs already send** plus the **process metrics the application SDKs emit**, honest about what each number is, with no dependency on `hostmetrics`, `docker_stats` or `k8sattributes` (the lab collector has only `otlp`).

### Tab visibility and sub-tabs

Tab `Infrastructure` is shown for a service that has at least one of `container.id`, `host.name`, `k8s.pod.name` on a non-derived metric row in range, or any `system.*` / `process.*` metric. Sub-tabs (URL `itab`, default first visible):

| Sub-tab | Shown when | Row = | Lab services (probe `I05`) |
| --- | --- | --- | --- |
| Containers | any `container.id` | container (`container.id`, first 12 chars shown) | 11 of 16 services in the window |
| Hosts | any `host.name` | host name | 13 of 16 (11 + `flagd`, `shipping` without container id) |
| Pods | any `k8s.pod.name` | pod | **0 of 16** (hidden; the k8s collector variant would show them) |

```sql
SELECT ServiceName AS service,
       uniqExact(ResourceAttributes['service.instance.id']) AS instances,
       uniqExactIf(ResourceAttributes['container.id'], ResourceAttributes['container.id'] != '') AS containers,
       uniqExactIf(ResourceAttributes['host.name'], ResourceAttributes['host.name'] != '') AS hosts,
       countIf(ResourceAttributes['host.name'] != '' AND ResourceAttributes['container.id'] != '' AND startsWith(ResourceAttributes['container.id'], ResourceAttributes['host.name'])) AS host_is_container_prefix,
       countIf(ResourceAttributes['host.name'] != '' AND ResourceAttributes['container.id'] = '') AS host_without_container,
       uniqExactIf(ResourceAttributes['k8s.pod.name'], ResourceAttributes['k8s.pod.name'] != '') AS pods,
       any(ResourceAttributes['os.type']) AS os_type, any(ResourceAttributes['telemetry.sdk.language']) AS lang,
       countIf(MetricName LIKE 'system.%') AS system_pts, countIf(MetricName LIKE 'process.%' OR MetricName LIKE '%.process.%') AS process_pts
FROM (SELECT ServiceName, ResourceAttributes, MetricName FROM otel.otel_metrics_gauge WHERE $__timeFilter(TimeUnix) AND ScopeName != 'spanmetricsconnector'
      UNION ALL SELECT ServiceName, ResourceAttributes, MetricName FROM otel.otel_metrics_sum WHERE $__timeFilter(TimeUnix) AND ScopeName != 'spanmetricsconnector')
WHERE ServiceName != ''
GROUP BY ServiceName ORDER BY ServiceName
```
Result (I05):
```text
16 rows:
service          instances  containers  hosts  host_is_container_prefix  host_without_container  pods  os_type  lang    system_pts  process_pts
accounting       1          1           1      1618                      0                       0     linux    dotnet  0           330        
ad               1          1           1      1500                      0                       0     linux    java    0           0          
cart             1          1           1      1860                      0                       0              dotnet  0           330        
checkout         1          1           1      840                       0                       0     linux    go      0           0          
currency         1          0           0      0                         0                       0              cpp     0           0          
email            1          0           0      0                         0                       0              ruby    0           0          
flagd            1          0           1      0                         1620                    0     linux    go      0           0          
fraud-detection  1          1           1      4332                      0                       0     linux    java    0           0          
frontend         1          1           1      2010                      0                       0     linux    nodejs  0           0          
kafka            1          1           1      2280                      0                       0     linux    java    0           0          
load-generator   1          0           0      0                         0                       0              python  10788       660        
payment          2          1           1      3960                      0                       0     linux    nodejs  0           0          
product-catalog  1          1           1      1050                      0                       0     linux    go      0           0          
quote            1          1           1      859                       0                       0     linux    php     0           0          
recommendation   1          1           1      1620                      0                       0     linux    java    0           0          
shipping         1          0           1      0                         90                      0     linux    rust    0           0          
```

(`host_is_container_prefix` counts points where `host.name` is the first 12 characters of `container.id`: for the 11 container-reporting services that is **always**, so `host.name` is the container hostname, not a machine. `currency`, `email` have no host, container or pod attribute: the tab is hidden; `load-generator` has none either but emits `system.*` (10 788 points): the tab shows only the System charts below.)

Service not hidden but empty cases: `Pods` / `Containers` absent -> sub-tab hidden, never an empty tab. All three absent -> tab hidden; a direct URL renders the empty state with the **Collector options** (below).

### Resource attributes available (probe I07, all services in range)

```sql
SELECT k AS resource_key, uniqExact(ServiceName) AS services, uniqExact(v) AS distinct_values, any(v) AS sample
FROM (SELECT ServiceName, ResourceAttributes FROM otel.otel_metrics_sum WHERE $__timeFilter(TimeUnix) AND ScopeName != 'spanmetricsconnector')
ARRAY JOIN mapKeys(ResourceAttributes) AS k, mapValues(ResourceAttributes) AS v
WHERE k IN ('host.name','host.id','host.arch','host.type','container.id','container.name','container.runtime.name','container.image.name','os.type','os.description','os.version','k8s.pod.name','k8s.pod.uid','k8s.namespace.name','k8s.node.name','k8s.deployment.name','cloud.provider','cloud.region','service.instance.id','process.pid','process.owner','process.executable.name','process.runtime.name','deployment.environment.name','service.namespace','service.version')
GROUP BY k ORDER BY services DESC, k
```
```text
14 rows:
resource_key             services  distinct_values  sample                              
service.namespace        16        1                opentelemetry-demo                  
service.version          16        1                3.2.0                               
host.name                13        13               99f189e4c152                        
os.type                  12        1                linux                               
process.pid              12        1                1                                   
process.runtime.name     12        7                .NET                                
container.id             11        11               99f189e4c152…                       
host.arch                10        2                amd64                               
os.description           9         6                Ubuntu 26.04.1 LTS                  
service.instance.id      9         10               319020a9-2e96-401a-b601-4a4b2f277ccb
os.version               8         3                26.04                               
process.owner            6         3                app                                 
process.executable.name  4         3                checkout                            
container.runtime.name   2         1                docker                              
```

`service.instance.id` is on 9 services, `container.id` on 11, `host.name` on 13, `os.type` 12, `host.arch` 10, **`process.pid` is `1` everywhere** (containers), so it is never shown as an identity, and there is no `host.id`, `cloud.*`, `k8s.*` or `container.name` in the lab: `Hosts` cannot distinguish a machine from a container. Rule: a Hosts row whose `host.name` equals the prefix of a `container.id` of the same service carries the chip `container hostname`, and the tab shows the note `Host names here are container hostnames. Add the resourcedetection processor for machine hosts.`

### Containers table (probe I06 -> I10)

Instances are rolled up to containers (`container.id`; services without it use `(none)` and the table moves to Hosts). Columns:

| Column | Source | Rule |
| --- | --- | --- |
| Container | `container.id` (12) + copy | click filters `inst` to its instances |
| Host | `host.name` | `-` when absent |
| Instances | count of instances in the container, `live` of them | `payment`: 2 instances (two Node workers) in one container |
| CPU (cores) | first of `jvm.cpu.time`, `dotnet.process.cpu.time`, `process.cpu.time` | total increase / elapsed over the range, summed over instances; `-` with tooltip `Not reported by the <runtime> SDK` |
| Memory | `process.memory.usage` (RSS) > `dotnet.process.memory.working_set` > `jvm.memory.used` > `go.memory.used` > `v8js.memory.heap.used` | latest value summed over instances; a chip names the source (`RSS`, `JVM used`, `Go used`, `V8 heap`) because they are different quantities |
| OS | `os.type` | |
| Last seen | newest point | `ended` muted when 3 export intervals older than the newest point of the service |

Instance level (a drawer when a row is clicked, and the table of the generic page): per `service.instance.id` the same columns. Probe (one query; the two CTEs pick the CPU and memory sources by rank, `inst` = the MET-03 expression; derived rows excluded; unmatched joins give NULL, not 0):

```sql
WITH res AS (
  SELECT $INST AS inst, any(ResourceAttributes['host.name']) AS host, any(ResourceAttributes['container.id']) AS container_id,
         any(ResourceAttributes['k8s.pod.name']) AS pod, any(ResourceAttributes['os.type']) AS os_type,
         any(ResourceAttributes['telemetry.sdk.language']) AS lang, max(TimeUnix) AS last_seen, count() AS points
  FROM (SELECT ServiceName, TimeUnix, ResourceAttributes FROM otel.otel_metrics_gauge WHERE ScopeName != 'spanmetricsconnector'
        UNION ALL SELECT ServiceName, TimeUnix, ResourceAttributes FROM otel.otel_metrics_sum WHERE ScopeName != 'spanmetricsconnector')
  WHERE $SCOPE AND $__timeFilter(TimeUnix) GROUP BY inst),
cpu AS (
  SELECT inst, argMin(cores, rnk) AS cpu_c, argMin(src, rnk) AS cpu_s FROM (
    SELECT $INST AS inst, multiIf(MetricName = 'jvm.cpu.time', 1, MetricName = 'dotnet.process.cpu.time', 2, 3) AS rnk, MetricName AS src,
           sum(v1 - if(st >= {from:DateTime64(3)}, 0, v0)) / nullIf(max(dateDiff('second', if(st >= {from:DateTime64(3)}, st, t0), t1)), 0) AS cores
    FROM (SELECT ServiceName, ResourceAttributes, MetricName, any(StartTimeUnix) AS st, argMin(Value, TimeUnix) AS v0, argMax(Value, TimeUnix) AS v1,
                 min(TimeUnix) AS t0, max(TimeUnix) AS t1
          FROM otel.otel_metrics_sum
          WHERE $SCOPE AND $__timeFilter(TimeUnix) AND MetricName IN ('jvm.cpu.time', 'dotnet.process.cpu.time', 'process.cpu.time')
          GROUP BY ServiceName, ResourceAttributes, MetricName, cityHash64(Attributes, StartTimeUnix))
    GROUP BY inst, rnk, src)
  GROUP BY inst),
mem AS (
  SELECT inst, argMin(bytes, rnk) AS mem_b, argMin(src, rnk) AS mem_s FROM (
    SELECT $INST AS inst, multiIf(MetricName = 'process.memory.usage', 1, MetricName = 'dotnet.process.memory.working_set', 2, MetricName = 'jvm.memory.used', 3, MetricName = 'go.memory.used', 4, 5) AS rnk, MetricName AS src, sum(v) AS bytes
    FROM (SELECT ServiceName, ResourceAttributes, MetricName, argMax(Value, TimeUnix) AS v
          FROM (SELECT ServiceName, TimeUnix, ResourceAttributes, MetricName, Attributes, Value FROM otel.otel_metrics_gauge
                UNION ALL SELECT ServiceName, TimeUnix, ResourceAttributes, MetricName, Attributes, Value FROM otel.otel_metrics_sum)
          WHERE $SCOPE AND $__timeFilter(TimeUnix)
            AND MetricName IN ('process.memory.usage', 'dotnet.process.memory.working_set', 'jvm.memory.used', 'go.memory.used', 'v8js.memory.heap.used')
          GROUP BY ServiceName, ResourceAttributes, MetricName, cityHash64(Attributes))
    GROUP BY inst, rnk, src)
  GROUP BY inst)
SELECT res.inst AS inst, host, substring(container_id, 1, 12) AS container, pod, os_type, lang, if(cpu.inst = '', NULL, cpu_c) AS cpu_cores, cpu_s AS cpu_src, if(mem.inst = '', NULL, mem_b) AS memory_bytes, mem_s AS mem_src, last_seen
FROM res LEFT JOIN cpu ON res.inst = cpu.inst LEFT JOIN mem ON res.inst = mem.inst
ORDER BY last_seen DESC LIMIT 200
```

Results (`kafka` Java; `payment` two Node workers, no CPU; `load-generator` Python without host or container; `flagd` Go, no runtime CPU/memory metrics):

```text
1 rows:
inst                                  host          container     pod  os_type  lang  cpu_cores  cpu_src       memory_bytes  mem_src          last_seen          
80101b2b-1f9f-47bb-9c56-f5709393c6e3  30c5d8aa5dec  30c5d8aa5dec       linux    java  0.009603   jvm.cpu.time  477918664     jvm.memory.used  2026-12-16 06:49:48
```
```text
2 rows:
inst                                  host          container     pod  os_type  lang    cpu_cores  cpu_src  memory_bytes  mem_src                last_seen          
fcc19616-33c1-40ca-8d93-aa6d07fd3d1c  65b653e8217f  65b653e8217f       linux    nodejs  NULL                24549608      v8js.memory.heap.used  2026-12-16 06:49:31
be88d9b0-ffe7-4d00-bab2-2cf3edcc4770  65b653e8217f  65b653e8217f       linux    nodejs  NULL                34185376      v8js.memory.heap.used  2026-12-16 06:49:30
```
```text
1 rows:
inst                                  host  container  pod  os_type  lang    cpu_cores  cpu_src           memory_bytes  mem_src               last_seen          
46d564c4-2b02-49b4-af95-f77241db30d4                                 python  0.03592    process.cpu.time  104841216     process.memory.usage  2026-12-16 06:49:51
```
```text
1 rows:
inst          host          container  pod  os_type  lang  cpu_cores  cpu_src  memory_bytes  mem_src  last_seen          
cf1788df4ebd  cf1788df4ebd                  linux    go    NULL                NULL                   2026-12-16 06:49:29
```

Container rollup (`I10`, `I06` as a subquery grouped by container; `payment`: two instances, 58.7 MB of V8 heap, CPU `-`):

```text
1 rows:
container_id  host_name     instances  cpu_cores_sum  memory_sum  mem_source             os     last_point           live
65b653e8217f  65b653e8217f  2          NULL           58734984    v8js.memory.heap.used  linux  2026-12-16 06:49:31  2   
```

Hosts rollup (`I12`, grouped by `host.name`, lists container ids; `flagd` has a host, no container):

```text
1 rows:
host_name     containers  instances  cpu_cores_sum  memory_sum  mem_source  os     last_point           live
cf1788df4ebd  []          1          NULL           NULL                    linux  2026-12-16 06:49:29  1   
```

**Lab findings.** (a) Only the Java (`jvm.cpu.time`), .NET (`dotnet.process.cpu.time`) and Python (`process.cpu.time`) SDKs report process CPU: 7 of the 16 services; Go, Node, PHP, Rust, C++ and Ruby do not: for `payment` the only memory number is the V8 heap (`v8js.memory.heap.used`), for `checkout` `go.memory.used`, for `flagd` and `shipping` none, hence `-`. (b) `jvm.memory.used` is JVM heap + non-heap, not the process RSS: labelled `JVM used`. (c) The first draft of this probe counted the **spanmetrics rows** and showed six phantom instances for `checkout` (plus the real one), all with the connector's flush time; derived rows are excluded in every infrastructure query (MET-03). (d) `.NET`: `accounting` sends `process.runtime.*` / `os.*`, `cart` sends none (MET-08 edge case a): the OS column is `-` for `cart`.

### Charts under the table

Two panels (`I01` CPU, `I02` memory), one series per instance (max 10, MET-05 cap), then `System` panels only for services that emit `system.*`:

| Id | Panel | Query | Unit |
| --- | --- | --- | --- |
| I01 | CPU by instance | `@RATE` of the CPU source of the service, `@K(instance)` | cores |
| I02 | Memory by instance | `@LEVEL` of the memory source, `@K(instance)` | bytes |
| I03 | System CPU busy | `1 - idle` of `system.cpu.utilization` | percentunit |
| I04 | System memory used | `system.memory.utilization` `state = used` | percentunit |

```sql
@RATE(otel_metrics_sum, MetricName IN ('jvm.cpu.time', 'dotnet.process.cpu.time', 'process.cpu.time'), @K(concat(MetricName, ' / ', substring($INST, 1, 8))))
```
Result (I01, `kafka`):
```text
30 rows, first 4:
t                    k                        per_s   
2026-12-16 06:20:00  jvm.cpu.time / 80101b2b  0.009833
2026-12-16 06:21:00  jvm.cpu.time / 80101b2b  0.009   
2026-12-16 06:22:00  jvm.cpu.time / 80101b2b  0.0095  
2026-12-16 06:23:00  jvm.cpu.time / 80101b2b  0.009167
```

```sql
@LEVEL(otel_metrics_sum, MetricName IN ('process.memory.usage', 'jvm.memory.used'), @K(concat(MetricName, ' / ', substring($INST, 1, 8))), avg, sum, sum)
```
Result (I02, `kafka`):
```text
30 rows, first 4:
t                    k                           value    
2026-12-16 06:20:00  jvm.memory.used / 80101b2b  454198632
2026-12-16 06:21:00  jvm.memory.used / 80101b2b  468782240
2026-12-16 06:22:00  jvm.memory.used / 80101b2b  373766744
2026-12-16 06:23:00  jvm.memory.used / 80101b2b  390613112
```

System charts (`load-generator`, Python `opentelemetry.instrumentation.system_metrics`; state key is `state`, as found in MET-17):

```sql
SELECT t, k, 1 - value AS value FROM (@LEVEL(otel_metrics_gauge, MetricName = 'system.cpu.utilization' AND Attributes['state'] = 'idle', @K('system CPU busy'), avg, avg, avg))
```
Result (I03_sys):
```text
30 rows, first 3:
t                    k                value 
2026-12-16 06:20:00  system CPU busy  0.2244
2026-12-16 06:21:00  system CPU busy  0.1941
2026-12-16 06:22:00  system CPU busy  0.2125
```
```sql
@LEVEL(otel_metrics_gauge, MetricName = 'system.memory.utilization' AND Attributes['state'] = 'used', @K('system memory used'), avg, avg, avg)
```
Result (I04_sys):
```text
30 rows, first 3:
t                    k                   value 
2026-12-16 06:20:00  system memory used  0.6651
2026-12-16 06:21:00  system memory used  0.6484
2026-12-16 06:22:00  system memory used  0.66  
```

Rules: (1) `System` charts describe the **host as the process sees it** (psutil inside a container reads the Docker VM: the lab shows 0.19-0.22 busy CPU and 0.65 memory while the process uses 0.036 cores), so the panel title is `System CPU busy (host seen by the SDK)`; it never replaces the per-process charts. (2) Charts follow the row selection (`inst`) and `Split by instance`. (3) The CPU of a restarted instance is a new series (MET-03): ended and new instance are two lines. (4) `process.cpu.utilization` is not used for CPU (Python reports it; per-process `cores` from `*.cpu.time` is comparable across runtimes).

### Pods

Shown only when `k8s.pod.name` exists (probe `I11`; lab: 0 rows):

```sql
SELECT ResourceAttributes['k8s.pod.name'] AS pod, any(ResourceAttributes['k8s.namespace.name']) AS namespace, any(ResourceAttributes['k8s.node.name']) AS node, count() AS points
FROM (SELECT ServiceName, TimeUnix, ResourceAttributes FROM otel.otel_metrics_gauge WHERE ScopeName != 'spanmetricsconnector'
      UNION ALL SELECT ServiceName, TimeUnix, ResourceAttributes FROM otel.otel_metrics_sum WHERE ScopeName != 'spanmetricsconnector')
WHERE $SCOPE AND $__timeFilter(TimeUnix) AND ResourceAttributes['k8s.pod.name'] != ''
GROUP BY pod ORDER BY pod LIMIT 200
```
```text
0 rows:
pod  namespace  node  points
(0 rows)
```

Columns: Pod, Namespace (`k8s.namespace.name`), Node (`k8s.node.name`), Instances, CPU, Memory (same sources as Containers, rolled up by pod), Last seen. The group by is the pod; selecting a row sets `inst`. No lab data: the SQL is exercised only by the zero-row case; the k8s collector variant (with `k8sattributes` on the metrics pipeline, DC-INFRA-01 note) is the verification target.

### Instance resource attributes (drawer)

Clicking an instance opens `Resource attributes` (key / value, copy, filter-for): probe `I04` returns the newest resource map of the instance. 22 keys on `kafka` (`container.id`, `host.arch`, `host.name`, `os.*`, `process.command_line`, `process.executable.path`, `process.pid`, `process.runtime.*`, `service.*`, `telemetry.*`). `process.command_line` can be 2 KB and can hold secrets: it is shown truncated at 200 characters and masked for keys matching `(password|secret|token|key)=` until the user clicks `Reveal` (a per-session choice).

```sql
SELECT inst, argMax(ResourceAttributes, TimeUnix) AS resource
FROM (SELECT ServiceName, TimeUnix, ResourceAttributes FROM otel.otel_metrics_gauge
      UNION ALL SELECT ServiceName, TimeUnix, ResourceAttributes FROM otel.otel_metrics_sum)
WHERE $SCOPE AND $__timeFilter(TimeUnix)
GROUP BY $INST AS inst ORDER BY max(TimeUnix) DESC LIMIT 1
```

### Collector options (empty states)

Shown as three cards with docs links when a service has no metrics (MET-12 rule 6) or no infrastructure attributes (this tab):

1. **SDK metrics**: enable the SDK's metric export and runtime instrumentation for the language (`OTEL_METRICS_EXPORTER=otlp`, `OTEL_SERVICE_NAME`; Java agent `jvm.*`, .NET `OpenTelemetry.Instrumentation.Runtime`), which gives MET-07..11 and the CPU/memory columns here.
2. **Host and container metrics from the collector**: `hostmetrics` and `docker_stats` receivers (`system.*`, `container.*`), plus the `resourcedetection` processor (`env`, `system`, `docker`) for real `host.id` / `host.name`.
3. **Kubernetes attributes**: `k8sattributes` processor on the traces, metrics and logs pipelines (`k8s.pod.name`, `k8s.namespace.name`, `k8s.node.name`), which enables the Pods sub-tab.

### Edge cases

(a) A restarted container keeps its `container.id` and `host.name`; the instances inside it change (`service.instance.id`), so Containers shows one row with an `ended` instance and a live one in the drawer. (b) Services identified only by `host.name` (`flagd`, `shipping`): `inst` = host name; the Containers sub-tab is hidden. (c) Several instances of one service in one container (`payment`: two Node workers) sum their memory and show `CPU -`. (d) A service with `service.instance.id` only (`load-generator`) has no Containers / Hosts sub-tab; the instance table of the drawer and the System charts remain. (e) Memory sources are never mixed in one chart: the series name carries the metric.

### Open questions (area MET)

| Id | Question | Default if unanswered |
| --- | --- | --- |
| O-1 | Where are the three metric-table data views configured (`apm.metricsViewIds`) and are they created automatically on first use of the tab? | settings keys as in MET-18, fallback to the first shared view per table name; no auto-create |
| O-2 | Shared custom panels in a Grafana dashboard (MET-17) vs plugin `jsonData`? Per service or per runtime scope? | dashboard saved object, scopes `service` and `all services` |
| O-3 | Should the dashboard also hold generated Grafana panels (usable without the plugin)? | no (single source of truth) |
| O-4 | Histogram percentiles in Visualize: add a bucket-array percentile function to Lens, or keep them dropped? | dropped, with the note |
| O-5 | A `Save to APM metrics` action in Visualize (create a custom panel from any chart)? | not in v1 |
| O-6 | PHP runtime dashboard (OPcache, GC) keyed on `php.memory.usage` (MET-04 rule 3) | later |
| O-7 | Real host identity (`host.id` via `resourcedetection`) so Hosts differs from Containers | document the processor, no UI change |
| O-8 | Process CPU for Go / Node / Rust (no runtime metric): accept `-`, or recommend `hostmetrics` process scraper? | accept `-` |
