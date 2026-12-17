# Re-base: Dependencies and Service map (DC-DEP-01..11, DC-MAP-01..05)

Dataset: `findings/SCHEMA.md` (RAW `otel_traces`, SM, SG). Lab window used: the lab was only ~7 min old (CH clock 2026-12-15 22:19..22:27, two to six SG flushes); all numbers below are for that window and must be re-run when the lab has hours of data. Queries live in `rebase/q/*.sql` (`q/ch.sh file.sql K=V` substitutes `{K}`).

## Area summary

| DC id | Source | Fidelity | Gap / option |
| --- | --- | --- | --- |
| DEP-01 stats + dest map | RAW (exact); SG = fast path for caller->callee/virtual-node totals | RAW exact; SG within 0-2 % of RAW at settled edges, names differ for virtual nodes | RUM cannot be excluded on SG; db type/subtype missing on SG for redis |
| DEP-02 inventory | RAW; SG fallback | RAW exact; SG calls 7147 vs 7123, err 0.8395 vs 0.8423 (postgres) | SG names `astronomy-db`/`valkey-cart` vs RAW `postgresql`/`redis` |
| DEP-03 sparklines | RAW; SG deltas per flush (60 s buckets) | SG buckets = 60 s flush, count exact, latency avg exact (Sum/Count) | none for 8 buckets |
| DEP-04 service dependency table | RAW; SG (client=svc) | as DEP-01 | SG has no env filter |
| DEP-05 time by dependency | RAW; SG client-histogram Sum | SG Sum exact (total time) | SG no env/kql |
| DEP-06 metadata type/subtype | RAW | exact | SG only has `client_db.system.name` / `messaging.system` dims |
| DEP-07 charts | RAW (span.name filter and exact percentiles force RAW); SG for unfiltered avg/tpm/err | SG avg exact, percentiles coarse | -- |
| DEP-08 upstream services | RAW or SG (`server=dep`) | exact counts | -- |
| DEP-09 operations | RAW only | exact | SG/SM have no per-operation for CLIENT spans with dest; SM has span.name but not destination: UNAVAILABLE on SM/SG |
| DEP-10 span samples | RAW | exact | -- |
| DEP-11 latency distribution | RAW | exact | -- |
| MAP-01 graph source | SG (edges) + RAW (sample/ids not needed) | SG edge set = RAW edge set, see Lab observations | pairing TTL 30 s, Kafka link edges missing |
| MAP-02 nodes/edges/grouping | post-processing, unchanged | n/a | grouping rule needs span.type: use SG `client_db.system.name` |
| MAP-03 dependency popover | RAW or SG | as DEP-07 | -- |
| MAP-04 service node | service-overview contracts (SM) | -- | -- |
| MAP-05 badges | UNAVAILABLE (no alerts/SLO) | -- | return `[]` |

(Sections below are filled in order; see bottom for observations.)

STATUS: the Docker engine stopped answering mid-task (every `docker` call hangs; I did not touch the stack). Sections marked RAN have result samples from the lab; NOT RUN sections have SQL described but not executed. Re-run `q/*.sql` once the engine is back (`q/ch.sh file.sql K=V` substitutes `{K}`).

## Shared definitions for the lab (replace Kibana's dest)

Enum spelling: RAW SpanKind is `Client`/`Server`/`Producer`/`Consumer`, StatusCode `Error`. Outcome = `if(StatusCode='Error','failure','success')` (no `unknown`).
Destination expression (`q/dest.sql`, RAN). The lab needs a longer fallback chain than the contract, because SDKs disagree:
```
multiIf(SpanKind NOT IN ('Client','Producer'), '',
  db.system!=''          -> db.system            -- cart (redis)
  db.system.name!=''     -> db.system.name       -- accounting, product-catalog (postgresql)
  messaging.system!=''   -> messaging.system/messaging.destination.name   -- kafka/orders
  server.address!=''     -> server.address[:server.port]   -- grpc/http clients (ad:9555, flagd:8013, 172.26.0.x:7070 for checkout)
  upstream_cluster!=''   -> upstream_cluster     -- envoy (frontend-proxy: flagservice, frontend, image-provider)
  http.url!=''           -> extract(http.url,'^[a-z]+://([^/]+)')  -- load-generator; domain() returns '' for hyphenated hosts
  peer.service)
```
RUM exclusion: `ResourceAttributes['telemetry.sdk.language'] != 'webjs'` (frontend-web). Client spans with no destination (`dns.lookup` on frontend, ~29 per 5 min; `resolve` on fraud-detection) are not exit spans.
Service classification: child Server/Consumer span, `TraceId` equal and `ParentSpanId = SpanId`. `checkout` calls gRPC peers by IP (`172.26.0.11:7070`), so for those 4 callees `dep` is an IP string and only the child join turns it into a service. SG gets the right name for free.
Kafka: producer `checkout` -> `kafka/orders`; consumers (accounting, fraud-detection) do not have the producer as parent, they carry a span LINK (`Links.TraceId/SpanId`).

---
## DC-DEP-01 Connection stats + destination map
- Source: RAW (exact). SG is a valid pre-aggregate for caller/callee/virtual-node totals (`traces_service_graph_request_total` counts, `_client` histogram Sum/Count). SM cannot (no destination).
- SQL RAN (`q/dep01.sql`, last 5 min): exit CTE + child join + `dep_cls` (ANY child => service) + min-max impact window over non-service rows. Result, 4 rows: `agent:8010 external/http 17 calls, 3 938 663 us, 3.4 tpm, err 1.0, impact 100`; `postgresql db/postgresql 7123, 6900 us, 1424.6 tpm, err 0.8423, impact 73.35`; `kafka/orders messaging/kafka 6, 137 346 us, impact 1.06`; `redis db/redis 485, 244 us, 97 tpm, err 0, impact 0`. Hand check of impact: (9.83M-0.02M)/(13.39M-0.02M)=73.35 per minute-normalised total time.
- SG alternative RAN (`q/sg_dep02.sql`): cumulative delta per series = `argMaxIf(Value,TimeUnix,TimeUnix<={to}) - argMaxIf(Value,TimeUnix,TimeUnix<{from})` grouped by Attributes + StartTimeUnix (no point before `from` gives 0, correct because a series starts at 0; collector restart = new StartTimeUnix = new series, so no reset arithmetic; `greatest(d,0)` as guard). Rows: `astronomy-db 7147 (6000 failed), valkey-cart 472, unknown 31, http://agent:8010/prompt 17, kafka 6`.
- Fidelity (SG vs RAW edge counts, `q/cmp_edges.sql`, RAW from 22:19, SG flush 22:25:59, RAW lag 0): frontend->product-catalog 1151 vs 1175 (-2.0 %), frontend-proxy->frontend 2679 vs 2727 (-1.8 %), cart->valkey-cart 554 vs 607 (-8.7 %), accounting->astronomy-db 7008 vs 8009 (-12.5 %: pending virtual edges during a 4000/min burst; failed 7000 vs 8000). Grand total over all edges 17902 (SG) vs 17731 (RAW; SG is higher only because RAW excludes RUM, 829+721 calls). SG trails RAW by the 30 s TTL (virtual edges), <=1 flush (60 s) and ingest lag. No systematic loss seen; differences are timing.
- Gap: names. SG names a virtual node by peer.service > server.address > http.url > `unknown`: `astronomy-db`, `valkey-cart`, `kafka` vs RAW `postgresql`, `redis`, `kafka/orders`. load-generator virtual nodes are full URLs (`http://frontend-proxy:8080/api/products/<id>`): unbounded series growth (4 URL series after 5 min). Option: drop http.url from the virtual-node peer attributes, or take the inventory from RAW.

## DC-DEP-02 Dependencies inventory
- Source: RAW (dep01.sql, NOT is_service) preferred (type/subtype, Kibana-style names, no TTL lag). SG fallback (virtual_node=server edges whose server never appears as a paired server).
- SQL RAN: both above.
- Fidelity: Kibana's fixture list is empty; here non-empty. Postgres: RAW 7123 calls err 0.8423 vs SG 7147 err 0.8395 (+0.3 %); kafka 6 vs 6; `agent:8010` 17 vs 17; redis 485 vs `valkey-cart` 472 (-2.7 %). SG failed = `failed=true` series of `request_total`; `request_failed_total` duplicates them, do not add both.
- Gap: SG type only via `client_db.system.name`/`client_messaging.system`; redis carries neither (SDK sends `db.system`, connector dimension is `db.system.name`). Option: add `db.system` to service_graph dimensions.

## DC-DEP-03 Sparklines and previous period
- Source: RAW at `{bucket}`; SG possible at 60 s resolution with `Value - lagInFrame(Value,1,0) OVER (PARTITION BY Attributes, StartTimeUnix ORDER BY TimeUnix)`. RAN on frontend->product-catalog: per-flush deltas 224/227/223/247 (RAW per start-minute 245/222/241/225); the first flush carries the pre-start backlog (52 virtual).
- SQL NOT RUN (RAW): dep01 `exit` CTE, `toStartOfInterval(Timestamp, INTERVAL {bucket} SECOND)`, `WITH FILL`.
- Fidelity: SG bucket = flush time (60 s), not span time; fine when bucket is a multiple of 60 s (Kibana min is 60 s). Latency per bucket = delta(Sum)/delta(Count), exact. Previous period `offset` is capped by the 72 h TTL.

## DC-DEP-04 Service dependencies table
- Source: RAW with `AND ServiceName={service}` (keep service rows, named by callee); SG `client={service}` equivalent for count/err/avg latency.
- RAN equivalent: cmp_edges.sql rows for caller frontend, SG column: ad 104, cart 372, checkout 8, currency 236, product-catalog 1151 (+52 virtual), recommendation 229, shipping 44. No env/version on SG (none in the demo either).

## DC-DEP-05 Time spent by dependency
- Source: RAW `sum(us)` per bucket, top 20; or SG `_client` histogram Sum delta (seconds, x1e6): exact (observed `Sum 38.077594107` for 977 calls = 39.0 ms avg, product-catalog->astronomy-db). SQL NOT RUN.

## DC-DEP-06 Dependency metadata
- Source: RAW newest span. Type derivation in lab (RAN inside dep01.sql): db.system(.name) => `db/<sys>`; Producer => `messaging/<messaging.system>`; else `external/http` (rpc.system present => `external/grpc`; note frontend's gRPC client spans carry only http.* attributes, so they classify as http).

## DC-DEP-07 Dependency charts
- Source: RAW (span.name or KQL filters force RAW). Unfiltered: SG per-flush avg/throughput/error. Kibana's cards are averages, so SG's coarse buckets do not matter. SQL NOT RUN. SG error rate = failed/(ok+failed) per flush, same count-weighted definition.

## DC-DEP-08 Upstream services
- Source: RAW `GROUP BY ServiceName WHERE dep={name}`, or SG `server={dep}` by `client` (RAN data: astronomy-db callers = accounting 7008, product-catalog 1270; valkey-cart caller = cart 554). Agent name `'opentelemetry/'||telemetry.sdk.language` needs RAW (SG has no resource attrs).

## DC-DEP-09 Operations tab
- Source: RAW only (needs SpanName of the exit span per destination). SM has span.name but no destination; SG has neither. UNAVAILABLE on SM/SG. SQL NOT RUN (contract query on `exit`).

## DC-DEP-10 Span samples
- Source: RAW. outcome from StatusCode (Unset => success). Transaction lookup: root span of the trace (`ParentSpanId=''`); browser traces start at frontend-web. SQL NOT RUN.

## DC-DEP-11 Latency distribution
- Source: RAW (`quantileExact` + 100-step log scale in the API layer). NOT RUN. UNAVAILABLE on SG (buckets 0.1,0.25,0.5,1,2.5,5,10 s cannot give 100 steps).
- Percentile error SG vs RAW: NOT measured (`q/sg_lat.sql` was running when Docker hung). Bound: first SG bucket is 0-100 ms; astronomy-db buckets [869,95,12,1,0,0,0,0], so p50 is linearly interpolated inside 0-100 ms and p95 inside 100-250 ms, error can be tens of ms.

## DC-MAP-01 Graph source
- Source: SG gives the edge list directly (build `ExitSpan[]` from rows: client, server, connection_type, virtual_node). `tracesCount` has no SG equivalent. `servicesData` (isolated services) from SM or `SELECT DISTINCT ServiceName ... SpanKind='Server'`.
- Edge set vs RAW parent/child (RAN, `q/cmp_edges.sql` + `q/sg_edges.sql`): every RAW (caller, callee) pair exists in SG with the same direction. SG-only: `client=user` virtual-client edges (server spans without a client parent, e.g. user->frontend-proxy 939, user->flagd 557), RUM frontend-web->frontend-proxy (1550), URL-named load-generator nodes.
- Virtual nodes duplicate real services: `cart->flagd` has 370 paired + 213 virtual (RAW: 199 with child + 199 without child); `frontend->product-catalog` 1151 paired + 52 virtual (exactly the 52 RAW spans without child in the first minute, minute 22:20). Rule for MAP-02: when a virtual `server` name also exists as a paired server for the same client, fold the counts into the real edge; otherwise it is a dependency node. Drop `client='user'` unless an entry-point node is wanted (Kibana has none).
- Kafka and the 30 s TTL: SG has `checkout->kafka` (virtual, `client_messaging.system=kafka`, 6 calls) and `user->fraud-detection` (`server_messaging.system=kafka`), but no kafka->accounting/fraud-detection edge: consumers have only a link, never a parent. Observed producer->consumer lag by link: avg 1405 ms, max 3710 ms (4004 links resolve to `checkout Producer orders publish`). A parent-based pair with lag > 30 s would expire into two virtual edges. RAW supplies the missing edge: `arrayJoin(arrayZip(Links.TraceId,Links.SpanId)) l ... JOIN otel_traces p ON p.TraceId=l.1 AND p.SpanId=l.2` (RAN), and gives the lag distribution (consumer Timestamp - producer Timestamp) which SG cannot.
- SQL RAN: `q/edges_raw.sql` (parent/child pairs, 36 rows), `q/sg_edges.sql` (51 rows), `q/cmp_edges.sql`.

## DC-MAP-02 Nodes, edges, grouping
- Post-processing unchanged. Span type for the grouping rule: SG only has `client_db.system.name` and `client_messaging.system` (redis edge has none, would be grouped as http; harmless below 4 targets). Only load-generator's 4-5 URL nodes could reach the 4-target threshold: on SG they stay separate URL nodes, on RAW they collapse to `frontend-proxy:8080`/`agent:8010`.
- Messaging step 2 (broker -> consumers): add edges from the link join above.

## DC-MAP-03 Dependency popover
- Source: SG (`server={dep}`, `client={source}`): calls and failed from `request_total`, latency from `_client` Sum/Count; or RAW (dep01 filtered). Same fidelity as DEP-07. SG pieces RAN in sg_dep02.sql; separate popover query NOT RUN.

## DC-MAP-04 Service node popover
- Reuse service-overview contracts (SM + runtime metrics). Not touched here.

## DC-MAP-05 Badges
- UNAVAILABLE: no alerts or SLO store. Return `{alerts:[],slos:[]}`.

## Lab observations
- SG facts verified: `request_total` already contains the `failed=true` series (equals `request_failed_total`; summing both double counts). `_server` histogram of virtual-server edges has Sum 0; only `_client` carries latency. `connection_type` is only `''` or `virtual_node` (`database`/`messaging_system` never appeared). ServiceName and ResourceAttributes empty on SG rows. All edges share one StartTimeUnix (22:20:58).
- accounting emits 1000-3000 Postgres client spans/min in bursts (Kafka backlog); 8000 failed in ~6 min, so `accounting->astronomy-db` (failed ratio 0.85) dominates dependency impact.
- RUM (`webjs`) is 1550 SG calls to frontend-proxy; SG cannot exclude it, RAW can.
- Envoy (frontend-proxy) client spans lack server.address; they carry `upstream_cluster` (`frontend`, `image-provider`, `flagservice`); SG names the callee by service (`flagd`).
- Pending to re-run when Docker is back: sg_lat.sql (percentile error), result samples for DEP-03/05/07/09/10/11.
