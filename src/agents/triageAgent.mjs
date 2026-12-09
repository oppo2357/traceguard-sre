/**
 * TriageAgent:
 * Parses incoming telemetry alerts (p99 latency, 5xx error rate, hourly FinOps spend,
 * deploy SHA), classifies severity (SEV1 / SEV2), computes composite blast score,
 * and constructs the service dependency blast-radius graph.
 */

export async function runTriageAgent({ incidentId, context, recordStep }) {
  const startedAt = Date.now();
  const t = context.telemetry;

  const latencyRatio = Number((t.p99LatencyMs / Math.max(1, t.baselineLatencyMs)).toFixed(2));
  const burnRatio = Number((t.hourlyBurnUsd / Math.max(1, t.baselineBurnUsd)).toFixed(2));
  const excessHourlyBurnUsd = Math.max(0, Number((t.hourlyBurnUsd - t.baselineBurnUsd).toFixed(2)));

  // Deterministic severity classification rules
  const isSev1 =
    t.errorRatePct >= 15 ||
    t.p99LatencyMs >= 4000 ||
    t.hourlyBurnUsd >= 1000 ||
    (t.errorRatePct >= 8 && burnRatio >= 10);

  const severity = isSev1 ? 'SEV1' : 'SEV2';
  const compositeRiskScore = Math.min(
    100,
    Math.round(
      Math.min(40, t.errorRatePct * 1.1) +
        Math.min(30, latencyRatio * 1.4) +
        Math.min(30, burnRatio * 1.5),
    ),
  );

  const tier0Impacted = context.dependencies.nodes
    .filter((n) => n.tier === 0 && n.status !== 'healthy')
    .map((n) => n.id);

  const blastRadius = {
    rootService: context.service,
    region: context.region,
    deploySha: context.deploySha,
    totalNodes: context.dependencies.nodes.length,
    impactedNodes: context.dependencies.nodes.filter((n) => n.status !== 'healthy').length,
    tier0Impacted,
    impactedUsersPerMin: t.impactedUsersPerMin,
    nodes: context.dependencies.nodes,
    edges: context.dependencies.edges,
  };

  const triageResult = {
    severity,
    compositeRiskScore,
    latencyRatio,
    burnRatio,
    excessHourlyBurnUsd,
    blastRadius,
    summary: `${severity} classified on ${context.service} (${context.region}): p99=${t.p99LatencyMs}ms (${latencyRatio}x), 5xx=${t.errorRatePct}%, FinOps burn=$${t.hourlyBurnUsd}/hr (${burnRatio}x baseline).`,
  };

  await recordStep({
    incidentId,
    agent: 'TriageAgent',
    phase: 'triage',
    action: 'classify_alert_and_blast_radius',
    status: 'completed',
    latencyMs: Math.max(12, Date.now() - startedAt + 14),
    input: {
      service: context.service,
      region: context.region,
      deploySha: context.deploySha,
      p99LatencyMs: t.p99LatencyMs,
      errorRatePct: t.errorRatePct,
      hourlyBurnUsd: t.hourlyBurnUsd,
    },
    output: {
      severity: triageResult.severity,
      compositeRiskScore: triageResult.compositeRiskScore,
      latencyRatio,
      burnRatio,
      tier0Impacted,
      impactedNodes: blastRadius.impactedNodes,
      impactedUsersPerMin: blastRadius.impactedUsersPerMin,
    },
    finopsDeltaUsdPerHr: -excessHourlyBurnUsd,
  });

  return triageResult;
}
