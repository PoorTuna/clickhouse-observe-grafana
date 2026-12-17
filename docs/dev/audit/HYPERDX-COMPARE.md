# HyperDX vs Observe (same ClickHouse data), 2026-12-17 (agent report, saved by coordinator)

Raw: results.jsonl, sql/, explain-*.txt, obs-map-sql*.txt, hdx-map-sql.txt, agree-*.tsv, shots/. HyperDX 2.45.0 container `hyperdx-compare` (stopped; :18080, a@a.com / Passw0rd!Passw0rd; remove with `docker rm hyperdx-compare`).

## Timings (ms to ready, median of 3; lab live, about +-30 % noise)
| view | range | Observe | HyperDX |
|---|---|---|---|
| Service map | 15 m / 1 h | 5032 / 5150 | 3242 / 3705 |
| Service map | 6 h | old 11431; new probe 5248-8742 | 3895 |
| Service map | 24 h | old 22385; new probe 8973-16715 (ClickHouse busy) | 8354 |
| Trace list | 15 m / 1 h / 6 h / 24 h | 6157 / 4682 / 4974 / 4328 | 4371 / 3992 / 2726 / 3095 |
| Raw span search (Discover) | same | 3964 / 2811 / 2360 / 3093 | same as above |
| Waterfall, 203 spans | any | **3413** | 4948 (6964 all requests) |
| Service overview, first data | 15 m / 1 h / 6 h / 24 h | 3412 / 3480 / 4278 / 5740 | 2562 / 3012 / 5915 / 3617 |
Fixed boot: Observe's first query at about 2.0-2.5 s, HyperDX at 1.3-1.5 s (Grafana app boot).

## Why HyperDX's map is faster
- Its map is one sampled self-join (1 in 10 by TraceId), with no dependency branch and no RUM sub-select. Observe's old map was 4 scans plus RUM probes plus 8 map lookups for the dependency destination. The new probe build reads all client/producer and server spans unsampled (34 M rows at 24 h).
- Old query variants at 24 h: edge branch only 6.4-8.1 s (no RUM NOT IN: 3.5-4.8 s); dependency branch 12.8-13.8 s; the dest expression alone 8 s.
- Indexes: the same pruning for both (EXPLAIN). The gap is the scan count and the dependency work.

## Findings ranked (file -> change -> gain)
1. Sample the probe build's full-range volume and node scans (cityHash64(TraceId) % N, x N): serviceMap.ts -> 24 h about 4-6 s.
2. Two requests: a sampled edges/nodes query (draw first), then dependencies: serviceMapEdgesQuery + ServiceMapGraph useContract.
3. Drop the RUM `NOT IN (SELECT DISTINCT ... webjs)`; filter RUM services client-side from DC-MAP-03 languages: 1.5-3 s.
4. The dependency destination over all client spans: sample it, or a MATERIALIZED Destination column (schema): about 8 s -> under 1 s.
5. Start the side queries (DC-MAP-04 consumers, unsampled 15 M rows 5-7 s; DC-MAP-03) after the map; sample DC-MAP-04.
6. Overview MapPanel runs the full map: filter on ServiceName (leading sort key) -> 24 h overview 6.2 -> about 3.5 s.
7. Discover histogram reads all rows (2.1 s at 24 h): chunk recent-first or sample (src/data/).
8. Trace list re-reads the range (groups + joined attributes, 19 M rows at 24 h): argMax in one pass.

## Where Observe is faster
Waterfall (3.4 s vs 4.9 s; 45 KB vs 691 KB), map page payload (18 KB vs 178 KB), and much less ClickHouse read on search pages (HyperDX sidebar metadata reads 0.7-2 GB).

## Data agreement (1 h, same 10 % sample, old SQL)
All 23 common service edges have identical calls; 16 service nodes both. HyperDX also draws frontend-web -> frontend-proxy (RUM, excluded by Observe on purpose). Observe adds 6 dependency rows (postgresql, redis, kafka). Unexplained: frontend-proxy node calls 30,930 (Observe) vs 40,490 (HyperDX).
