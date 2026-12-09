import { createHash } from 'node:crypto';

export const GENESIS_HASH = '0'.repeat(64);

/**
 * Deterministic canonical JSON serialization so SHA-256 hashes are stable
 * regardless of object key insertion order.
 */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  const entries = keys
    .filter((k) => value[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`);
  return `{${entries.join(',')}}`;
}

/**
 * Extract the tamper-sensitive payload fields of an audit step.
 */
export function extractAuditedPayload(step) {
  return {
    seq: step.seq,
    incidentId: step.incidentId,
    agent: step.agent,
    phase: step.phase,
    action: step.action,
    status: step.status,
    timestamp: step.timestamp,
    latencyMs: step.latencyMs,
    input: step.input,
    output: step.output,
    retries: step.retries ?? 0,
    circuitBreakerState: step.circuitBreakerState ?? 'CLOSED',
    finopsDeltaUsdPerHr: step.finopsDeltaUsdPerHr ?? 0,
    prevHash: step.prevHash,
  };
}

/**
 * Compute SHA-256 hash linking prevHash to the canonicalized step payload.
 */
export function computeStepHash(prevHash, step) {
  const payload = extractAuditedPayload({ ...step, prevHash });
  const material = `${prevHash}:${stableStringify(payload)}`;
  return createHash('sha256').update(material, 'utf8').digest('hex');
}

/**
 * Append a new cryptographically linked audit step to an existing chain.
 */
export function appendAuditedStep(chain, stepData) {
  const seq = chain.length + 1;
  const prevHash = chain.length === 0 ? GENESIS_HASH : chain[chain.length - 1].stepHash;
  const timestamp = stepData.timestamp || new Date().toISOString();

  const candidate = {
    seq,
    incidentId: stepData.incidentId,
    agent: stepData.agent,
    phase: stepData.phase,
    action: stepData.action,
    status: stepData.status,
    timestamp,
    latencyMs: stepData.latencyMs ?? 0,
    input: stepData.input ?? {},
    output: stepData.output ?? {},
    retries: stepData.retries ?? 0,
    circuitBreakerState: stepData.circuitBreakerState ?? 'CLOSED',
    finopsDeltaUsdPerHr: stepData.finopsDeltaUsdPerHr ?? 0,
    prevHash,
  };

  const stepHash = computeStepHash(prevHash, candidate);
  const sealedStep = {
    ...candidate,
    stepHash,
  };

  chain.push(sealedStep);
  return sealedStep;
}

/**
 * Cryptographically verify an entire SHA-256 hash chain from genesis to head.
 * Any single-bit mutation in any step or broken prevHash link fails verification.
 */
export function verifyAuditChain(steps) {
  if (!Array.isArray(steps) || steps.length === 0) {
    return {
      valid: false,
      verifiedCount: 0,
      totalCount: 0,
      brokenAt: null,
      reason: 'Audit chain is empty',
      headHash: GENESIS_HASH,
    };
  }

  let expectedPrevHash = GENESIS_HASH;
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (step.seq !== i + 1) {
      return {
        valid: false,
        verifiedCount: i,
        totalCount: steps.length,
        brokenAt: i + 1,
        reason: `Sequence mismatch at index ${i}: expected seq ${i + 1}, got ${step.seq}`,
        expectedPrevHash,
        actualPrevHash: step.prevHash,
        headHash: i > 0 ? steps[i - 1].stepHash : GENESIS_HASH,
      };
    }

    if (step.prevHash !== expectedPrevHash) {
      return {
        valid: false,
        verifiedCount: i,
        totalCount: steps.length,
        brokenAt: step.seq,
        reason: `Broken prevHash link at step #${step.seq}`,
        expectedPrevHash,
        actualPrevHash: step.prevHash,
        headHash: i > 0 ? steps[i - 1].stepHash : GENESIS_HASH,
      };
    }

    const recomputed = computeStepHash(expectedPrevHash, step);
    if (recomputed !== step.stepHash) {
      return {
        valid: false,
        verifiedCount: i,
        totalCount: steps.length,
        brokenAt: step.seq,
        reason: `SHA-256 digest mismatch at step #${step.seq} (payload tampered)`,
        expectedHash: recomputed,
        actualHash: step.stepHash,
        headHash: i > 0 ? steps[i - 1].stepHash : GENESIS_HASH,
      };
    }

    expectedPrevHash = step.stepHash;
  }

  return {
    valid: true,
    verifiedCount: steps.length,
    totalCount: steps.length,
    brokenAt: null,
    reason: 'All SHA-256 hash links verified intact from genesis to head',
    genesisHash: GENESIS_HASH,
    headHash: steps[steps.length - 1].stepHash,
  };
}
