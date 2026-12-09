import { evaluateRemediationPlan } from '../policy.mjs';

/**
 * RemediationAgent:
 * Proposes bounded remediation actions, validates every action through the
 * Fail-Closed Policy Engine (blocking >50% fleet termination, prod DB drops,
 * unlisted actions, or FinOps cost ceiling breaches), and executes only approved actions.
 */

export async function runRemediationAgent({
  incidentId,
  context,
  rootCause,
  policyStrictMode,
  recordStep,
}) {
  const proposedActions = context.proposedActions;
  const policyReport = evaluateRemediationPlan(proposedActions, { policyStrictMode });

  // Audit the PolicyGate evaluation step explicitly so the DAG & replay scrubber show it clearly
  await recordStep({
    incidentId,
    agent: 'PolicyGate',
    phase: 'policy_gate',
    action: 'evaluate_fail_closed_policy',
    status: policyReport.blockedCount > 0 ? 'blocked_partial' : 'completed',
    latencyMs: 16,
    input: {
      strictMode: policyReport.strictMode,
      proposedCount: proposedActions.length,
      proposedActions: proposedActions.map((a) => ({
        action: a.action,
        target: a.target,
        fleetImpactPct: a.fleetImpactPct,
        estimatedCostExposureUsd: a.estimatedCostExposureUsd,
      })),
    },
    output: {
      decision: policyReport.decision,
      approvedCount: policyReport.approvedCount,
      blockedCount: policyReport.blockedCount,
      requiresHumanEscalation: policyReport.requiresHumanEscalation,
      blockedActions: policyReport.blockedActions,
      approvedActions: policyReport.approvedActions.map((a) => a.action),
    },
    finopsDeltaUsdPerHr: 0,
  });

  const executedActions = [];
  let totalExpectedHourlySavingsUsd = 0;

  for (const act of policyReport.approvedActions) {
    const savings = Number(act.expectedHourlySavingsUsd || 0);
    totalExpectedHourlySavingsUsd += savings;

    const executionRecord = {
      action: act.action,
      target: act.target,
      parameters: act.parameters || {},
      rationale: act.rationale,
      fleetImpactPct: act.fleetImpactPct ?? 0,
      expectedHourlySavingsUsd: savings,
      executionStatus: act.action === 'escalate_human_oncall' ? 'ESCALATED' : 'APPLIED',
      appliedAt: new Date().toISOString(),
    };

    executedActions.push(executionRecord);

    await recordStep({
      incidentId,
      agent: 'RemediationAgent',
      phase: 'remediation',
      action: `execute:${act.action}`,
      status: executionRecord.executionStatus === 'ESCALATED' ? 'escalated' : 'completed',
      latencyMs: act.action === 'escalate_human_oncall' ? 19 : 42,
      input: {
        action: act.action,
        target: act.target,
        parameters: act.parameters || {},
        rootCauseSha: rootCause.hypothesis.deploySha,
      },
      output: executionRecord,
      finopsDeltaUsdPerHr: savings,
    });
  }

  return {
    policyReport,
    executedActions,
    totalExpectedHourlySavingsUsd,
  };
}
