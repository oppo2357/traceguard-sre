# TraceGuard SRE

Rehearse a runaway spend incident, inspect the agent decisions and prove when the system should stop.

[Open the simulator](https://traceguard-sre-262249810904.us-central1.run.app) · [Review the source](https://github.com/oppo2357/traceguard-sre)

## Why we built it

Suppose the hourly cost of an inference service drops while its users are still seeing errors. Did the response work? A team looking only at the bill could celebrate a failed recovery. TraceGuard lets an on-call engineer rehearse that decision with synthetic telemetry and inspect the evidence behind it.

## Try two contrasting runs

1. Choose **Token Loop** and run the response. The modeled rate starts at $4,200 per hour and ends at $152. The $4,048 difference is an estimate for this single scenario. Replaying it adds nothing to a running total.
2. Choose **Policy Block Gate** and enable strict mode. Inspect the policy decision. The proposed schema drop and large fleet termination are blocked. The run escalates and credits zero. Compare the proposed actions with what was allowed in the replay.
3. Enable tool fault injection on **Payment Retry Storm**. Select the metrics step to inspect retries. Download the trace or the Markdown postmortem.

## How it works

Four deterministic agents share an in-memory incident record. Triage estimates severity, the root cause agent gathers simulated tool evidence, remediation checks candidate actions against policy, and the verifier checks a scenario-specific recovery profile. A policy veto or failed probe prevents credit even if the modeled rate falls. The browser follows the run through server-sent events.

All decisions use explicit rules. No model is called at runtime. Recovery values are fixtures, so these runs cannot establish causal impact on production costs. All infrastructure changes and escalation tickets are simulated. Please enter only fictional data in the public demo.

## How to verify it

Clone the repository with Node.js 22 or newer. Run `npm test` for the regression suite and `npm start` for the simulator. Run `node scripts/verify-demo.mjs --live` to compare the published token-loop run with its exported spans. The script recomputes the SHA-256 chain and changes the final rate reduction by a dollar in memory. The last step must fail verification. A hash chain alone cannot authenticate an entirely rewritten history.

## What we learned

A green recovery chart can coexist with an unsafe decision. We added a regression case that keeps every probe green while pushing one action over the fleet impact limit. The expected result is escalation. The next step is to compare these deterministic decisions with operator decisions on anonymized historical incidents.

## Components and credits

Node.js built-ins, browser JavaScript, HTML, CSS and SVG, Docker with the Node Alpine image, Google Cloud Run, Google Fonts (Inter and JetBrains Mono), and OpenTelemetry trace conventions. Media tooling uses Python, Playwright with Chromium, edge-tts with the Microsoft Andrew voice, and FFmpeg. No cloud credentials or external npm packages are needed to run the simulator locally.
