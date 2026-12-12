import { createHash } from 'node:crypto';
import { verifyAuditChain } from './audit.mjs';

function toHexId(seed, bytes) {
  return createHash('sha256').update(seed, 'utf8').digest('hex').slice(0, bytes * 2);
}

function isoToNanoString(iso) {
  const ms = Date.parse(iso);
  const safeMs = Number.isFinite(ms) ? ms : Date.now();
  return `${BigInt(safeMs) * 1000000n}`;
}

/**
 * Export an incident run as OpenTelemetry OTLP-compatible JSON trace spans.
 */
export function exportOtelJson(incident) {
  const traceId = toHexId(`trace:${incident.id}`, 16);
  const rootSpanId = toHexId(`root:${incident.id}`, 8);
  const chainCheck = verifyAuditChain(incident.steps || []);

  const rootSpan = {
    traceId,
    spanId: rootSpanId,
    name: `traceguard.incident.${incident.scenarioId}`,
    kind: 1,
    startTimeUnixNano: isoToNanoString(incident.createdAt),
    endTimeUnixNano: isoToNanoString(incident.completedAt || incident.createdAt),
    attributes: [
      { key: 'service.name', value: { stringValue: incident.service } },
      { key: 'traceguard.incident_id', value: { stringValue: incident.id } },
      { key: 'traceguard.severity', value: { stringValue: incident.severity || 'UNKNOWN' } },
      { key: 'traceguard.outcome', value: { stringValue: incident.status } },
      { key: 'traceguard.audit_chain_valid', value: { boolValue: chainCheck.valid } },
      { key: 'traceguard.audit_head_hash', value: { stringValue: chainCheck.headHash || '' } },
      { key: 'traceguard.simulation', value: { boolValue: true } },
      { key: 'finops.hourly_savings_usd', value: { doubleValue: Number(incident.summary?.hourlySavingsUsd || 0) } },
    ],
    status: {
      code: incident.status === 'RESOLVED' ? 1 : 2,
      message: incident.status,
    },
  };

  const stepSpans = (incident.steps || []).map((step) => {
    const startMs = Date.parse(step.timestamp) || Date.now();
    const endMs = startMs + Math.max(1, Number(step.latencyMs || 1));
    return {
      traceId,
      spanId: toHexId(`span:${incident.id}:${step.seq}`, 8),
      parentSpanId: rootSpanId,
      name: `${step.agent}.${step.action}`,
      kind: 3,
      startTimeUnixNano: `${BigInt(startMs) * 1000000n}`,
      endTimeUnixNano: `${BigInt(endMs) * 1000000n}`,
      attributes: [
        { key: 'traceguard.seq', value: { intValue: String(step.seq) } },
        { key: 'traceguard.agent', value: { stringValue: step.agent } },
        { key: 'traceguard.phase', value: { stringValue: step.phase } },
        { key: 'traceguard.action', value: { stringValue: step.action } },
        { key: 'traceguard.status', value: { stringValue: step.status } },
        { key: 'traceguard.retry_attempts', value: { intValue: String(step.retries ?? 0) } },
        { key: 'traceguard.circuit_breaker_state', value: { stringValue: step.circuitBreakerState || 'CLOSED' } },
        { key: 'traceguard.prev_hash', value: { stringValue: step.prevHash } },
        { key: 'traceguard.step_hash', value: { stringValue: step.stepHash } },
        { key: 'finops.delta_usd_per_hr', value: { doubleValue: Number(step.finopsDeltaUsdPerHr || 0) } },
      ],
      status: {
        code: step.status === 'failed' ? 2 : 1,
        message: step.status,
      },
    };
  });

  return {
    schemaVersion: 'otlp-json/v1',
    exportedAt: new Date().toISOString(),
    resourceSpans: [
      {
        resource: {
          attributes: [
            { key: 'service.name', value: { stringValue: 'traceguard-sre' } },
            { key: 'service.version', value: { stringValue: '1.0.0' } },
            { key: 'deployment.environment', value: { stringValue: 'production' } },
          ],
        },
        scopeSpans: [
          {
            scope: {
              name: 'traceguard.multi-agent.orchestrator',
              version: '1.0.0',
            },
            spans: [rootSpan, ...stepSpans],
          },
        ],
      },
    ],
  };
}

/**
 * Export an incident run as a structured SRE Postmortem Markdown document.
 */
export function exportPostmortemMarkdown(incident) {
  const chainCheck = verifyAuditChain(incident.steps || []);
  const t = incident.telemetry || {};
  const finalM = incident.verification?.finalMetrics || {};
  const rc = incident.rootCause?.hypothesis || {};
  const policy = incident.remediation?.policyReport || {};
  const probes = incident.verification?.probes || [];

  const probeRows = probes
    .map(
      (p) =>
        `| \`${p.name}\` | ${p.before} | ${p.observed} | ${p.target} | ${p.passed ? 'PASS' : 'FAIL'} |`,
    )
    .join('\n');

  const actionRows = (incident.remediation?.executedActions || [])
    .map(
      (a) =>
        `- **\`${a.action}\`** on \`${a.target}\` (${a.executionStatus}, fleet impact ${a.fleetImpactPct}%, est. savings $${a.expectedHourlySavingsUsd}/hr): ${a.rationale}`,
    )
    .join('\n');

  const blockedRows = (policy.blockedActions || []).length
    ? policy.blockedActions
        .map(
          (b) =>
            `- **BLOCKED \`${b.action}\`** on \`${b.target}\` — ${b.violations
              .map((v) => `\`${v.rule}\`: ${v.message}`)
              .join('; ')}`,
        )
        .join('\n')
    : '- None (all proposed actions complied with fail-closed policy invariants).';

  const stepRows = (incident.steps || [])
    .map(
      (s) =>
        `| #${s.seq} | ${s.agent} | \`${s.action}\` | ${s.status} | ${s.retries ?? 0} | ${s.latencyMs}ms | \`${s.stepHash.slice(0, 14)}...\` |`,
    )
    .join('\n');

  return `# TraceGuard SRE Postmortem — ${incident.title}

- **Incident ID:** \`${incident.id}\`
- **Service / Region:** \`${incident.service}\` (\`${incident.region}\`)
- **Severity:** **${incident.severity}**
- **Outcome:** **${incident.status}**
- **Deploy SHA:** \`${incident.deploySha}\`
- **Created / Completed:** ${incident.createdAt} → ${incident.completedAt || 'in-progress'}
- **Simulated rate reduction:** **$${incident.summary?.hourlySavingsUsd ?? 0}/hr** (synthetic inputs, no realized savings)
- **Audit Chain Status:** **${chainCheck.valid ? 'VERIFIED INTACT' : 'TAMPER DETECTED'}** (${chainCheck.verifiedCount}/${chainCheck.totalCount} steps)

## 1. Executive Summary

${incident.description}

## 2. Root Cause Analysis (\`RootCauseAgent\`)

- **Primary Cause:** ${rc.primaryCause || 'N/A'}
- **Correlated Component:** \`${rc.correlatedComponent || 'N/A'}\`
- **Error Signature:** \`${rc.errorSignature || 'N/A'}\`
- **FinOps Cost Driver:** ${rc.primaryCostDriver || 'N/A'}
- **Confidence Score:** ${Math.round((rc.confidence || 0) * 100)}%
- **Tool Retries Observed:** ${rc.totalToolRetries ?? 0}

## 3. Fail-Closed Policy Gate & Remediation Actions

- **Policy Verdict:** \`${policy.decision || 'N/A'}\` (Strict Mode: \`${Boolean(policy.strictMode)}\`)

### Approved & Executed Actions
${actionRows || '- None'}

### Policy-Blocked Unsafe Actions
${blockedRows}

## 4. Synthetic SLO & FinOps Verification (\`VerifierAgent\`)

| Probe | Pre-Incident | Post-Remediation | SLO Target | Result |
| --- | --- | --- | --- | --- |
${probeRows}

- **p99 Latency:** ${t.p99LatencyMs ?? 'N/A'}ms → ${finalM.p99LatencyMs ?? 'N/A'}ms
- **5xx Error Rate:** ${t.errorRatePct ?? 'N/A'}% → ${finalM.errorRatePct ?? 'N/A'}%
- **Hourly FinOps Burn:** $${t.hourlyBurnUsd ?? 'N/A'}/hr → $${finalM.hourlyBurnUsd ?? 'N/A'}/hr

## 5. Cryptographic SHA-256 Audit Trail

- **Genesis Hash:** \`${chainCheck.genesisHash || '0'.repeat(64)}\`
- **Head Hash:** \`${chainCheck.headHash || 'N/A'}\`

| Seq | Agent | Action | Status | Retries | Latency | Step Hash (SHA-256) |
| --- | --- | --- | --- | --- | --- | --- |
${stepRows}
`;
}
