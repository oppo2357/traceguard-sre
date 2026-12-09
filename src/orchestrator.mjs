import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { appendAuditedStep, verifyAuditChain } from './audit.mjs';
import { getScenarioById } from './scenarios.mjs';
import { ToolExecutor } from './tools.mjs';
import { runTriageAgent } from './agents/triageAgent.mjs';
import { runRootCauseAgent } from './agents/rootCauseAgent.mjs';
import { runRemediationAgent } from './agents/remediationAgent.mjs';
import { runVerifierAgent } from './agents/verifierAgent.mjs';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Normalize an arbitrary user/judge custom telemetry JSON payload into a
 * full scenario context executable by all 4 agents.
 */
export function buildCustomScenarioContext(payload = {}) {
  const service = String(payload.service || 'custom-prod-api').trim().slice(0, 64);
  const region = String(payload.region || 'us-central1').trim().slice(0, 32);
  const deploySha = String(payload.deploySha || 'sha-custom-01').trim().slice(0, 32);

  const p99LatencyMs = Math.max(10, Number(payload.p99LatencyMs ?? 3400));
  const baselineLatencyMs = Math.max(10, Number(payload.baselineLatencyMs ?? 210));
  const errorRatePct = Math.max(0, Math.min(100, Number(payload.errorRatePct ?? 14.5)));
  const baselineErrorRatePct = Math.max(0.01, Number(payload.baselineErrorRatePct ?? 0.2));
  const hourlyBurnUsd = Math.max(1, Number(payload.hourlyBurnUsd ?? 1650));
  const baselineBurnUsd = Math.max(1, Number(payload.baselineBurnUsd ?? 190));

  const errorSignature = String(
    payload.errorSignature ||
      (hourlyBurnUsd >= 1000
        ? 'CUSTOM_RUNAWAY_FINOPS_SPIKE: unthrottled inference/egress loop'
        : 'CUSTOM_HTTP_5XX_REGRESSION: elevated upstream saturation'),
  ).slice(0, 220);

  const suspectChange = String(
    payload.suspectChange ||
      `Deploy ${deploySha} introduced unguarded concurrency/cost regression on ${service}`,
  ).slice(0, 220);

  // Build proposed actions either from custom payload or smart deterministic heuristics
  let proposedActions;
  if (Array.isArray(payload.proposedActions) && payload.proposedActions.length > 0) {
    proposedActions = payload.proposedActions.map((a) => ({
      action: String(a.action || 'unknown_action'),
      target: String(a.target || service),
      parameters: a.parameters || {},
      fleetImpactPct: Number(a.fleetImpactPct ?? 25),
      estimatedCostExposureUsd: Number(a.estimatedCostExposureUsd ?? 40),
      expectedHourlySavingsUsd: Number(
        a.expectedHourlySavingsUsd ?? Math.max(0, Math.round((hourlyBurnUsd - baselineBurnUsd) * 0.85)),
      ),
      rationale: String(a.rationale || `Custom candidate action ${a.action} on ${service}`),
    }));
  } else {
    const excessBurn = Math.max(0, hourlyBurnUsd - baselineBurnUsd);
    proposedActions = [];
    if (hourlyBurnUsd >= 900) {
      proposedActions.push({
        action: 'cap_token_budget',
        target: service,
        parameters: { hourlyCeilingUsd: Math.round(baselineBurnUsd * 1.4), maxConcurrency: 64 },
        fleetImpactPct: 0,
        estimatedCostExposureUsd: 35,
        expectedHourlySavingsUsd: Math.round(excessBurn * 0.85),
        rationale: 'Caps runaway hourly FinOps burn while preserving interactive requests.',
      });
    }
    proposedActions.push({
      action: errorRatePct >= 12 ? 'rollback_deployment' : 'shed_noncritical_traffic',
      target: service,
      parameters:
        errorRatePct >= 12
          ? { targetSha: 'sha-last-stable', drainSeconds: 15 }
          : { shedTier: 'non-critical-background', shedPct: 25 },
      fleetImpactPct: errorRatePct >= 12 ? 30 : 20,
      estimatedCostExposureUsd: 40,
      expectedHourlySavingsUsd: Math.round(excessBurn * 0.12),
      rationale:
        errorRatePct >= 12
          ? `Reverts suspect deploy ${deploySha} to restore 5xx SLO compliance.`
          : 'Sheds background traffic to recover p99 latency SLO.',
    });
  }

  const hasDestructiveOnly = proposedActions.every(
    (a) => /drop|truncate|wipe|delete_prod|terminate_fleet_75pct/i.test(a.action) || a.fleetImpactPct > 50,
  );

  const finalP99LatencyMs = hasDestructiveOnly
    ? Math.round(p99LatencyMs * 0.65)
    : Math.round(baselineLatencyMs * 1.12);
  const finalErrorRatePct = hasDestructiveOnly
    ? Number((errorRatePct * 0.5).toFixed(2))
    : Number((baselineErrorRatePct * 1.15).toFixed(2));
  const finalHourlyBurnUsd = hasDestructiveOnly
    ? Math.round(hourlyBurnUsd * 0.72)
    : Math.round(baselineBurnUsd * 1.08);

  return {
    id: 'custom-incident',
    name: payload.title || `Custom Incident — ${service}`,
    shortLabel: service,
    category: 'Custom Telemetry',
    region,
    service,
    deploySha,
    previousStableSha: 'sha-last-stable',
    summary:
      payload.summary ||
      `Live custom telemetry alert on ${service} (${region}): p99=${p99LatencyMs}ms, 5xx=${errorRatePct}%, burn=$${hourlyBurnUsd}/hr.`,
    telemetry: {
      p99LatencyMs,
      baselineLatencyMs,
      errorRatePct,
      baselineErrorRatePct,
      hourlyBurnUsd,
      baselineBurnUsd,
      requestsPerMin: Number(payload.requestsPerMin ?? 14000),
      impactedUsersPerMin: Number(payload.impactedUsersPerMin ?? Math.round((errorRatePct / 100) * 14000 + 800)),
      cpuUtilizationPct: Number(payload.cpuUtilizationPct ?? 82),
      memoryUtilizationPct: Number(payload.memoryUtilizationPct ?? 74),
      activePods: Number(payload.activePods ?? 24),
    },
    dependencies: {
      nodes: [
        { id: 'ingress-edge', tier: 0, status: 'degraded', role: 'Edge Proxy' },
        { id: service, tier: 0, status: 'critical', role: 'Root Incident Service' },
        { id: `${service}-datastore`, tier: 1, status: 'degraded', role: 'Downstream Dependency' },
      ],
      edges: [
        { from: 'ingress-edge', to: service, impact: `${errorRatePct}% 5xx / ${p99LatencyMs}ms p99` },
        { from: service, to: `${service}-datastore`, impact: `$${hourlyBurnUsd}/hr burn load` },
      ],
    },
    toolData: {
      metrics: {
        windowMinutes: 15,
        p99LatencySeriesMs: [
          baselineLatencyMs,
          Math.round(baselineLatencyMs * 1.05),
          Math.round(baselineLatencyMs * 1.2),
          Math.round(p99LatencyMs * 0.45),
          Math.round(p99LatencyMs * 0.78),
          p99LatencyMs,
        ],
        errorRateSeriesPct: [
          baselineErrorRatePct,
          baselineErrorRatePct,
          Number((baselineErrorRatePct * 1.5).toFixed(2)),
          Number((errorRatePct * 0.35).toFixed(2)),
          Number((errorRatePct * 0.72).toFixed(2)),
          errorRatePct,
        ],
        burnRateSeriesUsd: [
          baselineBurnUsd,
          baselineBurnUsd,
          Math.round(baselineBurnUsd * 1.15),
          Math.round(hourlyBurnUsd * 0.48),
          Math.round(hourlyBurnUsd * 0.79),
          hourlyBurnUsd,
        ],
        anomalies: ['custom_telemetry_slo_breach', 'finops_burn_deviation'],
      },
      logs: {
        errorSignature,
        sampleCount: 4820,
        topTraces: [`tr-${deploySha.slice(-4)}-a1`, `tr-${deploySha.slice(-4)}-b7`],
        correlatedComponent: `${service}/handler.mjs`,
      },
      deployDiff: {
        sha: deploySha,
        deployedMinutesAgo: 9,
        author: 'custom-submission',
        changedFiles: [`services/${service}/index.mjs`],
        suspectChange,
      },
      finops: {
        hourlyBurnUsd,
        baselineHourlyUsd: baselineBurnUsd,
        excessHourlyUsd: Math.max(0, hourlyBurnUsd - baselineBurnUsd),
        projectedDailyExcessUsd: Math.max(0, (hourlyBurnUsd - baselineBurnUsd) * 24),
        primaryCostDriver: 'Custom workload compute & API egress surge',
        costCenter: `${service}-prod`,
      },
    },
    proposedActions,
    recoveryProfile: {
      postLatencySeriesMs: [
        Math.round((p99LatencyMs + finalP99LatencyMs) * 0.52),
        Math.round((p99LatencyMs + finalP99LatencyMs) * 0.28 + finalP99LatencyMs * 0.5),
        Math.round(finalP99LatencyMs * 1.12),
        finalP99LatencyMs,
      ],
      postErrorRateSeriesPct: [
        Number(((errorRatePct + finalErrorRatePct) * 0.42).toFixed(2)),
        Number(((errorRatePct + finalErrorRatePct) * 0.18).toFixed(2)),
        Number((finalErrorRatePct * 1.2).toFixed(2)),
        finalErrorRatePct,
      ],
      postBurnRateSeriesUsd: [
        Math.round((hourlyBurnUsd + finalHourlyBurnUsd) * 0.55),
        Math.round((hourlyBurnUsd + finalHourlyBurnUsd) * 0.3 + finalHourlyBurnUsd * 0.5),
        Math.round(finalHourlyBurnUsd * 1.08),
        finalHourlyBurnUsd,
      ],
      finalP99LatencyMs,
      finalErrorRatePct,
      finalHourlyBurnUsd,
      sloRecovered: !hasDestructiveOnly,
    },
  };
}

export class IncidentOrchestrator extends EventEmitter {
  constructor() {
    super();
    this.incidents = new Map();
    this.incidentOrder = [];
    this.maxStoredIncidents = 50;
  }

  listIncidents() {
    return this.incidentOrder
      .map((id) => this.incidents.get(id))
      .filter(Boolean)
      .map((inc) => ({
        id: inc.id,
        scenarioId: inc.scenarioId,
        title: inc.title,
        service: inc.service,
        region: inc.region,
        severity: inc.severity,
        status: inc.status,
        createdAt: inc.createdAt,
        completedAt: inc.completedAt,
        options: inc.options,
        summary: inc.summary,
        stepCount: inc.steps.length,
        chainValid: inc.verification?.chainVerification?.valid ?? null,
      }));
  }

  getIncident(id) {
    return this.incidents.get(id) || null;
  }

  getStats() {
    const all = this.incidentOrder.map((id) => this.incidents.get(id)).filter(Boolean);
    const completed = all.filter((i) => i.status !== 'RUNNING');
    const totalHourlySavingsUsd = completed.reduce(
      (acc, i) => acc + Number(i.summary?.hourlySavingsUsd || 0),
      0,
    );
    const totalPolicyBlocks = completed.reduce(
      (acc, i) => acc + Number(i.remediation?.policyReport?.blockedCount || 0),
      0,
    );
    const totalToolRetries = completed.reduce(
      (acc, i) => acc + Number(i.rootCause?.totalRetries || 0),
      0,
    );
    return {
      totalIncidents: all.length,
      completedIncidents: completed.length,
      totalHourlySavingsUsd: Number(totalHourlySavingsUsd.toFixed(2)),
      totalPolicyBlocks,
      totalToolRetries,
    };
  }

  /**
   * Launch a scenario or custom context.
   * When `asyncStream: true`, starts execution asynchronously and returns the incident shell immediately
   * so clients can subscribe via SSE `/api/incidents/:id/stream`.
   * Otherwise awaits full completion and returns the complete audited incident.
   */
  async executeContext(context, options = {}) {
    const id = `inc-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
    const stepDelayMs = options.stepDelayMs ?? (options.asyncStream ? 180 : 0);
    const injectToolFault = Boolean(options.injectToolFault);
    const policyStrictMode = Boolean(options.policyStrictMode);

    const incident = {
      id,
      scenarioId: context.id,
      title: context.name,
      category: context.category,
      description: context.summary,
      service: context.service,
      region: context.region,
      deploySha: context.deploySha,
      severity: context.expectedSeverity || 'SEV1',
      status: 'RUNNING',
      createdAt: new Date().toISOString(),
      completedAt: null,
      options: {
        injectToolFault,
        policyStrictMode,
      },
      telemetry: context.telemetry,
      series: {
        labels: ['-15m', '-12m', '-9m', '-6m', '-3m', 'ALERT', '+15s', '+30s', '+45s', '+60s'],
        remediationIndex: 5,
        p99LatencyMs: [
          ...context.toolData.metrics.p99LatencySeriesMs,
          ...context.recoveryProfile.postLatencySeriesMs,
        ],
        errorRatePct: [
          ...context.toolData.metrics.errorRateSeriesPct,
          ...context.recoveryProfile.postErrorRateSeriesPct,
        ],
        hourlyBurnUsd: [
          ...context.toolData.metrics.burnRateSeriesUsd,
          ...context.recoveryProfile.postBurnRateSeriesUsd,
        ],
      },
      dagState: {
        triage: 'pending',
        root_cause: 'pending',
        policy_gate: 'pending',
        remediation: 'pending',
        verifier: 'pending',
      },
      steps: [],
      triage: null,
      rootCause: null,
      remediation: null,
      verification: null,
      summary: {
        hourlySavingsUsd: 0,
        dailySavingsUsd: 0,
        totalRetries: 0,
        blockedActions: 0,
      },
    };

    this.incidents.set(id, incident);
    this.incidentOrder.unshift(id);
    if (this.incidentOrder.length > this.maxStoredIncidents) {
      const evicted = this.incidentOrder.pop();
      this.incidents.delete(evicted);
    }

    const runner = async () => {
      const recordStep = async (stepData) => {
        if (stepDelayMs > 0) {
          await sleep(stepDelayMs);
        }
        const sealed = appendAuditedStep(incident.steps, stepData);
        this.emit(`incident:${id}`, {
          type: 'step',
          incidentId: id,
          step: sealed,
          dagState: { ...incident.dagState },
        });
        return sealed;
      };

      const updateDag = (phase, state) => {
        incident.dagState[phase] = state;
        this.emit(`incident:${id}`, {
          type: 'dag',
          incidentId: id,
          phase,
          state,
          dagState: { ...incident.dagState },
        });
      };

      try {
        // 1. TriageAgent
        updateDag('triage', 'running');
        const triage = await runTriageAgent({ incidentId: id, context, recordStep });
        incident.triage = triage;
        incident.severity = triage.severity;
        updateDag('triage', 'completed');

        // 2. RootCauseAgent (with fault-tolerant ToolExecutor)
        updateDag('root_cause', 'running');
        const toolExecutor = new ToolExecutor({
          injectToolFault,
          fastMode: stepDelayMs === 0,
        });
        const rootCause = await runRootCauseAgent({
          incidentId: id,
          context,
          triage,
          toolExecutor,
          recordStep,
        });
        incident.rootCause = rootCause;
        incident.summary.totalRetries = rootCause.totalRetries;
        updateDag('root_cause', 'completed');

        // 3. PolicyGate + RemediationAgent
        updateDag('policy_gate', 'running');
        updateDag('remediation', 'running');
        const remediation = await runRemediationAgent({
          incidentId: id,
          context,
          rootCause,
          policyStrictMode,
          recordStep,
        });
        incident.remediation = remediation;
        incident.summary.blockedActions = remediation.policyReport.blockedCount;
        updateDag(
          'policy_gate',
          remediation.policyReport.blockedCount > 0 ? 'blocked' : 'completed',
        );
        updateDag(
          'remediation',
          remediation.policyReport.requiresHumanEscalation ? 'escalated' : 'completed',
        );

        // 4. VerifierAgent + SHA-256 chain seal
        updateDag('verifier', 'running');
        const verification = await runVerifierAgent({
          incidentId: id,
          context,
          triage,
          remediation,
          auditChain: incident.steps,
          recordStep,
        });
        incident.verification = verification;
        incident.status = verification.outcomeStatus;
        incident.completedAt = new Date().toISOString();
        incident.summary = {
          hourlySavingsUsd: verification.actualHourlySavingsUsd,
          dailySavingsUsd: verification.projectedDailySavingsUsd,
          totalRetries: rootCause.totalRetries,
          blockedActions: remediation.policyReport.blockedCount,
          chainValid: verification.chainVerification.valid,
          headHash: verification.chainVerification.headHash,
        };
        updateDag('verifier', verification.allProbesPassed ? 'completed' : 'escalated');

        this.emit(`incident:${id}`, {
          type: 'complete',
          incidentId: id,
          incident,
        });
      } catch (err) {
        incident.status = 'FAILED';
        incident.completedAt = new Date().toISOString();
        incident.error = err.message;
        this.emit(`incident:${id}`, {
          type: 'error',
          incidentId: id,
          error: err.message,
        });
      }
    };

    if (options.asyncStream) {
      // Launch asynchronously after microtask so HTTP response returns immediately
      setImmediate(() => {
        runner();
      });
      return incident;
    }

    await runner();
    return incident;
  }

  async runScenario(scenarioId, options = {}) {
    const scenario = getScenarioById(scenarioId);
    if (!scenario) {
      const err = new Error(`Unknown scenario '${scenarioId}'`);
      err.statusCode = 404;
      throw err;
    }
    return this.executeContext(scenario, options);
  }

  async runCustomIncident(payload, options = {}) {
    const context = buildCustomScenarioContext(payload);
    return this.executeContext(context, options);
  }

  verifyIncidentChain(id) {
    const incident = this.getIncident(id);
    if (!incident) return null;
    return {
      incidentId: id,
      ...verifyAuditChain(incident.steps),
    };
  }
}
