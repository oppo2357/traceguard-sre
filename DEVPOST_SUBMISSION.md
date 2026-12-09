# Devpost Submission Copy — Zyrelyx Global AI Hackathon

Copy-paste ready fields for `https://zyrelyx-global-ai-hackathon.devpost.com/`.

---

## Project Title
`TraceGuard SRE`

## Tagline (<= 120 chars)
`Deterministic 4-agent autonomous SRE & FinOps platform with circuit-breaker retries, fail-closed policy & SHA-256 audit.`

## Built With (Tags)
`node.js`, `javascript`, `google-cloud-run`, `docker`, `opentelemetry`, `server-sent-events`, `multi-agent`, `finops`, `sre`, `sha256`

## Try It Out Links
- **Live Cloud Run App:** `https://traceguard-sre-262249810904.us-central1.run.app`
- **GitHub Repository:** `https://github.com/oppo2357/traceguard-sre`
- **Live Health Endpoint:** `https://traceguard-sre-262249810904.us-central1.run.app/api/health`

---

## About the Project (Markdown Body)

### Inspiration
Production AI systems now fail in two intertwined ways: classic reliability cascades (canary database pool leaks, retry storms, rolling OOMKills) and **runaway FinOps spend** (recursive multi-agent token loops burning `$4,200/hr` before a human even acknowledges a pager alert). At the same time, giving an autonomous agent unrestricted write access to production infrastructure is unacceptable—a single hallucinated remediation can drop a live database schema or terminate 75% of the fleet.

We built **TraceGuard SRE** to prove that autonomous SRE & FinOps orchestration can be **fast, deterministic, fault-tolerant, fail-closed, and cryptographically auditable**—deployed live as a zero-dependency Cloud Run SaaS that any judge can test immediately with zero API keys.

### What It Does
TraceGuard SRE runs a real **4-Agent Autonomous Incident Response Pipeline** streamed live over Server-Sent Events (SSE):

1. **`TriageAgent`** parses incoming telemetry (p99 latency, 5xx error rate, hourly FinOps spend, deploy SHA), classifies `SEV1`/`SEV2`, computes a composite risk score, and builds the directed service dependency blast-radius graph.
2. **`RootCauseAgent`** invokes four structured diagnostic tools (`query_metrics`, `correlate_logs`, `inspect_deploy_diff`, `attribute_finops_burn`) through a **Fault-Tolerant Tool Runtime** featuring exponential-backoff retries and a per-tool **`CLOSED → OPEN → HALF_OPEN → CLOSED` Circuit Breaker**. Judges can toggle **Inject Tool 503 Fault** to watch live HTTP 503 / timeout injection recover automatically in real time.
3. **`PolicyGate` + `RemediationAgent`** validates every candidate remediation action against a **Fail-Closed Policy Engine**. Safe bounded actions (`cap_token_budget`, `rollback_deployment`, `shed_noncritical_traffic`, `isolate_pod_pool`) execute immediately; destructive or out-of-policy proposals (`drop_prod_schema`, `truncate_prod_table`, `>50%` fleet termination, unlisted actions, or FinOps cost ceiling violations) are hard-blocked (`DENY`) and routed to bounded safe fallback + human on-call escalation.
4. **`VerifierAgent`** executes synthetic post-remediation SLO & FinOps probes, triggers an automatic safety escalation hook if SLOs do not fully recover, and seals every step into a **SHA-256 Hash-Chained Audit Ledger** (`prevHash → stepHash`).

Operators can inspect any run using the **Step-by-Step Time-Travel Replay Scrubber**, submit their own **Custom Telemetry JSON Payload** live, verify chain integrity via `/api/incidents/:id/verify-chain`, and download **OpenTelemetry OTLP JSON spans** or a **Postmortem Markdown report** in one click.

### How We Built It
- **Zero-Dependency Node.js 22 ESM Backend (`src/`):** Pure built-in `node:http`, `node:crypto`, `node:events`, and `node:test`. No external runtime npm bloat, sub-100ms cold start, minimal Alpine Docker image.
- **5 Built-In Production Chaos Scenarios (`src/scenarios.mjs`):**
  1. *Runaway Multi-Agent Token Loop (`$4,200/hr`)* — saves `$4,048/hr` (`$97,152/day`)
  2. *Canary v2.14 DB Connection Pool Exhaustion* — drops p99 from `6450ms → 192ms`
  3. *Payment API 503 Cascading Retry Storm* — breaks 11.2x retry amplification, saves `$1,518/hr`
  4. *EU-West Memory Leak OOM Cascade* — isolates leaking zone and rolls back unbounded cache
  5. *Policy-Blocked Unsafe Schema Drop Escalation* — blocks `drop_prod_schema` and `terminate_fleet_75pct`, preserving ledger integrity
- **Dark-Studio Operations Console (`public/`):** High-contrast, responsive control plane featuring an interactive 4-Agent Execution DAG, dual SVG SLO & FinOps recovery charts, blast-radius & policy guardrail panels, Time-Travel Replay Scrubber, and Custom Payload modal.
- **Automated Verification (`test/traceguard.test.mjs`):** 27 automated tests verifying all 5 scenarios, circuit-breaker retries, fail-closed policy enforcement, SHA-256 tamper detection, custom payloads, OTLP/Markdown exports, and HTTP/SSE endpoints.

### Challenges We Ran Into
- **Deterministic Circuit Breaker Verification Across OS Timers:** Ensuring the `CLOSED → OPEN → HALF_OPEN → CLOSED` state machine emits unambiguous cooldown telemetry even in fast sub-20ms test runs required explicitly tracking open-state cooldown transitions independent of OS timer tick granularity.
- **Canonical Cryptographic Hashing:** Guaranteeing reproducible SHA-256 audit digests across nested tool inputs/outputs required implementing deterministic sorted-key canonical JSON serialization (`stableStringify`) so tamper checks never produce false positives while catching any single-field mutation.

### Accomplishments That We're Proud Of
- **27 / 27 passing automated tests** including cryptographic tamper-detection tests that mutate an audited step and prove `/verify-chain` catches the exact broken sequence number.
- **Live Cloud Run deployment** with real Server-Sent Events streaming and interactive Custom Telemetry JSON submission so judges can stress-test the 4-agent engine immediately in the browser.
- **Zero external API keys or brittle third-party dependencies**, making every demonstration 100% reliable and reproducible.

### What We Learned
Combining **FinOps spend telemetry** directly inside the SRE incident loop transforms remediation priorities—catching runaway multi-agent token loops in seconds instead of waiting for next-day cloud billing alerts—while a **fail-closed policy gate** makes autonomous execution safe enough for Tier-0 production services.

### What's Next for TraceGuard SRE
- Native webhook ingestion adapters for Prometheus Alertmanager, Datadog, and PagerDuty.
- Pluggable OPA/Rego policy bundles alongside the built-in fail-closed invariant engine.
- Signed OTLP collector forwarding directly to Grafana Tempo, Jaeger, and Cloud Trace.

---

## Media Checklist
- `media/01-dashboard-overview.png` (`1280×800`)
- `media/02-agent-dag-replay.png` (`1280×800`)
- `media/03-fault-retry-policy-gate.png` (`1280×800`)
- `media/04-custom-incident-otel-audit.png` (`1280×800`)
- `media/traceguard-sre-demo.mp4` (`1920×1080`, `h264 + aac`, narrated English walkthrough — upload to YouTube/Vimeo or Devpost video field)
