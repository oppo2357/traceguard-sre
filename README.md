# TraceGuard SRE

**A rule-based incident response simulator for SRE and FinOps** — built for the [Zyrelyx Global AI Hackathon](https://zyrelyx-global-ai-hackathon.devpost.com/).

- **Interactive simulator (Google Cloud Run):** https://traceguard-sre-262249810904.us-central1.run.app
- **Repository:** https://github.com/oppo2357/traceguard-sre
- **Runtime:** Pure Node.js 22+ ESM (zero external runtime npm dependencies, zero external API keys required)
- **Verification:** `30 / 30` automated tests passing (`npm test`)

---

## Reproduce one decision

Run `node scripts/verify-demo.mjs` with Node 22+ after cloning. Add `--live` to read the public demo over HTTP. The script checks the token-loop fixture, recomputes each step hash locally, matches the server head and exported spans, then changes the last result by one dollar in a private copy. Verification must fail at the edited step. No remote writes are made.

The simulation uses predefined recovery profiles. For a successful run, the estimated reduction is the positive difference between the starting and ending hourly rates. Failed checks, policy vetoes and escalation-only responses receive zero credit. Replaying a scenario does not accumulate savings. No infrastructure is changed, no pager is called and no billing data is used.

The ledger detects edits against an unchanged chain. A party able to rewrite the entire history and head could recompute it. The demo has no independent signature or durable storage. Use fictional input only. Runs are visible to other visitors on the same instance and can disappear on restart.

## Why TraceGuard SRE?

Modern AI-native production stacks face two simultaneous operational hazards: **cascading reliability outages** (canary DB pool leaks, unjittered retry storms, rolling OOMKills) and **runaway FinOps burn** (recursive multi-agent LLM loops burning `$4,200/hr` before a human sees an alert). Yet unconstrained autonomous remediation agents are equally dangerous—an unguarded agent can drop a production schema or terminate 75% of a live fleet.

**TraceGuard SRE** models these decisions with a **4-Agent Deterministic Orchestration Engine** backed by:
1. **Fault-Tolerant Tool Execution (`src/tools.mjs`)** — exponential-backoff retries and a per-tool `CLOSED → OPEN → HALF_OPEN → CLOSED` circuit breaker that gracefully recovers from injected transient HTTP `503` / `ETIMEDOUT` backend failures.
2. **Fail-Closed Policy Engine (`src/policy.mjs`)** — hard-blocks destructive operations (`drop_prod_schema`, `truncate_prod_table`, `>50%` fleet termination, unlisted actions, or FinOps cost ceiling breaches) and simulates bounded fallback mitigations + on-call escalations.
3. **SHA-256 Hash-Chained Audit Ledger (`src/audit.mjs`)** — every agent step and tool call is cryptographically linked (`prevHash → stepHash`) from genesis to head; editing an audited field without rehashing breaks the chain.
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
| **`PolicyGate` + `RemediationAgent`** | `src/policy.mjs`, `src/agents/remediationAgent.mjs` | Validates candidate actions fail-closed (`rollback_deployment`, `cap_token_budget`, `shed_noncritical_traffic`, `isolate_pod_pool`); denies destructive or out-of-policy operations and records per-action estimates. |
| **`VerifierAgent`** | `src/agents/verifierAgent.mjs` | Runs 4 synthetic post-remediation SLO & FinOps probes; triggers safety escalation hooks if SLOs do not recover; seals the SHA-256 hash chain. |

---

## Simulator screenshots

### 1. Control Plane Overview — Runaway Multi-Agent Token Loop (`$4,200/hr` → `$152/hr`)
![Dashboard Overview](media/01-dashboard-overview.png)

### 2. Interactive 4-Agent Execution DAG & Time-Travel Replay Scrubber
![Agent DAG & Replay](media/02-agent-dag-replay.png)

### 3. Transient Tool 503 Fault Retries & Fail-Closed Policy Engine Blocking Unsafe Schema Drop
![Fault Retry & Policy Gate](media/03-fault-retry-policy-gate.png)

### 4. Custom Telemetry Payload Execution, Verified SHA-256 Chain & OTel/Postmortem Exports
![Custom Incident & Audit](media/04-custom-incident-otel-audit.png)

---

## Built-In Simulated Chaos Scenarios

1. **Runaway Multi-Agent Token Loop (`$4,200/hr`)** — `agent-orchestrator-prod` (`SEV1`): recursive LLM reflection loop halted via `cap_token_budget` + `shed_noncritical_traffic`, a simulated rate reduction of **`$4,048/hr`**.
2. **Canary v2.14 DB Connection Pool Exhaustion** — `checkout-api` (`SEV1`): leaked PostgreSQL pool connections rolled back to `v2.13.9` (`p99 6450ms → 192ms`, `5xx 23.6% → 0.13%`).
3. **Payment API 503 Cascading Retry Storm** — `payments-gateway` (`SEV1`): 11.2x unjittered retry amplification mitigated via `shed_noncritical_traffic` + `isolate_pod_pool`, a simulated rate reduction of **`$1,518/hr`**.
4. **EU-West Memory Leak OOM Cascade** — `search-indexer-eu` (`SEV2`): unbounded embedding cache isolated and rolled back, cutting p99 from `2940ms → 298ms`.
5. **Policy-Blocked Unsafe Schema Drop Escalation** — `ledger-core-db` (`SEV1`): Fail-Closed Policy Engine hard-blocks `drop_prod_schema` and `terminate_fleet_75pct`, isolates non-critical backfill writers, and escalates safely to DBA on-call.

---

## Live API Reference

| Method & Endpoint | Description |
| --- | --- |
| `GET /api/health` | Service health, uptime, version, scenario count, and aggregate FinOps/policy stats |
| `GET /api/scenarios` | Lists all 5 simulated SRE + FinOps chaos scenarios |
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

# Run all 30 automated tests (scenarios, retries, circuit breaker, policy engine, tamper detection, HTTP/SSE)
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

## Credits and demo recording

The app uses Node.js built-ins, browser APIs, SVG, Google Fonts (Inter and JetBrains Mono), Docker's Node Alpine image and Google Cloud Run. Trace exports use OpenTelemetry conventions. No foundation model runs in the response loop.

Optional recording tools include Python, Playwright with Chromium, edge-tts (Microsoft Andrew voice) and FFmpeg. With a local instance running, `python scripts/capture_media.py http://localhost:8080` generates the narration and stills using an online voice service. Then `python scripts/record_walkthrough.py http://localhost:8080` records the interactive version in `media/traceguard-live.mp4`. The recording adds captions and outlines selected controls. It checks both download formats. Only use this workflow with synthetic fixtures on a local instance.

## License

MIT — see [LICENSE](LICENSE).
