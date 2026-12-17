# R6 gaps (r6-gaps, branch feat/apm-r6-gaps)

Row | status before | what I did / still missing
--- | --- | ---
GLOBAL-02 header Alerts popover, global pages | MISSING | DONE. AlertsMenu in the shell header on services/traces/dependencies/map; the rule form gets a service picker when none is on screen (serviceNames.ts). Commit "header Alerts menu on the services...". Touches ApmShell.tsx header only (small block, marked).
GLOBAL-02 header kebab | PARTIAL | DONE for Settings (HeaderMenu.tsx). Storage explorer entry stays out (P6).
TRACES-01 header kebab | MISSING | DONE with the same header block (global pages incl. traces).
SIG-09 investigation guide, related dashboards | MISSING | DONE. Guide stored in the rule's description annotation, dashboards in the rule params; both shown in the Alerts tab detail drawer. Dashboards via /api/search (dashboards.ts).
OVR-02 Dashboards tab | MISSING | DONE. pages/ServiceDashboardsTab.tsx: dashboards tagged service.name:<svc> plus title search. Spec defines only the tab, so contents are my design.
DEPMAP-02 destination value suggestions | PARTIAL | DONE. Virtual field span.destination.service.resource (virtualFields.ts) = the dependency destination expression; offered in field and value suggestions and filters every page.
LOGS-04 pattern filter in URL | PARTIAL | DONE (lpat key, logPatternFilters.ts).
OVR-04 partial-bucket warning | MISSING (audit) | Was done for transaction charts; now on overview, dependencies, errors, error group, metrics, log volume charts.
GLOBAL-06 comparison on traces/errors | PARTIAL | Already done after audit (f47103a). Checkbox vs select left: cosmetic.
GLOBAL-14 settings | PARTIAL | Default env and max services done after audit. "Inspect queries" not added: Observe's query diagnostics drawer covers it.
OVR-07 / TXN-06 map card and transaction map | PARTIAL/MISSING | Done after audit (37724ca compact canvas).
LIC-02 CPU/memory in popover | MISSING | Done after audit (3c8d110). Mini charts in the popover: still missing (serviceMap files, owned by the service-groups agent).
MET-06 estimated, MET-09 Go tiles | PARTIAL | Done after audit (0be7cbc).
LOGS-06, SIG-03, LOGS-09 hand-offs | PARTIAL/MISSING | Done after audit (2f11906).
LOGS-14 EventName chip | PARTIAL | EventName is a label before the body in the Grafana logs panel; the empty-body fallback exists. Left as is.
LIC-08 derived annotations | PARTIAL | Spec reconciled in bfa3f1e.
LIC-03 Hide controls / Copy to dashboard | MISSING | Left: ServiceMapGraph/serviceMap files are another agent's; Copy to dashboard has no Grafana equivalent.
DEPMAP-09 missing-connections diagnostic | MISSING | Left: serviceMap files (same reason).
SIG-09 connectors | PARTIAL | Left: email and webhook only; Slack/PagerDuty are useless air-gapped, delivery needs a live run.
LAYOUT responsive | PARTIAL | Out of scope (desktop only).
