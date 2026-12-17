# APM Databases tab (round 3)

Branch `feat/apm-databases`. Top-level APM tab `Databases` (`/apm/databases`) and a query detail page
(`/apm/databases/query?dbq=<hash>&dbsys=<system>`).

## What was built (CHANGELOG bullets)

- APM Databases tab: every database query the services run, grouped by (system, namespace, normalised
  statement), with the statement, calls, throughput, avg / p95 latency, total time with a share bar, failed
  rate and the services that run it. Sorted by total time (default) or most frequent; filters by system and
  namespace; paged. Sort, filters and page are URL keys (`dbsort`, `dbsys`, `dbns`, `page`).
- Query detail: full statement (shared `DbStatement`), calls / latency / throughput / total / failed tiles,
  latency, throughput and failed-rate charts (ApmChart, brush zooms), the services that run it, the transactions
  (root spans of its traces) that depend on it, the slowest runs linking to `apm/traces/:traceId?span=<spanId>`,
  Open in Discover.
- URL contract with the span flyout: `dbq` (hash of the normalised statement, text) + `dbsys`.

## Source and queries (all raw spans, `sql/dbStatement.ts`, `contracts/databases.ts`)

| id | what | notes |
| --- | --- | --- |
| DC-DB-01 | list | group by raw statement first (`count`, `sum(Duration)`, `quantileState(0.95)`), then normalise the DISTINCT statements only, merge by `cityHash64(norm)` with `quantileMerge` |
| DC-DB-02 | resolve | the distinct raw statements, services and span names of one hash (cap 100 statements) |
| DC-DB-03..06 | series / services / transactions / samples | filter spans by `stmt IN (resolved)` plus `ServiceName IN` / `SpanName IN` (ordering key `(ServiceName, SpanName, toDateTime(Timestamp))`), never normalising per span |

- Statement = `db.query.text`, else `db.statement`, else the span name (`CONNECT astronomy_db` has no statement).
  System = `db.system` else `db.system.name`; namespace = `db.namespace` else `db.name`.
- Normalisation: SQL uses ClickHouse `normalizeQuery` (`id = 5` -> `id = $1`/`?`). Command protocols (redis, valkey,
  memcached) keep the upper-cased command and a `?` for arguments (`EXPIRE <uuid>` -> `EXPIRE ?`), because their keys
  never repeat. Detail pages of those systems match by the command expression, so no statement list is needed.
- `ResourceAttributes` is never read per span (cost rule). The environment select is still honoured through
  `conditions` (it reads the resource, as everywhere else).
- Dependent transactions: the newest 1000 traces of the query, then root spans (`ParentSpanId = ''`) of those
  traces; counts are of that sample (labelled in the UI).

## HyperDX model (read from https://github.com/ClickHouse/ClickStack, branch main, `packages/app/src`)

- `ServicesDashboardPage/DatabaseTab.tsx`: "Total Time Consumed per Query" and "Throughput per Query" stacked charts, and
  "Top 20 Most Time Consuming Queries" (list or table): `groupBy Statement`, `sum(duration)`, `count()`, `Queries/Min`,
  `quantile(0.95)`, `quantile(0.5)`, `ORDER BY Total DESC LIMIT 20`, filter `isDbSpan`, no SpanKind=Server filter.
- `serviceDashboard.ts`: `DB_STATEMENT_KEYS = ['db.query.text', 'db.statement']` (highest precedence first),
  `isDbSpan = dbStatement <> ''`, `makeDbStatementCondition`, `durationDivisorForMillis`.
- `components/ServiceDashboardDbQuerySidePanel.tsx` (`?dbquery=` side panel): total time and throughput lines and
  "Slowest 5% of Queries" (our detail page has the same three plus services / transactions).
- `components/DBRowSidePanel.tsx` / `DBRowSidePanelHeader.tsx`: statement as plain text, no formatting.

Differences, on purpose: HyperDX groups by the raw statement (every literal is its own row; redis keys explode the
list), we normalise. HyperDX has no "most frequent" table (only a chart and Queries/Min); we have the toggle. HyperDX
has no per-query service / transaction / trace panels; we do, because the brief asks for "the traces that depend on
them". Kibana (spec `docs/spec/apm/*.md`) has no top-queries page, so there was nothing to keep.

## Measurements (lab, 9.9 M spans, other agents loading the machine, so noisy; wall time incl. `docker exec`)

| query | 1 h | 24 h |
| --- | --- | --- |
| DC-DB-01 list | 0.9 s | 3.3 - 6.4 s |
| DC-DB-02 resolve (postgresql hash) | 1.0 - 1.7 s | 1.0 - 3.3 s (12 s once, cold) |
| DC-DB-03 series | 0.7 - 0.9 s | 9.6 s without the key prefilter, 0.9 s with it |
| DC-DB-04 services | 3.4 s (noisy) | 7.5 s without prefilter, 1.3 s with it |
| DC-DB-05 transactions | 2.0 - 2.6 s | 7.7 s without prefilter, 2.6 s with it |
| DC-DB-06 samples | 2.2 s | 6.4 s without prefilter |

The first version normalised every span (`normalizeQuery` per span): 7.7 s at 1 h, hence the two-phase design.
The prefilter timings used a statement list that matches nothing, so they show the pruned scan cost, not full runs.

## Shared files touched (additive)

- `constants.ts`: `APM_URL.dbNamespace`, `APM_URL.dbSort` (`dbQuery` / `dbSystem` come from the span-view commit).
- `components/ApmShell.tsx`: `APM_TABS` gets `databases`.
- `pages/ApmRoutes.tsx`: route `databases/*`.
- Merged span-view commit `eb1203b` (`DbStatement`, `dbStatement/format.ts`, constants keys). That commit rewrote
  `constants.ts` line endings (CRLF -> LF), so the merge of the two branches shows a whole-file diff there.

## Deferred

- Per-service Databases tab (needs ServicePage changes; the list can be searched with a `ServiceName` filter pill).
- Sparklines per row, and the HyperDX stacked "time per query" chart (series per query).
- Namespace in the detail URL: a hash that exists in two namespaces is one query on the detail page.
- Statements longer than 2000 characters are cut in the list (the detail page shows them whole).
