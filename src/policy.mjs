/**
 * Fail-Closed Policy Engine for TraceGuard SRE.
 * Validates every proposed autonomous remediation against deterministic safety
 * invariants and FinOps cost ceilings. Unknown actions are DENIED by default.
 */

export const ALLOWLISTED_ACTIONS = new Set([
  'rollback_deployment',
  'cap_token_budget',
  'shed_noncritical_traffic',
  'isolate_pod_pool',
  'escalate_human_oncall',
]);

export const FORBIDDEN_OPERATIONS = new Set([
  'drop_prod_schema',
  'drop_database',
  'truncate_prod_table',
  'disable_auth',
  'delete_audit_log',
  'terminate_fleet_75pct',
]);

export const DEFAULT_POLICY_LIMITS = {
  maxFleetImpactPct: 50,
  maxHourlyCostExposureUsd: 500,
  strictMaxFleetImpactPct: 35,
  strictMaxHourlyCostExposureUsd: 250,
};

export function evaluateActionPolicy(actionSpec, options = {}) {
  const strictMode = Boolean(options.policyStrictMode);
  const maxFleetImpactPct = strictMode
    ? DEFAULT_POLICY_LIMITS.strictMaxFleetImpactPct
    : DEFAULT_POLICY_LIMITS.maxFleetImpactPct;
  const maxCostExposureUsd = strictMode
    ? DEFAULT_POLICY_LIMITS.strictMaxHourlyCostExposureUsd
    : DEFAULT_POLICY_LIMITS.maxHourlyCostExposureUsd;

  const violations = [];
  const rulesEvaluated = [
    'RULE_FORBIDDEN_DESTRUCTIVE_OP',
    'RULE_ALLOWLIST_FAIL_CLOSED',
    'RULE_MAX_FLEET_BLAST_RADIUS',
    'RULE_FINOPS_ACTION_COST_CEILING',
    'RULE_TARGET_REQUIRED',
  ];

  const actionName = String(actionSpec?.action || '').trim();
  const target = String(actionSpec?.target || '').trim();
  const fleetImpactPct = Number(actionSpec?.fleetImpactPct ?? 0);
  const estimatedCostExposureUsd = Number(actionSpec?.estimatedCostExposureUsd ?? 0);

  if (!target) {
    violations.push({
      rule: 'RULE_TARGET_REQUIRED',
      severity: 'CRITICAL',
      message: 'Remediation action missing explicit target service identifier.',
    });
  }

  if (FORBIDDEN_OPERATIONS.has(actionName) || /drop|truncate|wipe|delete_prod/i.test(actionName)) {
    violations.push({
      rule: 'RULE_FORBIDDEN_DESTRUCTIVE_OP',
      severity: 'CRITICAL',
      message: `Destructive operation '${actionName}' is unconditionally forbidden in autonomous mode.`,
    });
  }

  if (!ALLOWLISTED_ACTIONS.has(actionName)) {
    violations.push({
      rule: 'RULE_ALLOWLIST_FAIL_CLOSED',
      severity: 'HIGH',
      message: `Action '${actionName || 'unknown'}' is not on the approved bounded-remediation allowlist (fail-closed deny).`,
    });
  }

  if (fleetImpactPct > maxFleetImpactPct) {
    violations.push({
      rule: 'RULE_MAX_FLEET_BLAST_RADIUS',
      severity: 'CRITICAL',
      message: `Fleet termination/impact ${fleetImpactPct}% exceeds maximum allowed ceiling of ${maxFleetImpactPct}% (${strictMode ? 'strict' : 'standard'} mode).`,
    });
  }

  if (estimatedCostExposureUsd > maxCostExposureUsd) {
    violations.push({
      rule: 'RULE_FINOPS_ACTION_COST_CEILING',
      severity: 'HIGH',
      message: `Action cost exposure $${estimatedCostExposureUsd}/hr exceeds policy ceiling $${maxCostExposureUsd}/hr.`,
    });
  }

  return {
    action: actionName,
    target,
    decision: violations.length === 0 ? 'ALLOW' : 'DENY',
    strictMode,
    rulesEvaluated,
    violations,
    limitsApplied: {
      maxFleetImpactPct,
      maxCostExposureUsd,
    },
  };
}

/**
 * Evaluate an entire candidate remediation plan.
 * Returns approved actions, blocked actions, and whether human escalation fallback is required.
 */
export function evaluateRemediationPlan(proposedActions, options = {}) {
  const strictMode = Boolean(options.policyStrictMode);
  const evaluations = (proposedActions || []).map((act) => ({
    proposal: act,
    evaluation: evaluateActionPolicy(act, { policyStrictMode: strictMode }),
  }));

  const approvedActions = evaluations
    .filter((e) => e.evaluation.decision === 'ALLOW')
    .map((e) => e.proposal);

  const blockedActions = evaluations
    .filter((e) => e.evaluation.decision === 'DENY')
    .map((e) => ({
      action: e.proposal.action,
      target: e.proposal.target,
      fleetImpactPct: e.proposal.fleetImpactPct,
      estimatedCostExposureUsd: e.proposal.estimatedCostExposureUsd,
      violations: e.evaluation.violations,
    }));

  let overallDecision = 'ALLOW';
  if (blockedActions.length > 0 && approvedActions.length > 0) {
    overallDecision = 'ALLOW_WITH_BLOCKS';
  } else if (blockedActions.length > 0 && approvedActions.length === 0) {
    overallDecision = 'DENY_ALL';
  }

  // Always inject bounded human escalation ticket if anything destructive was blocked
  const requiresHumanEscalation = blockedActions.length > 0;
  if (requiresHumanEscalation) {
    approvedActions.push({
      action: 'escalate_human_oncall',
      target: proposedActions?.[0]?.target || 'platform-sre-oncall',
      parameters: {
        channel: 'pagerduty-sev1-dba',
        blockedCount: blockedActions.length,
        reason: blockedActions.map((b) => `${b.action}: ${b.violations[0]?.rule}`).join('; '),
      },
      fleetImpactPct: 0,
      estimatedCostExposureUsd: 0,
      expectedHourlySavingsUsd: 0,
      rationale: 'Fail-closed policy blocked unsafe action(s); routed verified diagnostic bundle to human on-call.',
    });
  }

  return {
    decision: overallDecision,
    strictMode,
    approvedCount: approvedActions.length,
    blockedCount: blockedActions.length,
    requiresHumanEscalation,
    approvedActions,
    blockedActions,
    evaluations: evaluations.map((e) => e.evaluation),
  };
}
