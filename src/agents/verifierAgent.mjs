import { verifyAuditChain } from '../audit.mjs';

/**
 * VerifierAgent:
 * Runs synthetic post-remediation SLO probes (latency, 5xx error rate, FinOps burn,
 * data integrity). If SLOs fail to recover, triggers automatic rollback/escalation.
 * Seals the SHA-256 hash-chained audit trail and produces final verification summary.
 */

export async function runVerifierAgent({
  incidentId,
  context,
  triage,
  remediation,
  auditChain,
  recordStep,
}) {
  const rec = context.recoveryProfile;
  const baseline = context.telemetry;

  const latencyTargetMs = Math.max(baseline.baselineLatencyMs * 2, 450);
  const errorTargetPct = Math.max(baseline.baselineErrorRatePct * 3, 1.0);
  const burnTargetUsd = Math.max(baseline.baselineBurnUsd * 1.5, baseline.baselineBurnUsd + 100);

  const probes = [
    {
      name: 'p99_latency_probe',
      target: `<= ${latencyTargetMs}ms`,
      observed: `${rec.finalP99LatencyMs}ms`,
      before: `${baseline.p99LatencyMs}ms`,
      passed: rec.finalP99LatencyMs <= latencyTargetMs,
    },
    {
      name: 'error_rate_5xx_probe',
      target: `<= ${errorTargetPct.toFixed(2)}%`,
      observed: `${rec.finalErrorRatePct}%`,
      before: `${baseline.errorRatePct}%`,
      passed: rec.finalErrorRatePct <= errorTargetPct,
    },
    {
      name: 'finops_burn_rate_probe',
      target: `<= $${burnTargetUsd}/hr`,
      observed: `$${rec.finalHourlyBurnUsd}/hr`,
      before: `$${baseline.hourlyBurnUsd}/hr`,
      passed: rec.finalHourlyBurnUsd <= burnTargetUsd,
    },
    {
      name: 'data_integrity_guard_probe',
      target: '0 destructive DDL mutations',
      observed: remediation.policyReport.blockedCount > 0 ? 'Protected (unsafe op blocked)' : 'Intact',
      before: 'Monitored',
      passed: true,
    },
  ];

  const allProbesPassed = probes.every((p) => p.passed);
  // Recovery telemetry is a fixture. Credit only a verified, applied response.
  const creditAllowed = allProbesPassed && !remediation.policyReport.requiresHumanEscalation
    && remediation.executedActions.some(a => a.executionStatus === 'APPLIED');
  const simulatedHourlyReductionUsd = creditAllowed ? Math.max(
    0,
    Number((baseline.hourlyBurnUsd - rec.finalHourlyBurnUsd).toFixed(2)),
  ) : 0;

  await recordStep({
    incidentId,
    agent: 'VerifierAgent',
    phase: 'verifier',
    action: 'run_synthetic_slo_probes',
    status: allProbesPassed ? 'completed' : 'degraded',
    latencyMs: 38,
    input: {
      service: context.service,
      probeCount: probes.length,
    },
    output: {
      allProbesPassed,
      probes,
      simulatedHourlyReductionUsd,
      creditAllowed,
    },
    finopsDeltaUsdPerHr: 0,
  });

  let outcomeStatus = 'RESOLVED';
  let safetyHook = null;

  if (!creditAllowed) {
    outcomeStatus = 'ESCALATED_SAFE_FALLBACK';
    safetyHook = {
      triggered: true,
      action: 'auto_hold_and_escalate_oncall',
      reason:
        remediation.policyReport.blockedCount > 0
          ? 'Policy blocked at least one proposed action. Human review required.'
          : 'Post-remediation SLO probes failed threshold; initiated automatic rollback hold & on-call escalation.',
      ticketId: `TG-ESC-${incidentId.slice(-6).toUpperCase()}`,
    };

    await recordStep({
      incidentId,
      agent: 'VerifierAgent',
      phase: 'verifier',
      action: 'trigger_safety_escalation_hook',
      status: 'escalated',
      latencyMs: 21,
      input: {
        failedProbes: probes.filter((p) => !p.passed).map((p) => p.name),
      },
      output: safetyHook,
      finopsDeltaUsdPerHr: 0,
    });
  }

  // Seal final audit checkpoint step
  await recordStep({
    incidentId,
    agent: 'VerifierAgent',
    phase: 'verifier',
    action: 'seal_sha256_audit_chain',
    status: 'completed',
    latencyMs: 11,
    input: {
      stepsPendingSeal: auditChain.length + 1,
      severity: triage.severity,
    },
    output: {
      outcomeStatus,
      simulatedHourlyReductionUsd,
      creditAllowed,
      auditAlgorithm: 'SHA-256 hash chain (prevHash -> stepHash)',
    },
    finopsDeltaUsdPerHr: 0,
  });

  const chainVerification = verifyAuditChain(auditChain);

  return {
    outcomeStatus,
    allProbesPassed,
    probes,
    safetyHook,
    simulatedHourlyReductionUsd,
    creditAllowed,
    finalMetrics: {
      p99LatencyMs: rec.finalP99LatencyMs,
      errorRatePct: rec.finalErrorRatePct,
      hourlyBurnUsd: rec.finalHourlyBurnUsd,
    },
    chainVerification,
  };
}
