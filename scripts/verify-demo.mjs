import assert from 'node:assert/strict';
import { verifyAuditChain } from '../src/audit.mjs';
import { createApp } from '../src/server.mjs';

async function check(base) {
  async function get(path) {
    const response = await fetch(base + path, { signal: AbortSignal.timeout(30000) });
    assert.equal(response.status, 200, 'GET ' + path + ' failed');
    return response.json();
  }
  const { incidents } = await get('/api/incidents');
  const row = incidents.find(i => i.scenarioId === 'runaway-token-loop' && i.status === 'RESOLVED');
  assert.ok(row, 'No completed token-loop fixture on this instance');
  const path = '/api/incidents/' + encodeURIComponent(row.id);
  const { incident } = await get(path);
  const { steps, summary, verification, telemetry } = incident;
  assert.equal(summary.simulation, true);
  assert.equal(telemetry.hourlyBurnUsd, 4200);
  assert.equal(verification.finalMetrics.hourlyBurnUsd, 152);
  assert.equal(summary.hourlySavingsUsd, 4200 - 152);
  const seal = steps.at(-1);
  assert.equal(seal.action, 'seal_sha256_audit_chain');
  assert.equal(seal.output.simulatedHourlyReductionUsd, summary.hourlySavingsUsd);
  assert.ok(steps.every(s => s.incidentId === row.id));
  const local = verifyAuditChain(steps);
  assert.equal(local.valid, true);
  assert.equal(local.headHash, row.summary.headHash);
  const remote = await get(path + '/verify-chain');
  assert.equal(remote.valid, true);
  assert.equal(remote.headHash, local.headHash);
  const otel = await get(path + '/export?format=otel');
  const spans = otel.resourceSpans[0].scopeSpans[0].spans;
  assert.equal(spans.length, steps.length + 1);
  for (const [i, step] of steps.entries()) {
    const span = spans[i + 1];
    assert.equal(span.traceId, spans[0].traceId);
    assert.equal(span.parentSpanId, spans[0].spanId);
    assert.equal(span.attributes.find(a => a.key === 'traceguard.step_hash').value.stringValue, step.stepHash);
  }
  const copy = structuredClone(steps);
  copy.at(-1).output.simulatedHourlyReductionUsd++;
  const changed = verifyAuditChain(copy);
  assert.equal(changed.valid, false);
  assert.equal(changed.brokenAt, seal.seq);
  console.log('PASS | simulated $4200 → $152/hr |', steps.length, 'linked steps |',
    spans.length, 'spans | offline edit detected at step', changed.brokenAt);
}

if (process.argv[2] === '--live') {
  await check('https://traceguard-sre-262249810904.us-central1.run.app');
} else {
  const { server } = await createApp();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await check('http://127.0.0.1:' + server.address().port);
  } finally {
    server.close();
  }
}
