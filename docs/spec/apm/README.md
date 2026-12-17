# APM spec (Kibana APM on the OTel collector dataset)

Build plan: https://claude.ai/artifact/SJcaLRdeDPf2HaxA8UDEPY (decision D96). Feature priorities: https://claude.ai/artifact/WxAFprSavAMhvfag9injqv. Kibana behaviour spec (Claude doc): https://claude.ai/artifact/AKSwHjpvU2sYUBm4y7u8ff.

| File | What |
| --- | --- |
| `behaviour-*.md` | What Kibana 9.6 APM does, screen by screen (APM-* ids), probed with Playwright; `behaviour-licensed.md` = trial-licence features (APM-LIC-*) |
| `contracts/*.md` | Kibana's data contract per panel (DC-* ids): endpoint, ES query, formula, buckets |
| `rebase/*.md` | The same DC-* ids re-based on the user's collector: source (SM / SG / RAW), ClickHouse SQL run on the lab, fidelity vs Kibana, collector options |
| `logs.md` | APM logs features (APM-LOGS-*) |
| `metrics.md` | APM metrics features (APM-MET-*) |
| `lab/` | Lab dataset schema (`SCHEMA.md`) and exporter DDL |

Lab: `C:/Users/Ariel/otel-lab` (OpenTelemetry Demo + the user's collector config + a logs pipeline; ClickHouse on host ports 18123/19000, password `clickhouse`; state in `STATE.md`). In Grafana :3000 the lab is the datasource `apm-lab` (added through the API, not provisioned) with shared data views `shared_apm_traces` / `shared_apm_logs` (re-post them after a Grafana restart: provisioning resets jsonData).
