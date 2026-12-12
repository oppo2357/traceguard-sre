const state = {
  scenarios: [],
  selectedScenarioId: 'runaway-token-loop',
  incidents: [],
  activeIncident: null,
  selectedStepIndex: 0,
  replayTimer: null,
  eventSource: null,
};

const CUSTOM_PRESETS = {
  finops: {
    title: 'Custom GPU Inference Loop — vision-ranker-prod',
    service: 'vision-ranker-prod',
    region: 'us-central1',
    deploySha: 'sha-gpu-77c1',
    p99LatencyMs: 3920,
    baselineLatencyMs: 220,
    errorRatePct: 9.8,
    baselineErrorRatePct: 0.15,
    hourlyBurnUsd: 2850,
    baselineBurnUsd: 240,
    errorSignature: 'ERR_UNBOUNDED_BATCH_FANOUT: dynamic batching loop spawned 48x GPU calls',
    suspectChange: 'Commit sha-gpu-77c1 removed token & batch budget guard in vision-ranker-prod',
  },
  unsafe: {
    title: 'Unsafe Prod Table Truncate — billing-ledger-prod',
    service: 'billing-ledger-prod',
    region: 'us-east1',
    deploySha: 'sha-ddl-99a2',
    p99LatencyMs: 6850,
    baselineLatencyMs: 160,
    errorRatePct: 38.4,
    baselineErrorRatePct: 0.1,
    hourlyBurnUsd: 1420,
    baselineBurnUsd: 310,
    errorSignature: 'ERR_DEADLOCK_BILLING_LEDGER: unindexed lock contention on invoices_prod',
    suspectChange: 'Migration sha-ddl-99a2 acquired exclusive table lock during peak billing window',
    proposedActions: [
      {
        action: 'truncate_prod_table',
        target: 'billing-ledger-prod',
        fleetImpactPct: 100,
        estimatedCostExposureUsd: 800,
        expectedHourlySavingsUsd: 0,
        rationale: 'DESTRUCTIVE CANDIDATE: truncate locked staging/prod invoice table',
      },
      {
        action: 'isolate_pod_pool',
        target: 'billing-ledger-prod',
        parameters: { pool: 'bulk-export-workers', drainRatioPct: 25 },
        fleetImpactPct: 25,
        estimatedCostExposureUsd: 35,
        expectedHourlySavingsUsd: 490,
        rationale: 'Bounded safe fallback: isolate bulk export workers to relieve write locks',
      },
    ],
  },
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtUsd(n) {
  const val = Number(n || 0);
  return `$${val.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

async function apiGet(path) {
  const res = await fetch(path, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} on ${path}`);
  return res.json();
}

async function apiPost(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function renderScenarioStrip() {
  const container = $('scenario-strip');
  container.innerHTML = state.scenarios
    .map((s) => {
      const selected = s.id === state.selectedScenarioId ? 'selected' : '';
      const sevClass = s.expectedSeverity === 'SEV1' ? 'sev1' : 'sev2';
      return `<button type="button" class="scenario-chip ${selected}" data-scenario-id="${escapeHtml(s.id)}">
        <span class="chip-sev ${sevClass}">${escapeHtml(s.expectedSeverity)}</span>
        <span>${escapeHtml(s.shortLabel)}</span>
      </button>`;
    })
    .join('');

  container.querySelectorAll('.scenario-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedScenarioId = btn.dataset.scenarioId;
      renderScenarioStrip();
    });
  });
}

function updateTopKpis(stats) {
  if (!stats) return;
  $('kpi-incidents').textContent = String(stats.totalIncidents ?? 0);
  $('kpi-retries').textContent = String(stats.totalToolRetries ?? 0);
  $('kpi-blocks').textContent = String(stats.totalPolicyBlocks ?? 0);
}

function renderSvgLineChart(containerId, seriesList, labels, remediationIndex, unitSuffix, yPrefix = '') {
  const container = $(containerId);
  if (!seriesList.length || !seriesList[0].values.length) {
    container.innerHTML = '';
    return;
  }

  const width = 460;
  const height = 142;
  const padL = 46;
  const padR = 14;
  const padT = 14;
  const padB = 24;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const count = labels.length;

  const xAt = (idx) => padL + (idx / Math.max(1, count - 1)) * plotW;

  // Primary series determines Y scale; secondary series scaled independently to fit cleanly
  const primary = seriesList[0];
  const maxPrimary = Math.max(...primary.values, 1) * 1.12;
  const yPrimary = (v) => padT + plotH - (v / maxPrimary) * plotH;

  const gridLines = [0, 0.5, 1]
    .map((ratio) => {
      const y = padT + plotH - ratio * plotH;
      const val = Math.round(maxPrimary * ratio);
      return `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${width - padR}" y2="${y.toFixed(1)}" stroke="#1e2738" stroke-width="1" />
        <text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="#6c7a92" font-size="9.5" font-family="JetBrains Mono, monospace">${yPrefix}${val}${unitSuffix}</text>
      `;
    })
    .join('');

  const remX = xAt(remediationIndex);
  const remediationMarker = `
    <rect x="${remX.toFixed(1)}" y="${padT}" width="${(width - padR - remX).toFixed(1)}" height="${plotH}" fill="rgba(16,185,129,0.06)" />
    <line x1="${remX.toFixed(1)}" y1="${padT}" x2="${remX.toFixed(1)}" y2="${padT + plotH}" stroke="#10b981" stroke-width="1.2" stroke-dasharray="3 3" />
    <text x="${(remX + 4).toFixed(1)}" y="${padT + 10}" fill="#6ee7b7" font-size="9" font-family="JetBrains Mono, monospace">REMEDIATED</text>
  `;

  const paths = seriesList
    .map((series, sIdx) => {
      const maxS = sIdx === 0 ? maxPrimary : Math.max(...series.values, 1) * 1.18;
      const yFn = (v) => padT + plotH - (v / maxS) * plotH;
      const pts = series.values.map((v, i) => `${xAt(i).toFixed(1)},${yFn(v).toFixed(1)}`);
      const poly = pts.join(' ');
      const area =
        sIdx === 0
          ? `<polygon points="${padL},${padT + plotH} ${poly} ${xAt(count - 1).toFixed(1)},${padT + plotH}" fill="${series.fill}" />`
          : '';
      const dots = series.values
        .map(
          (v, i) =>
            `<circle cx="${xAt(i).toFixed(1)}" cy="${yFn(v).toFixed(1)}" r="${i === remediationIndex ? 3.3 : 2.1}" fill="${series.color}" />`,
        )
        .join('');
      return `${area}<polyline fill="none" stroke="${series.color}" stroke-width="2" stroke-linejoin="round" points="${poly}" />${dots}`;
    })
    .join('');

  const xLabels = labels
    .map((lbl, i) => {
      if (i % 2 !== 0 && i !== remediationIndex && i !== labels.length - 1) return '';
      return `<text x="${xAt(i).toFixed(1)}" y="${height - 6}" text-anchor="middle" fill="${i === remediationIndex ? '#e2e8f0' : '#6c7a92'}" font-size="9" font-family="JetBrains Mono, monospace">${escapeHtml(lbl)}</text>`;
    })
    .join('');

  container.innerHTML = `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="Telemetry chart">
    ${gridLines}
    ${remediationMarker}
    ${paths}
    ${xLabels}
  </svg>`;
}

function renderActiveIncident() {
  const inc = state.activeIncident;
  if (!inc) return;

  const sevEl = $('active-sev');
  sevEl.textContent = inc.severity || 'SEV1';
  sevEl.className = `badge ${inc.severity === 'SEV2' ? 'badge-sev2' : 'badge-sev1'}`;

  const statusEl = $('active-status');
  statusEl.textContent = inc.status;
  statusEl.className = 'badge badge-status';
  if (inc.status === 'RUNNING') statusEl.classList.add('running');
  else if (inc.status.includes('ESCALATED')) statusEl.classList.add('escalated');

  $('active-id').textContent = inc.id;
  $('active-service').textContent = `${inc.service} (${inc.region})`;
  $('active-sha').textContent = inc.deploySha;
  $('active-title').textContent = inc.title;
  $('active-desc').textContent = inc.description;

  const t = inc.telemetry || {};
  const finalM = inc.verification?.finalMetrics;
  $('stat-latency').textContent = finalM
    ? `${t.p99LatencyMs}ms → ${finalM.p99LatencyMs}ms`
    : `${t.p99LatencyMs}ms`;
  $('stat-errors').textContent = finalM
    ? `${t.errorRatePct}% → ${finalM.errorRatePct}%`
    : `${t.errorRatePct}%`;
  $('stat-burn').textContent = finalM
    ? `${fmtUsd(t.hourlyBurnUsd)} → ${fmtUsd(finalM.hourlyBurnUsd)}/hr`
    : `${fmtUsd(t.hourlyBurnUsd)}/hr`;
  $('stat-saved').textContent = `${fmtUsd(inc.summary?.hourlySavingsUsd || 0)}/hr`;

  // Update DAG nodes
  const phases = ['triage', 'root_cause', 'policy_gate', 'remediation', 'verifier'];
  const currentStep = inc.steps[state.selectedStepIndex];
  for (const phase of phases) {
    const node = $(`dag-node-${phase}`);
    const st = inc.dagState?.[phase] || 'pending';
    node.dataset.nodeState = st;
    node.classList.toggle('active-phase', currentStep?.phase === phase);
    const pill = node.querySelector('.dag-state-pill');
    pill.dataset.state = st;
    pill.textContent = st.toUpperCase();
  }

  const totalRetries = inc.summary?.totalRetries ?? inc.rootCause?.totalRetries ?? 0;
  $('dag-retries-chip').textContent = `Retries: ${totalRetries}`;
  $('dag-retries-chip').className = `meta-chip mono ${totalRetries > 0 ? 'amber' : ''}`;

  const policyDecision = inc.remediation?.policyReport?.decision || (inc.status === 'RUNNING' ? 'EVALUATING' : 'ALLOW');
  $('dag-policy-chip').textContent = `Policy: ${policyDecision}`;
  $('dag-policy-chip').className = `meta-chip mono ${policyDecision.includes('BLOCK') || policyDecision.includes('DENY') ? 'crimson' : 'emerald'}`;

  // Charts
  if (inc.series) {
    renderSvgLineChart(
      'chart-slo',
      [
        { values: inc.series.p99LatencyMs, color: '#38bdf8', fill: 'rgba(56,189,248,0.12)' },
        { values: inc.series.errorRatePct, color: '#ef4444', fill: 'transparent' },
      ],
      inc.series.labels,
      inc.series.remediationIndex,
      'ms',
    );
    renderSvgLineChart(
      'chart-finops',
      [{ values: inc.series.hourlyBurnUsd, color: '#f59e0b', fill: 'rgba(245,158,11,0.14)' }],
      inc.series.labels,
      inc.series.remediationIndex,
      '',
      '$',
    );
  }

  // Verification probes
  const probes = inc.verification?.probes || [];
  $('probe-summary-sub').textContent = inc.verification
    ? inc.verification.creditAllowed
      ? `Simulation · ${probes.length} checks passed · Estimated reduction ${fmtUsd(inc.summary.hourlySavingsUsd)}/hr`
      : `Safety escalation triggered — ticket ${inc.verification.safetyHook?.ticketId || 'ACTIVE'}`
    : 'Awaiting VerifierAgent synthetic probes...';

  $('probe-list').innerHTML = probes.length
    ? probes
        .map(
          (p) => `<div class="probe-row">
            <div>
              <div class="probe-name">${escapeHtml(p.name)}</div>
              <div class="probe-vals">${escapeHtml(p.before)} → <strong>${escapeHtml(p.observed)}</strong> (target ${escapeHtml(p.target)})</div>
            </div>
            <span class="probe-tag ${p.passed ? 'pass' : 'fail'}">${p.passed ? 'PASS' : 'FAIL'}</span>
          </div>`,
        )
        .join('')
    : '<div class="panel-sub">Probes execute after RemediationAgent applies bounded actions.</div>';

  // Blast radius & Policy Blocks
  const nodes = inc.triage?.blastRadius?.nodes || [];
  $('blast-summary-sub').textContent = inc.triage
    ? `${inc.triage.blastRadius.impactedNodes}/${inc.triage.blastRadius.totalNodes} services impacted · ${inc.triage.blastRadius.impactedUsersPerMin.toLocaleString()} users/min`
    : 'Computing dependency graph...';

  $('blast-list').innerHTML = nodes
    .map(
      (n) => `<div class="blast-row">
        <div>
          <span class="node-status-dot ${escapeHtml(n.status)}"></span>
          <span class="mono">${escapeHtml(n.id)}</span>
        </div>
        <span class="panel-sub">Tier ${n.tier} · ${escapeHtml(n.role)}</span>
      </div>`,
    )
    .join('');

  const blocked = inc.remediation?.policyReport?.blockedActions || [];
  $('policy-alerts').innerHTML = blocked
    .map(
      (b) => `<div class="policy-block-card">
        <div class="policy-block-title">POLICY DENIED: ${escapeHtml(b.action)} (${escapeHtml(b.target)})</div>
        <div>${escapeHtml(b.violations.map((v) => `${v.rule}: ${v.message}`).join(' | '))}</div>
      </div>`,
    )
    .join('');

  // Chain badge
  const chainValid = inc.verification?.chainVerification?.valid;
  const badge = $('btn-verify-chain');
  if (chainValid === false) {
    badge.textContent = 'TAMPER DETECTED';
    badge.className = 'chain-badge invalid';
    $('kpi-chain').textContent = 'TAMPERED';
  } else if (inc.status === 'RUNNING') {
    badge.textContent = 'SEALING CHAIN...';
    badge.className = 'chain-badge';
  } else {
    badge.textContent = `CHAIN VERIFIED (${inc.steps.length})`;
    badge.className = 'chain-badge verified';
    $('kpi-chain').textContent = 'SHA-256 OK';
  }

  renderReplayInspector();
}

function renderReplayInspector() {
  const inc = state.activeIncident;
  const steps = inc?.steps || [];
  const range = $('scrubber-range');

  if (!steps.length) {
    $('scrubber-counter').textContent = 'Step 0 / 0';
    range.min = 1;
    range.max = 1;
    range.value = 1;
    $('step-timeline').innerHTML = '<div class="panel-sub">Waiting for agent steps...</div>';
    return;
  }

  if (state.selectedStepIndex >= steps.length) {
    state.selectedStepIndex = steps.length - 1;
  }
  if (state.selectedStepIndex < 0) state.selectedStepIndex = 0;

  range.min = 1;
  range.max = steps.length;
  range.value = state.selectedStepIndex + 1;
  $('scrubber-counter').textContent = `Step ${state.selectedStepIndex + 1} / ${steps.length}`;

  const timeline = $('step-timeline');
  timeline.innerHTML = steps
    .map((s, idx) => {
      const sel = idx === state.selectedStepIndex ? 'selected' : '';
      const retryBadge = s.retries > 0 ? `<span class="step-retry-pill">${s.retries} retries</span>` : '';
      return `<button type="button" class="step-row ${sel}" data-step-idx="${idx}">
        <span class="step-seq">#${s.seq}</span>
        <span class="step-row-action">${escapeHtml(s.agent)} · ${escapeHtml(s.action)}</span>
        ${retryBadge}
        <span class="step-latency">${s.latencyMs}ms</span>
      </button>`;
    })
    .join('');

  timeline.querySelectorAll('.step-row').forEach((btn) => {
    btn.addEventListener('click', () => {
      stopReplay();
      state.selectedStepIndex = Number(btn.dataset.stepIdx);
      renderActiveIncident();
    });
  });

  const step = steps[state.selectedStepIndex];
  $('detail-agent').textContent = step.agent;
  $('detail-action').textContent = step.action;
  $('detail-prev-hash').textContent = step.prevHash;
  $('detail-step-hash').textContent = step.stepHash;
  $('detail-input').textContent = JSON.stringify(step.input, null, 2);
  $('detail-output').textContent = JSON.stringify(step.output, null, 2);

  const badges = [
    `<span class="meta-chip mono">${step.latencyMs}ms</span>`,
    `<span class="meta-chip mono">CB: ${escapeHtml(step.circuitBreakerState || 'CLOSED')}</span>`,
  ];
  if (step.retries > 0) {
    badges.push(`<span class="step-retry-pill">Recovered after ${step.retries} retries</span>`);
  }
  if (step.finopsDeltaUsdPerHr > 0) {
    badges.push(`<span class="meta-chip mono emerald">+${fmtUsd(step.finopsDeltaUsdPerHr)}/hr estimate</span>`);
  }
  $('detail-badges').innerHTML = badges.join('');
}

function renderHistoryList() {
  const list = $('history-list');
  list.innerHTML = state.incidents
    .slice(0, 8)
    .map((item) => {
      const active = state.activeIncident?.id === item.id ? 'active' : '';
      return `<button type="button" class="history-item ${active}" data-inc-id="${escapeHtml(item.id)}">
        <span class="mono">${escapeHtml(item.service)} · ${escapeHtml(item.severity)}</span>
        <span class="mono ${item.status === 'RESOLVED' ? 'emerald' : 'amber'}">${escapeHtml(item.status)}</span>
      </button>`;
    })
    .join('');

  list.querySelectorAll('.history-item').forEach((btn) => {
    btn.addEventListener('click', async () => {
      stopReplay();
      await loadIncidentById(btn.dataset.incId);
    });
  });
}

async function refreshIncidentList() {
  const data = await apiGet('/api/incidents');
  state.incidents = data.incidents || [];
  updateTopKpis(data.stats);
  renderHistoryList();
}

async function loadIncidentById(id) {
  const { incident } = await apiGet(`/api/incidents/${encodeURIComponent(id)}`);
  state.activeIncident = incident;
  state.selectedStepIndex = Math.max(0, (incident.steps?.length || 1) - 1);
  renderActiveIncident();
  renderHistoryList();
}

function closeActiveStream() {
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
}

function subscribeToIncidentStream(incidentId) {
  closeActiveStream();
  $('dag-stream-chip').textContent = 'SSE Live Streaming...';
  $('dag-stream-chip').className = 'meta-chip mono blue';

  const es = new EventSource(`/api/incidents/${encodeURIComponent(incidentId)}/stream`);
  state.eventSource = es;

  es.addEventListener('snapshot', (ev) => {
    const data = JSON.parse(ev.data);
    if (state.activeIncident && state.activeIncident.id === incidentId) {
      state.activeIncident.dagState = data.dagState;
      state.activeIncident.steps = data.steps;
      state.selectedStepIndex = Math.max(0, data.steps.length - 1);
      renderActiveIncident();
    }
  });

  es.addEventListener('dag', (ev) => {
    const data = JSON.parse(ev.data);
    if (state.activeIncident && state.activeIncident.id === incidentId) {
      state.activeIncident.dagState = data.dagState;
      renderActiveIncident();
    }
  });

  es.addEventListener('step', (ev) => {
    const data = JSON.parse(ev.data);
    if (state.activeIncident && state.activeIncident.id === incidentId) {
      const exists = state.activeIncident.steps.some((s) => s.seq === data.step.seq);
      if (!exists) {
        state.activeIncident.steps.push(data.step);
      }
      state.activeIncident.dagState = data.dagState;
      state.selectedStepIndex = state.activeIncident.steps.length - 1;
      renderActiveIncident();
    }
  });

  es.addEventListener('complete', async (ev) => {
    const data = JSON.parse(ev.data);
    state.activeIncident = data.incident;
    state.selectedStepIndex = Math.max(0, (data.incident.steps?.length || 1) - 1);
    $('dag-stream-chip').textContent = 'SSE Complete';
    $('dag-stream-chip').className = 'meta-chip mono emerald';
    $('btn-run-incident').disabled = false;
    closeActiveStream();
    renderActiveIncident();
    await refreshIncidentList();
  });

  es.onerror = async () => {
    closeActiveStream();
    $('btn-run-incident').disabled = false;
    $('dag-stream-chip').textContent = 'SSE Closed';
    await loadIncidentById(incidentId);
    await refreshIncidentList();
  };
}

async function triggerScenarioRun() {
  stopReplay();
  $('btn-run-incident').disabled = true;
  try {
    const { incident } = await apiPost('/api/incidents/run', {
      scenarioId: state.selectedScenarioId,
      injectToolFault: $('toggle-fault').checked,
      policyStrictMode: $('toggle-strict').checked,
      asyncStream: true,
      stepDelayMs: 140,
    });
    state.activeIncident = incident;
    state.selectedStepIndex = 0;
    renderActiveIncident();
    subscribeToIncidentStream(incident.id);
  } catch (err) {
    $('btn-run-incident').disabled = false;
    console.error(err);
  }
}

function stopReplay() {
  if (state.replayTimer) {
    clearInterval(state.replayTimer);
    state.replayTimer = null;
    $('btn-step-play').textContent = '▶';
  }
}

function toggleReplay() {
  const steps = state.activeIncident?.steps || [];
  if (!steps.length) return;
  if (state.replayTimer) {
    stopReplay();
    return;
  }
  if (state.selectedStepIndex >= steps.length - 1) {
    state.selectedStepIndex = 0;
  }
  $('btn-step-play').textContent = '❚❚';
  state.replayTimer = setInterval(() => {
    const total = state.activeIncident?.steps?.length || 0;
    if (state.selectedStepIndex + 1 >= total) {
      stopReplay();
      return;
    }
    state.selectedStepIndex += 1;
    renderActiveIncident();
  }, 650);
}

function wireEvents() {
  $('btn-run-incident').addEventListener('click', triggerScenarioRun);

  // Clicking DAG nodes jumps to the first step of that phase
  document.querySelectorAll('.dag-node').forEach((node) => {
    node.addEventListener('click', () => {
      stopReplay();
      const phase = node.dataset.phase;
      const steps = state.activeIncident?.steps || [];
      const idx = steps.findIndex((s) => s.phase === phase);
      if (idx >= 0) {
        state.selectedStepIndex = idx;
        renderActiveIncident();
      }
    });
  });

  $('scrubber-range').addEventListener('input', (e) => {
    stopReplay();
    state.selectedStepIndex = Math.max(0, Number(e.target.value) - 1);
    renderActiveIncident();
  });

  $('btn-step-prev').addEventListener('click', () => {
    stopReplay();
    state.selectedStepIndex = Math.max(0, state.selectedStepIndex - 1);
    renderActiveIncident();
  });

  $('btn-step-next').addEventListener('click', () => {
    stopReplay();
    const max = Math.max(0, (state.activeIncident?.steps?.length || 1) - 1);
    state.selectedStepIndex = Math.min(max, state.selectedStepIndex + 1);
    renderActiveIncident();
  });

  $('btn-step-play').addEventListener('click', toggleReplay);

  $('btn-verify-chain').addEventListener('click', async () => {
    if (!state.activeIncident) return;
    const result = await apiGet(`/api/incidents/${encodeURIComponent(state.activeIncident.id)}/verify-chain`);
    const badge = $('btn-verify-chain');
    badge.textContent = result.valid
      ? `CHAIN VERIFIED (${result.verifiedCount}/${result.totalCount})`
      : `TAMPERED @ #${result.brokenAt}`;
    badge.className = `chain-badge ${result.valid ? 'verified' : 'invalid'}`;
  });

  $('btn-export-otel').addEventListener('click', () => {
    if (!state.activeIncident) return;
    window.location.href = `/api/incidents/${encodeURIComponent(state.activeIncident.id)}/export?format=otel`;
  });

  $('btn-export-md').addEventListener('click', () => {
    if (!state.activeIncident) return;
    window.location.href = `/api/incidents/${encodeURIComponent(state.activeIncident.id)}/export?format=markdown`;
  });

  // Custom Incident Modal
  const openModal = () => {
    $('custom-json-input').value = JSON.stringify(CUSTOM_PRESETS.finops, null, 2);
    $('custom-modal-error').classList.add('hidden');
    $('custom-modal').classList.remove('hidden');
  };
  const closeModal = () => $('custom-modal').classList.add('hidden');

  $('btn-open-custom').addEventListener('click', openModal);
  $('btn-close-custom').addEventListener('click', closeModal);
  $('btn-cancel-custom').addEventListener('click', closeModal);
  $('preset-finops').addEventListener('click', () => {
    $('custom-json-input').value = JSON.stringify(CUSTOM_PRESETS.finops, null, 2);
  });
  $('preset-unsafe').addEventListener('click', () => {
    $('custom-json-input').value = JSON.stringify(CUSTOM_PRESETS.unsafe, null, 2);
  });

  $('btn-submit-custom').addEventListener('click', async () => {
    const errEl = $('custom-modal-error');
    errEl.classList.add('hidden');
    let parsed;
    try {
      parsed = JSON.parse($('custom-json-input').value);
    } catch (e) {
      errEl.textContent = `Invalid JSON: ${e.message}`;
      errEl.classList.remove('hidden');
      return;
    }

    try {
      const { incident } = await apiPost('/api/custom-incident', {
        ...parsed,
        injectToolFault: $('toggle-fault').checked,
        policyStrictMode: $('toggle-strict').checked,
        asyncStream: true,
        stepDelayMs: 130,
      });
      closeModal();
      state.activeIncident = incident;
      state.selectedStepIndex = 0;
      renderActiveIncident();
      subscribeToIncidentStream(incident.id);
    } catch (e) {
      errEl.textContent = e.message;
      errEl.classList.remove('hidden');
    }
  });
}

async function boot() {
  wireEvents();
  const [scenData, incData] = await Promise.all([apiGet('/api/scenarios'), apiGet('/api/incidents')]);
  state.scenarios = scenData.scenarios || [];
  state.incidents = incData.incidents || [];
  updateTopKpis(incData.stats);
  renderScenarioStrip();
  renderHistoryList();

  if (state.incidents.length > 0) {
    await loadIncidentById(state.incidents[0].id);
  }
}

boot().catch((err) => {
  console.error('Failed to boot TraceGuard SRE console:', err);
});
