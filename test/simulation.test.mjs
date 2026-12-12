import { it } from 'node:test';
import assert from 'node:assert/strict';
import { SCENARIOS } from '../src/scenarios.mjs';
import { IncidentOrchestrator } from '../src/orchestrator.mjs';
import { exportOtelJson, exportPostmortemMarkdown } from '../src/exporters.mjs';

const loop = () => structuredClone(SCENARIOS.find(s => s.id === 'runaway-token-loop'));

it('credits the simulated rate once per run, never adds replays together', async () => {
  const engine = new IncidentOrchestrator();
  for (let i = 0; i < 2; i++) {
    const run = await engine.executeContext(loop());
    assert.equal(run.summary.hourlySavingsUsd, 4200 - 152);
    assert.equal(run.summary.simulation, true);
    assert.equal(run.summary.dailySavingsUsd, undefined);
    assert.match(exportPostmortemMarkdown(run), /Simulated rate reduction.*4048/);
  }
  assert.equal(engine.getStats().completedIncidents, 2);
  assert.equal(engine.getStats().totalHourlySavingsUsd, undefined);
});

for (const cause of ['failed latency probe', 'policy veto despite green probes']) {
  it('withholds credit on ' + cause, async () => {
    const fixture = loop();
    const veto = cause.startsWith('policy');
    if (veto) fixture.proposedActions[0].fleetImpactPct = 99;
    else fixture.recoveryProfile.finalP99LatencyMs = 9000;
    const run = await new IncidentOrchestrator().executeContext(fixture);
    assert.equal(run.verification.allProbesPassed, veto);
    assert.equal(run.verification.creditAllowed, false);
    assert.equal(run.status, 'ESCALATED_SAFE_FALLBACK');
    assert.equal(run.verification.safetyHook.triggered, true);
    assert.equal(run.verification.chainVerification.valid, true);
    assert.equal(run.summary.hourlySavingsUsd, 0);
    assert.match(exportPostmortemMarkdown(run), /Simulated rate reduction.*\$0\/hr/);
    const attrs = exportOtelJson(run).resourceSpans[0].scopeSpans[0].spans[0].attributes;
    assert.equal(attrs.find(a => a.key === 'traceguard.simulation').value.boolValue, true);
    assert.equal(attrs.find(a => a.key === 'finops.hourly_savings_usd').value.doubleValue, 0);
  });
}
