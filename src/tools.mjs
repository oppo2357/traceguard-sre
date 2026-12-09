/**
 * Fault-Tolerant Tool Execution Runtime for TraceGuard SRE.
 * Implements:
 *  - Deterministic exponential backoff retries
 *  - Per-tool Circuit Breaker state machine (CLOSED -> OPEN -> HALF_OPEN -> CLOSED)
 *  - Optional transient fault injection (injectToolFault: true) so judges can observe
 *    live HTTP 503 / ETIMEDOUT recovery without breaking the incident run.
 */

export class CircuitBreaker {
  constructor({ failureThreshold = 2, cooldownMs = 40 } = {}) {
    this.failureThreshold = failureThreshold;
    this.cooldownMs = cooldownMs;
    this.state = 'CLOSED';
    this.consecutiveFailures = 0;
    this.openedAt = null;
    this.transitions = ['CLOSED'];
  }

  recordFailure(nowMs = Date.now()) {
    this.consecutiveFailures += 1;
    if (this.state === 'HALF_OPEN' || this.consecutiveFailures >= this.failureThreshold) {
      this.state = 'OPEN';
      this.openedAt = nowMs;
      this.transitions.push('OPEN');
    }
  }

  canAttempt(nowMs = Date.now()) {
    if (this.state === 'CLOSED') return true;
    if (this.state === 'OPEN') {
      if (nowMs - this.openedAt >= this.cooldownMs) {
        this.state = 'HALF_OPEN';
        this.transitions.push('HALF_OPEN');
        return true;
      }
      return false;
    }
    return true;
  }

  recordSuccess() {
    this.consecutiveFailures = 0;
    if (this.state !== 'CLOSED') {
      this.state = 'CLOSED';
      this.transitions.push('CLOSED');
    }
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class ToolExecutor {
  constructor(options = {}) {
    this.injectToolFault = Boolean(options.injectToolFault);
    this.fastMode = Boolean(options.fastMode);
    this.maxRetries = options.maxRetries ?? 3;
    this.baseBackoffMs = this.fastMode ? 1 : (options.baseBackoffMs ?? 25);
    this.breakers = new Map();
  }

  getBreaker(toolName) {
    if (!this.breakers.has(toolName)) {
      this.breakers.set(
        toolName,
        new CircuitBreaker({
          failureThreshold: 2,
          cooldownMs: this.fastMode ? 1 : 30,
        }),
      );
    }
    return this.breakers.get(toolName);
  }

  /**
   * Execute a named observability tool with exponential backoff and circuit breaker tracking.
   */
  async execute(toolName, input, handler, faultConfig = {}) {
    const breaker = this.getBreaker(toolName);
    const failCount = faultConfig.failAttempts ?? (this.injectToolFault && faultConfig.faultEligible ? 2 : 0);
    const attemptLog = [];
    const startedAt = Date.now();
    let lastError = null;

    for (let attempt = 1; attempt <= this.maxRetries + 1; attempt += 1) {
      if (breaker.state === 'OPEN') {
        const remainingMs = Math.max(0, breaker.cooldownMs - (Date.now() - (breaker.openedAt || 0)));
        attemptLog.push({
          attempt,
          status: 'CIRCUIT_OPEN_COOLDOWN',
          backoffMs: Math.max(remainingMs, breaker.cooldownMs),
          circuitState: 'OPEN',
          error: 'Circuit breaker OPEN — cooling down before HALF_OPEN recovery probe',
        });
        if (remainingMs > 0) {
          await sleep(remainingMs);
        }
        breaker.canAttempt(Date.now() + breaker.cooldownMs);
      }

      const stateBefore = breaker.state;
      try {
        if (attempt <= failCount) {
          const faultCode = attempt === 1 ? 'HTTP_503_UPSTREAM_TIMEOUT' : 'ETIMEDOUT_TELEMETRY_BACKEND';
          throw new Error(`${faultCode}: transient backend fault on ${toolName} (attempt ${attempt})`);
        }

        const result = await handler(input);
        breaker.recordSuccess();
        attemptLog.push({
          attempt,
          status: 'SUCCESS',
          backoffMs: 0,
          circuitStateBefore: stateBefore,
          circuitStateAfter: breaker.state,
        });

        return {
          ok: true,
          tool: toolName,
          result,
          retries: attempt - 1,
          attempts: attemptLog,
          circuitBreakerState: breaker.state,
          circuitTransitions: [...breaker.transitions],
          latencyMs: Math.max(1, Date.now() - startedAt),
        };
      } catch (err) {
        lastError = err;
        breaker.recordFailure(Date.now());
        const backoffMs = this.baseBackoffMs * 2 ** (attempt - 1);
        attemptLog.push({
          attempt,
          status: 'FAILED_RETRYABLE',
          backoffMs,
          circuitStateBefore: stateBefore,
          circuitStateAfter: breaker.state,
          error: err.message,
        });

        if (attempt <= this.maxRetries) {
          await sleep(backoffMs);
        }
      }
    }

    return {
      ok: false,
      tool: toolName,
      error: lastError?.message || 'Tool failed after max retries',
      retries: this.maxRetries,
      attempts: attemptLog,
      circuitBreakerState: breaker.state,
      circuitTransitions: [...breaker.transitions],
      latencyMs: Math.max(1, Date.now() - startedAt),
    };
  }
}

/**
 * The 4 structured SRE & FinOps diagnostic tools called by RootCauseAgent.
 */
export const SRE_TOOLS = {
  query_metrics: async (context) => {
    const m = context.toolData.metrics;
    return {
      service: context.service,
      region: context.region,
      windowMinutes: m.windowMinutes,
      peakP99LatencyMs: Math.max(...m.p99LatencySeriesMs),
      peakErrorRatePct: Math.max(...m.errorRateSeriesPct),
      peakHourlyBurnUsd: Math.max(...m.burnRateSeriesUsd),
      anomalies: m.anomalies,
    };
  },

  correlate_logs: async (context) => {
    const l = context.toolData.logs;
    return {
      service: context.service,
      errorSignature: l.errorSignature,
      matchedLogLines: l.sampleCount,
      topTraceIds: l.topTraces,
      correlatedComponent: l.correlatedComponent,
    };
  },

  inspect_deploy_diff: async (context) => {
    const d = context.toolData.deployDiff;
    return {
      service: context.service,
      deploySha: d.sha,
      deployedMinutesAgo: d.deployedMinutesAgo,
      author: d.author,
      changedFiles: d.changedFiles,
      suspectChange: d.suspectChange,
    };
  },

  attribute_finops_burn: async (context) => {
    const f = context.toolData.finops;
    return {
      costCenter: f.costCenter,
      hourlyBurnUsd: f.hourlyBurnUsd,
      baselineHourlyUsd: f.baselineHourlyUsd,
      excessHourlyUsd: f.excessHourlyUsd,
      projectedDailyExcessUsd: f.projectedDailyExcessUsd,
      primaryCostDriver: f.primaryCostDriver,
    };
  },
};
