import { SRE_TOOLS } from '../tools.mjs';

/**
 * RootCauseAgent:
 * Executes 4 structured, fault-tolerant diagnostic tools via ToolExecutor
 * (with exponential-backoff retries & circuit-breaker tracking) and synthesizes
 * a deterministic root cause hypothesis + FinOps attribution report.
 */

export async function runRootCauseAgent({ incidentId, context, triage, toolExecutor, recordStep }) {
  const toolOrder = [
    { name: 'query_metrics', faultEligible: true },
    { name: 'correlate_logs', faultEligible: false },
    { name: 'inspect_deploy_diff', faultEligible: true },
    { name: 'attribute_finops_burn', faultEligible: false },
  ];

  const toolResults = {};
  let totalRetries = 0;
  let circuitTransitionsObserved = [];

  for (const spec of toolOrder) {
    const exec = await toolExecutor.execute(
      spec.name,
      context,
      SRE_TOOLS[spec.name],
      { faultEligible: spec.faultEligible },
    );

    totalRetries += exec.retries;
    if (exec.circuitTransitions.length > 1) {
      circuitTransitionsObserved.push({
        tool: spec.name,
        transitions: exec.circuitTransitions,
        retries: exec.retries,
      });
    }

    toolResults[spec.name] = exec;

    await recordStep({
      incidentId,
      agent: 'RootCauseAgent',
      phase: 'root_cause',
      action: `tool:${spec.name}`,
      status: exec.ok ? 'completed' : 'failed',
      latencyMs: Math.max(18, exec.latencyMs + 16),
      retries: exec.retries,
      circuitBreakerState: exec.circuitBreakerState,
      input: {
        tool: spec.name,
        service: context.service,
        deploySha: context.deploySha,
        injectToolFault: toolExecutor.injectToolFault && spec.faultEligible,
      },
      output: exec.ok
        ? {
            ...exec.result,
            retryAttempts: exec.retries,
            attemptHistory: exec.attempts,
            circuitTransitions: exec.circuitTransitions,
          }
        : {
            error: exec.error,
            attemptHistory: exec.attempts,
            circuitTransitions: exec.circuitTransitions,
          },
      finopsDeltaUsdPerHr: 0,
    });
  }

  const metricsOut = toolResults.query_metrics.result || {};
  const logsOut = toolResults.correlate_logs.result || {};
  const diffOut = toolResults.inspect_deploy_diff.result || {};
  const finopsOut = toolResults.attribute_finops_burn.result || {};

  // Deterministic confidence scoring based on how many orthogonal signals correlated
  const correlatedSignals = [
    Boolean(metricsOut.anomalies?.length),
    Boolean(logsOut.errorSignature),
    Boolean(diffOut.suspectChange),
    Boolean(finopsOut.primaryCostDriver),
  ].filter(Boolean).length;

  const confidence = Number((0.72 + correlatedSignals * 0.065).toFixed(2));

  const hypothesis = {
    primaryCause: diffOut.suspectChange || logsOut.errorSignature || 'Unbounded production regression',
    correlatedComponent: logsOut.correlatedComponent || `${context.service}/runtime`,
    deploySha: diffOut.deploySha || context.deploySha,
    errorSignature: logsOut.errorSignature || 'ELEVATED_5XX_ANOMALY',
    primaryCostDriver: finopsOut.primaryCostDriver || 'compute autoscaling amplification',
    excessHourlyUsd: finopsOut.excessHourlyUsd ?? triage.excessHourlyBurnUsd,
    projectedDailyExcessUsd: finopsOut.projectedDailyExcessUsd ?? triage.excessHourlyBurnUsd * 24,
    confidence,
    totalToolRetries: totalRetries,
    circuitTransitionsObserved,
  };

  await recordStep({
    incidentId,
    agent: 'RootCauseAgent',
    phase: 'root_cause',
    action: 'synthesize_root_cause',
    status: 'completed',
    latencyMs: 24,
    retries: totalRetries,
    circuitBreakerState: 'CLOSED',
    input: {
      signalsCorrelated: correlatedSignals,
      severity: triage.severity,
    },
    output: hypothesis,
    finopsDeltaUsdPerHr: 0,
  });

  return {
    hypothesis,
    toolResults,
    totalRetries,
    circuitTransitionsObserved,
  };
}
