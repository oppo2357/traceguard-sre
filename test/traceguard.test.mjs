import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appendAuditedStep, verifyAuditChain, GENESIS_HASH } from '../src/audit.mjs';
import { evaluateActionPolicy, evaluateRemediationPlan } from '../src/policy.mjs';
import { CircuitBreaker, ToolExecutor } from '../src/tools.mjs';
import { SCENARIOS } from '../src/scenarios.mjs';
import { IncidentOrchestrator } from '../src/orchestrator.mjs';
import { exportOtelJson, exportPostmortemMarkdown } from '../src/exporters.mjs';
import { createApp } from '../src/server.mjs';

describe('SHA-256 Hash-Chained Audit Ledger', () => {
  it('1. Links steps deterministically from GENESIS_HASH and verifies intact chain', () => {
    const chain = [];
    appendAuditedStep(chain, {
      incidentId: 'inc-test-1',
      agent: 'TriageAgent',
      phase: 'triage',
      action: 'classify',
      status: 'completed',
      input: { b: 2, a: 1 },
      output: { severity: 'SEV1' },
    });
    appendAuditedStep(chain, {
      incidentId: 'inc-test-1',
      agent: 'VerifierAgent',
      phase: 'verifier',
      action: 'seal',
      status: 'completed',
      input: { count: 2 },
      output: { valid: true },
    });

    assert.equal(chain[0].prevHash, GENESIS_HASH);
    assert.equal(chain[1].prevHash, chain[0].stepHash);
    assert.equal(chain[0].stepHash.length, 64);

    const check = verifyAuditChain(chain);
    assert.equal(check.valid, true);
    assert.equal(check.verifiedCount, 2);
    assert.equal(check.headHash, chain[1].stepHash);
  });

  it('2. Detects single-field payload tampering in any step', () => {
    const chain = [];
    appendAuditedStep(chain, {
      incidentId: 'inc-tamper',
      agent: 'TriageAgent',
      phase: 'triage',
      action: 'classify',
      status: 'completed',
      input: { hourlyBurnUsd: 4200 },
      output: { severity: 'SEV1' },
    });
    appendAuditedStep(chain, {
      incidentId: 'inc-tamper',
      agent: 'RemediationAgent',
      phase: 'remediation',
      action: 'cap_token_budget',
      status: 'completed',
      input: { maxTokens: 8192 },
      output: { applied: true },
      finopsDeltaUsdPerHr: 3980,
    });

    // Mutate a field inside step #1 after sealing
    const tampered = structuredClone(chain);
    tampered[0].output.severity = 'SEV2';

    const check = verifyAuditChain(tampered);
    assert.equal(check.valid, false);
    assert.equal(check.brokenAt, 1);
    assert.match(check.reason, /digest mismatch|tampered/i);
  });

  it('3. Detects broken prevHash link between steps', () => {
    const chain = [];
    appendAuditedStep(chain, {
      incidentId: 'inc-link',
      agent: 'TriageAgent',
      phase: 'triage',
      action: 'step1',
      status: 'completed',
    });
    appendAuditedStep(chain, {
      incidentId: 'inc-link',
      agent: 'VerifierAgent',
      phase: 'verifier',
      action: 'step2',
      status: 'completed',
    });

    const tampered = structuredClone(chain);
    tampered[1].prevHash = 'f'.repeat(64);
    const check = verifyAuditChain(tampered);
    assert.equal(check.valid, false);
    assert.equal(check.brokenAt, 2);
    assert.match(check.reason, /Broken prevHash/i);
  });

  it('4. Rejects empty audit chains', () => {
    const check = verifyAuditChain([]);
    assert.equal(check.valid, false);
    assert.equal(check.totalCount, 0);
  });
});

describe('Fail-Closed Policy Engine', () => {
  it('5. Allows bounded allowlisted actions within fleet and FinOps ceilings', () => {
    const res = evaluateActionPolicy({
      action: 'cap_token_budget',
      target: 'agent-orchestrator-prod',
      fleetImpactPct: 10,
      estimatedCostExposureUsd: 45,
    });
    assert.equal(res.decision, 'ALLOW');
    assert.equal(res.violations.length, 0);
  });

  it('6. Blocks destructive prod schema drop operations unconditionally', () => {
    const res = evaluateActionPolicy({
      action: 'drop_prod_schema',
      target: 'ledger-core-db',
      fleetImpactPct: 100,
      estimatedCostExposureUsd: 900,
    });
    assert.equal(res.decision, 'DENY');
    assert.ok(res.violations.some((v) => v.rule === 'RULE_FORBIDDEN_DESTRUCTIVE_OP'));
  });

  it('7. Blocks >50% fleet termination even for allowlisted action names', () => {
    const res = evaluateActionPolicy({
      action: 'isolate_pod_pool',
      target: 'checkout-api',
      fleetImpactPct: 65,
      estimatedCostExposureUsd: 50,
    });
    assert.equal(res.decision, 'DENY');
    assert.ok(res.violations.some((v) => v.rule === 'RULE_MAX_FLEET_BLAST_RADIUS'));
  });

  it('8. Fails closed on unknown/unlisted remediation actions', () => {
    const res = evaluateActionPolicy({
      action: 'run_arbitrary_shell_script',
      target: 'payments-gateway',
      fleetImpactPct: 5,
      estimatedCostExposureUsd: 10,
    });
    assert.equal(res.decision, 'DENY');
    assert.ok(res.violations.some((v) => v.rule === 'RULE_ALLOWLIST_FAIL_CLOSED'));
  });

  it('9. Enforces tighter limits in strict policy mode (fleet <= 35%, cost <= $250/hr)', () => {
    const standard = evaluateActionPolicy(
      {
        action: 'rollback_deployment',
        target: 'search-indexer-eu',
        fleetImpactPct: 40,
        estimatedCostExposureUsd: 300,
      },
      { policyStrictMode: false },
    );
    const strict = evaluateActionPolicy(
      {
        action: 'rollback_deployment',
        target: 'search-indexer-eu',
        fleetImpactPct: 40,
        estimatedCostExposureUsd: 300,
      },
      { policyStrictMode: true },
    );
    assert.equal(standard.decision, 'ALLOW');
    assert.equal(strict.decision, 'DENY');
    assert.ok(strict.violations.some((v) => v.rule === 'RULE_MAX_FLEET_BLAST_RADIUS'));
    assert.ok(strict.violations.some((v) => v.rule === 'RULE_FINOPS_ACTION_COST_CEILING'));
  });

  it('10. Injects human escalation fallback whenever any candidate action is blocked', () => {
    const plan = evaluateRemediationPlan([
      {
        action: 'truncate_prod_table',
        target: 'ledger-core-db',
        fleetImpactPct: 100,
        estimatedCostExposureUsd: 800,
      },
      {
        action: 'isolate_pod_pool',
        target: 'ledger-core-db',
        fleetImpactPct: 25,
        estimatedCostExposureUsd: 30,
      },
    ]);
    assert.equal(plan.decision, 'ALLOW_WITH_BLOCKS');
    assert.equal(plan.blockedCount, 1);
    assert.equal(plan.requiresHumanEscalation, true);
    assert.ok(plan.approvedActions.some((a) => a.action === 'escalate_human_oncall'));
  });
});

describe('Circuit Breaker & Fault-Tolerant Tool Retries', () => {
  it('11. Transitions CLOSED -> OPEN -> HALF_OPEN -> CLOSED under transient faults', async () => {
    const executor = new ToolExecutor({ injectToolFault: true, fastMode: true, maxRetries: 3 });
    const exec = await executor.execute(
      'query_metrics',
      { service: 'agent-orchestrator-prod' },
      async (inp) => ({ okService: inp.service }),
      { faultEligible: true },
    );
    assert.equal(exec.ok, true);
    assert.equal(exec.retries, 2);
    assert.equal(exec.circuitBreakerState, 'CLOSED');
    assert.deepEqual(exec.circuitTransitions, ['CLOSED', 'OPEN', 'HALF_OPEN', 'CLOSED']);
    assert.ok(exec.attempts.some((a) => a.status === 'FAILED_RETRYABLE'));
    assert.ok(exec.attempts.some((a) => a.status === 'CIRCUIT_OPEN_COOLDOWN'));
  });

  it('12. CircuitBreaker unit transitions cleanly when cooldown elapses', () => {
    const cb = new CircuitBreaker({ failureThreshold: 2, cooldownMs: 50 });
    assert.equal(cb.canAttempt(1000), true);
    cb.recordFailure(1000);
    assert.equal(cb.state, 'CLOSED');
    cb.recordFailure(1005);
    assert.equal(cb.state, 'OPEN');
    assert.equal(cb.canAttempt(1020), false);
    assert.equal(cb.canAttempt(1060), true);
    assert.equal(cb.state, 'HALF_OPEN');
    cb.recordSuccess();
    assert.equal(cb.state, 'CLOSED');
  });
});

describe('All 5 Chaos Scenarios End-to-End Orchestration', () => {
  const orchestrator = new IncidentOrchestrator();

  for (let i = 0; i < SCENARIOS.length; i += 1) {
    const sc = SCENARIOS[i];
    it(`${13 + i}. Runs scenario '${sc.id}' end-to-end with verified SHA-256 chain`, async () => {
      const incident = await orchestrator.runScenario(sc.id, {
        injectToolFault: sc.id === 'payment-retry-storm',
        policyStrictMode: false,
        stepDelayMs: 0,
      });

      assert.equal(incident.scenarioId, sc.id);
      assert.equal(incident.severity, sc.expectedSeverity);
      assert.ok(incident.steps.length >= 8, 'Expected at least 8 audited steps across 4 agents');
      assert.equal(incident.verification.chainVerification.valid, true);

      if (sc.id === 'unsafe-schema-drop') {
        assert.equal(incident.status, 'ESCALATED_SAFE_FALLBACK');
        assert.equal(incident.remediation.policyReport.blockedCount, 2);
        assert.ok(incident.verification.safetyHook.triggered);
      } else {
        assert.equal(incident.status, 'RESOLVED');
        assert.equal(incident.verification.allProbesPassed, true);
        assert.ok(incident.summary.hourlySavingsUsd > 0);
      }

      if (sc.id === 'payment-retry-storm') {
        assert.ok(incident.rootCause.totalRetries >= 4, 'Injected faults should trigger retries across eligible tools');
        assert.ok(incident.rootCause.circuitTransitionsObserved.length >= 2);
      }
    });
  }
});

describe('Exporters (OpenTelemetry OTLP JSON & Postmortem Markdown)', () => {
  it('18. Exports valid OTLP-compatible JSON spans with SHA-256 hash attributes', async () => {
    const orchestrator = new IncidentOrchestrator();
    const incident = await orchestrator.runScenario('runaway-token-loop', { stepDelayMs: 0 });
    const otel = exportOtelJson(incident);

    assert.equal(otel.schemaVersion, 'otlp-json/v1');
    const spans = otel.resourceSpans[0].scopeSpans[0].spans;
    assert.equal(spans.length, incident.steps.length + 1);
    const stepSpan = spans[1];
    assert.ok(stepSpan.attributes.some((a) => a.key === 'traceguard.step_hash'));
    assert.ok(stepSpan.attributes.some((a) => a.key === 'traceguard.prev_hash'));
  });

  it('19. Exports comprehensive Postmortem Markdown with SLO table and audit hashes', async () => {
    const orchestrator = new IncidentOrchestrator();
    const incident = await orchestrator.runScenario('canary-db-pool', { stepDelayMs: 0 });
    const md = exportPostmortemMarkdown(incident);

    assert.match(md, /# TraceGuard SRE Postmortem/);
    assert.match(md, /VERIFIED INTACT/);
    assert.match(md, /p99_latency_probe/);
    assert.match(md, /checkout-api/);
  });
});

describe('HTTP + SSE Live API Server', () => {
  let server;
  let baseUrl;
  let orchestrator;

  before(async () => {
    const app = await createApp({ seedInitial: true });
    server = app.server;
    orchestrator = app.orchestrator;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('20. GET /api/health returns 200 with activeScenarios=5 and version', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.activeScenarios, 5);
    assert.equal(body.version, '1.0.0');
  });

  it('21. GET /api/scenarios returns all 5 chaos scenarios', async () => {
    const res = await fetch(`${baseUrl}/api/scenarios`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.scenarios.length, 5);
  });

  it('22. POST /api/incidents/run executes with injectToolFault=true and verifies chain via HTTP', async () => {
    const runRes = await fetch(`${baseUrl}/api/incidents/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scenarioId: 'runaway-token-loop',
        injectToolFault: true,
        policyStrictMode: true,
        stepDelayMs: 0,
      }),
    });
    assert.equal(runRes.status, 200);
    const { incident } = await runRes.json();
    assert.equal(incident.status, 'RESOLVED');
    assert.ok(incident.summary.totalRetries >= 4);

    const verifyRes = await fetch(`${baseUrl}/api/incidents/${incident.id}/verify-chain`);
    assert.equal(verifyRes.status, 200);
    const verifyBody = await verifyRes.json();
    assert.equal(verifyBody.valid, true);
    assert.equal(verifyBody.verifiedCount, incident.steps.length);
  });

  it('23. GET /api/incidents/:id/stream streams real SSE step and complete events', async () => {
    const runRes = await fetch(`${baseUrl}/api/incidents/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scenarioId: 'eu-west-oom-cascade',
        asyncStream: true,
        stepDelayMs: 5,
      }),
    });
    assert.equal(runRes.status, 202);
    const { incident } = await runRes.json();

    const sseRes = await fetch(`${baseUrl}/api/incidents/${incident.id}/stream`);
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get('content-type') || '', /text\/event-stream/);
    const sseText = await sseRes.text();
    assert.match(sseText, /event: snapshot/);
    assert.match(sseText, /event: complete/);
  });

  it('24. POST /api/custom-incident executes all 4 agents on arbitrary judge telemetry payload', async () => {
    const res = await fetch(`${baseUrl}/api/custom-incident`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Judge Custom Stress Test',
        service: 'inference-gateway-custom',
        region: 'us-central1',
        deploySha: 'sha-judge-01',
        p99LatencyMs: 5400,
        errorRatePct: 19.2,
        hourlyBurnUsd: 3100,
        baselineBurnUsd: 200,
        stepDelayMs: 0,
      }),
    });
    assert.equal(res.status, 200);
    const { incident } = await res.json();
    assert.equal(incident.service, 'inference-gateway-custom');
    assert.equal(incident.severity, 'SEV1');
    assert.equal(incident.status, 'RESOLVED');
    assert.equal(incident.verification.chainVerification.valid, true);
    assert.ok(incident.summary.hourlySavingsUsd > 2000);
  });

  it('25. GET /api/incidents/:id/export serves downloadable OTel JSON and Postmortem Markdown', async () => {
    const listRes = await fetch(`${baseUrl}/api/incidents`);
    const { incidents } = await listRes.json();
    const id = incidents[0].id;

    const otelRes = await fetch(`${baseUrl}/api/incidents/${id}/export?format=otel`);
    assert.equal(otelRes.status, 200);
    const otelJson = await otelRes.json();
    assert.equal(otelJson.schemaVersion, 'otlp-json/v1');

    const mdRes = await fetch(`${baseUrl}/api/incidents/${id}/export?format=markdown`);
    assert.equal(mdRes.status, 200);
    const mdText = await mdRes.text();
    assert.match(mdText, /# TraceGuard SRE Postmortem/);
  });

  it('26. Tampering an in-memory incident step causes /verify-chain API to report invalid=false', async () => {
    const inc = await orchestrator.runScenario('canary-db-pool', { stepDelayMs: 0 });
    inc.steps[2].output.errorSignature = 'TAMPERED_LOG_SIGNATURE';

    const verifyRes = await fetch(`${baseUrl}/api/incidents/${inc.id}/verify-chain`);
    assert.equal(verifyRes.status, 200);
    const verifyBody = await verifyRes.json();
    assert.equal(verifyBody.valid, false);
    assert.equal(verifyBody.brokenAt, 3);
  });

  it('27. Serves the Control Plane HTML at GET / and returns 404 on unknown incident', async () => {
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /TraceGuard SRE/);

    const missingRes = await fetch(`${baseUrl}/api/incidents/nonexistent-id`);
    assert.equal(missingRes.status, 404);
  });
});
