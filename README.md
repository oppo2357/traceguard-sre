# TraceGuard SRE

**Deterministic Multi-Agent Autonomous SRE & FinOps Orchestration SaaS** — built for the [Zyrelyx Global AI Hackathon](https://zyrelyx-global-ai-hackathon.devpost.com/).

- **Live Deployed Control Plane (Google Cloud Run):** https://traceguard-sre-262249810904.us-central1.run.app
- **Repository:** https://github.com/oppo2357/traceguard-sre
- **Runtime:** Pure Node.js 22+ ESM (zero external runtime npm dependencies, zero external API keys required)
- **Verification:** `27 / 27` automated tests passing (`npm test`)

---

## Why TraceGuard SRE?

Modern AI-native production stacks face two simultaneous operational hazards: **cascading reliability outages** (canary DB pool leaks, unjittered retry storms, rolling OOMKills) and **runaway FinOps burn** (recursive multi-agent LLM loops burning `$4,200/hr` before a human sees an alert). Yet unconstrained autonomous remediation agents are equally dangerous—an unguarded agent can drop a production schema or terminate 75% of a live fleet.

**TraceGuard SRE** solves this with a **4-Agent Deterministic Orchestration Engine** backed by:
1. **Fault-Tolerant Tool Execution (`src/tools.mjs`)** — exponential-backoff retries and a per-tool `CLOSED → OPEN → HALF_OPEN → CLOSED` circuit breaker that gracefully recovers from live transient HTTP `503` / `ETIMEDOUT` backend failures.
2. **Fail-Closed Policy Engine (`src/policy.mjs`)** — hard-blocks destructive operations (`drop_prod_schema`, `truncate_prod_table`, `>50%` fleet termination, unlisted actions, or FinOps cost ceiling breaches) and automatically routes bounded fallback mitigations + on-call escalations.
3. **SHA-256 Hash-Chained Audit Ledger (`src/audit.mjs`)** — every agent step and tool call is cryptographically linked (`prevHash → stepHash`) from genesis to head; any single-bit mutation invalidates verification immediately.
4. **Live SSE Control Plane + Time-Travel Replay (`public/`, `src/server.mjs`)** — real-time Server-Sent Events streaming of all 4 agents, interactive step-by-step replay scrubber, pre/post SLO & FinOps telemetry charts, live custom telemetry JSON execution, and one-click **OpenTelemetry OTLP JSON** & **Postmortem Markdown** exports.

---

## Architecture

```mermaid
flowchart LR
    Alert["Incoming Alert / Custom Telemetry JSON"] --> Triage["1. TriageAgent\nSEV1/SEV2 + Blast-Radius Graph"]
    Triage --> RCA["2. RootCauseAgent\n4 Tools + Backoff + Circuit Breaker"]
    RCA --> Policy["Fail-Closed PolicyGate\nAllowlist + <=50% Fleet + FinOps Cap"]
    Policy -->|Approved Bounded Actions| Rem["3. RemediationAgent\nRollback / Token Cap / Traffic Shed / Isolate"]
    Policy -->|Unsafe / Destructive Op| Escalate["Policy Block + Safe Fallback\nPagerDuty On-Call Escalation"]
    Rem --> Verifier["4. VerifierAgent\nSynthetic SLO Probes + Auto-Hold Hook"]
    Escalate --> Verifier
    Verifier --> Ledger["SHA-256 Hash-Chained Audit Trail\nprevHash -> stepHash"]
    Ledger --> Exports["SSE Live Console + OTel OTLP JSON + Postmortem MD"]
```

### 4-Agent Engine Breakdown (`src/agents/`)
| Agent | Module | Responsibility |
| --- | --- | --- |
| **`TriageAgent`** | `src/agents/triageAgent.mjs` | Parses p99 latency, 5xx error rate, hourly FinOps burn, and deploy SHA; classifies `SEV1`/`SEV2` and builds the service dependency blast-radius graph. |
| **`RootCauseAgent`** | `src/agents/rootCauseAgent.mjs` | Executes `query_metrics`, `correlate_logs`, `inspect_deploy_diff`, and `attribute_finops_burn` through `ToolExecutor` with exponential backoff and circuit-breaker recovery. |
| **`PolicyGate` + `RemediationAgent`** | `src/policy.mjs`, `src/agents/remediationAgent.mjs` | Validates candidate actions fail-closed (`rollback_deployment`, `cap_token_budget`, `shed_noncritical_traffic`, `isolate_pod_pool`); denies destructive or out-of-policy operations and computes hourly/daily FinOps savings. |
| **`VerifierAgent`** | `src/agents/verifierAgent.mjs` | Runs 4 synthetic post-remediation SLO & FinOps probes; triggers safety escalation hooks if SLOs do not recover; seals the SHA-256 hash chain. |

---

## Screenshots (Live Cloud Run Deployment)

### 1. Control Plane Overview — Runaway Multi-Agent Token Loop (`$4,200/hr` → `$152/hr`)
![Dashboard Overview](media/01-dashboard-overview.png)

### 2. Interactive 4-Agent Execution DAG & Time-Travel Replay Scrubber
![Agent DAG & Replay](media/02-agent-dag-replay.png)

### 3. Transient Tool 503 Fault Retries & Fail-Closed Policy Engine Blocking Unsafe Schema Drop
![Fault Retry & Policy Gate](media/03-fault-retry-policy-gate.png)

### 4. Custom Telemetry Payload Execution, Verified SHA-256 Chain & OTel/Postmortem Exports
![Custom Incident & Audit](media/04-custom-incident-otel-audit.png)

---

## Built-In Production Chaos Scenarios

1. **Runaway Multi-Agent Token Loop (`$4,200/hr`)** — `agent-orchestrator-prod` (`SEV1`): recursive LLM reflection loop halted via `cap_token_budget` + `shed_noncritical_traffic`, saving **`$4,048/hr` (`$97,152/day`)**.
2. **Canary v2.14 DB Connection Pool Exhaustion** — `checkout-api` (`SEV1`): leaked PostgreSQL pool connections rolled back to `v2.13.9` (`p99 6450ms → 192ms`, `5xx 23.6% → 0.13%`).
3. **Payment API 503 Cascading Retry Storm** — `payments-gateway` (`SEV1`): 11.2x unjittered retry amplification mitigated via `shed_noncritical_traffic` + `isolate_pod_pool`, saving **`$1,518/hr`**.
4. **EU-West Memory Leak OOM Cascade** — `search-indexer-eu` (`SEV2`): unbounded embedding cache isolated and rolled back, cutting p99 from `2940ms → 298ms`.
5. **Policy-Blocked Unsafe Schema Drop Escalation** — `ledger-core-db` (`SEV1`): Fail-Closed Policy Engine hard-blocks `drop_prod_schema` and `terminate_fleet_75pct`, isolates non-critical backfill writers, and escalates safely to DBA on-call.

---

## Live API Reference

| Method & Endpoint | Description |
| --- | --- |
| `GET /api/health` | Service health, uptime, version, scenario count, and aggregate FinOps/policy stats |
| `GET /api/scenarios` | Lists all 5 production SRE + FinOps chaos scenarios |
| `POST /api/incidents/run` | Executes a scenario (`scenarioId`, `injectToolFault`, `policyStrictMode`, `asyncStream`) |
| `POST /api/custom-incident` | Runs all 4 agents live on any custom telemetry JSON payload |
| `GET /api/incidents` | Lists recent incident runs with summary KPIs |
| `GET /api/incidents/:id` | Returns complete incident state, DAG status, steps, probes, and policy decisions |
| `GET /api/incidents/:id/stream` | Server-Sent Events (SSE) real-time stream of every agent step & DAG transition |
| `GET /api/incidents/:id/verify-chain` | Cryptographically recomputes and verifies the full SHA-256 hash chain |
| `GET /api/incidents/:id/export?format=otel\|markdown` | Downloads OpenTelemetry OTLP JSON trace spans or structured Postmortem Markdown |

---

## Quick Start & Testing

```bash
# Requires Node.js 22+ (zero external npm dependencies)
git clone https://github.com/oppo2357/traceguard-sre.git
cd traceguard-sre

# Run all 27 automated tests (scenarios, retries, circuit breaker, policy engine, tamper detection, HTTP/SSE)
npm test

# Start locally on http://localhost:8080
npm start
```

### Deploy to Google Cloud Run

```bash
gcloud run deploy traceguard-sre \
  --source . \
  --region us-central1 \
  --allow-unauthenticated
```

---

## License

MIT — see [LICENSE](LICENSE).
