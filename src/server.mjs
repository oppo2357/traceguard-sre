import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listScenarioSummaries } from './scenarios.mjs';
import { IncidentOrchestrator } from './orchestrator.mjs';
import { exportOtelJson, exportPostmortemMarkdown } from './exporters.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const VERSION = '1.0.0';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}

async function readJsonBody(req) {
  const chunks = [];
  let totalBytes = 0;
  const MAX_BYTES = 256 * 1024;
  for await (const chunk of req) {
    totalBytes += chunk.length;
    if (totalBytes > MAX_BYTES) {
      const err = new Error('Request payload too large');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error('Invalid JSON request body');
    err.statusCode = 400;
    throw err;
  }
}

export async function createApp(options = {}) {
  const orchestrator = new IncidentOrchestrator();
  const startedAt = Date.now();

  if (options.seedInitial !== false) {
    // Seed 1 genuine, fully verified autonomous run on boot so the console opens with live data
    await orchestrator.runScenario('runaway-token-loop', {
      injectToolFault: false,
      policyStrictMode: false,
      stepDelayMs: 0,
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname;
      const method = (req.method || 'GET').toUpperCase();

      // Health check
      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          status: 'ok',
          service: 'traceguard-sre',
          version: VERSION,
          uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
          activeScenarios: listScenarioSummaries().length,
          stats: orchestrator.getStats(),
        });
      }

      // List 5 chaos scenarios
      if (method === 'GET' && pathname === '/api/scenarios') {
        return sendJson(res, 200, {
          scenarios: listScenarioSummaries(),
        });
      }

      // List incidents
      if (method === 'GET' && pathname === '/api/incidents') {
        return sendJson(res, 200, {
          incidents: orchestrator.listIncidents(),
          stats: orchestrator.getStats(),
        });
      }

      // Trigger scenario run
      if (method === 'POST' && pathname === '/api/incidents/run') {
        const body = await readJsonBody(req);
        const scenarioId = String(body.scenarioId || 'runaway-token-loop');
        const asyncStream = Boolean(body.asyncStream);
        const injectToolFault = Boolean(body.injectToolFault);
        const policyStrictMode = Boolean(body.policyStrictMode);
        const stepDelayMs =
          body.stepDelayMs !== undefined ? Math.min(1000, Math.max(0, Number(body.stepDelayMs))) : undefined;

        const incident = await orchestrator.runScenario(scenarioId, {
          asyncStream,
          injectToolFault,
          policyStrictMode,
          stepDelayMs,
        });
        return sendJson(res, asyncStream ? 202 : 200, { incident });
      }

      // Trigger custom incident telemetry payload
      if (method === 'POST' && pathname === '/api/custom-incident') {
        const body = await readJsonBody(req);
        const asyncStream = Boolean(body.asyncStream);
        const injectToolFault = Boolean(body.injectToolFault);
        const policyStrictMode = Boolean(body.policyStrictMode);
        const stepDelayMs =
          body.stepDelayMs !== undefined ? Math.min(1000, Math.max(0, Number(body.stepDelayMs))) : undefined;

        const incident = await orchestrator.runCustomIncident(body, {
          asyncStream,
          injectToolFault,
          policyStrictMode,
          stepDelayMs,
        });
        return sendJson(res, asyncStream ? 202 : 200, { incident });
      }

      // Incident-specific routes
      const incMatch = pathname.match(/^\/api\/incidents\/([^/]+)(?:\/(stream|verify-chain|export))?$/);
      if (incMatch && method === 'GET') {
        const incidentId = decodeURIComponent(incMatch[1]);
        const subRoute = incMatch[2] || '';
        const incident = orchestrator.getIncident(incidentId);
        if (!incident) {
          return sendJson(res, 404, { error: `Incident '${incidentId}' not found` });
        }

        // GET /api/incidents/:id
        if (!subRoute) {
          return sendJson(res, 200, { incident });
        }

        // GET /api/incidents/:id/verify-chain
        if (subRoute === 'verify-chain') {
          const verification = orchestrator.verifyIncidentChain(incidentId);
          return sendJson(res, 200, verification);
        }

        // GET /api/incidents/:id/export?format=otel|markdown
        if (subRoute === 'export') {
          const format = (url.searchParams.get('format') || 'otel').toLowerCase();
          if (format === 'markdown' || format === 'md') {
            const md = exportPostmortemMarkdown(incident);
            res.writeHead(200, {
              'Content-Type': 'text/markdown; charset=utf-8',
              'Content-Disposition': `attachment; filename="traceguard-${incident.id}-postmortem.md"`,
              'Cache-Control': 'no-store',
            });
            return res.end(md);
          }
          if (format === 'otel' || format === 'json') {
            const otel = exportOtelJson(incident);
            res.writeHead(200, {
              'Content-Type': 'application/json; charset=utf-8',
              'Content-Disposition': `attachment; filename="traceguard-${incident.id}-otel.json"`,
              'Cache-Control': 'no-store',
            });
            return res.end(JSON.stringify(otel, null, 2));
          }
          return sendJson(res, 400, { error: `Unsupported export format '${format}'. Use 'otel' or 'markdown'.` });
        }

        // GET /api/incidents/:id/stream (SSE live step streaming)
        if (subRoute === 'stream') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
          });

          const sendEvent = (eventName, data) => {
            if (!res.writableEnded) {
              res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
            }
          };

          // Replay any steps already recorded
          sendEvent('snapshot', {
            incidentId,
            status: incident.status,
            dagState: incident.dagState,
            steps: incident.steps,
          });

          if (incident.status !== 'RUNNING') {
            sendEvent('complete', { incidentId, incident });
            res.end();
            return;
          }

          const listener = (evt) => {
            sendEvent(evt.type, evt);
            if (evt.type === 'complete' || evt.type === 'error') {
              orchestrator.off(`incident:${incidentId}`, listener);
              if (!res.writableEnded) res.end();
            }
          };

          orchestrator.on(`incident:${incidentId}`, listener);
          req.on('close', () => {
            orchestrator.off(`incident:${incidentId}`, listener);
          });
          return;
        }
      }

      // Static frontend assets
      if (method === 'GET' || method === 'HEAD') {
        const cleanPath = pathname === '/' ? '/index.html' : pathname;
        const resolved = path.resolve(PUBLIC_DIR, `.${cleanPath}`);
        if (!resolved.startsWith(PUBLIC_DIR)) {
          return sendJson(res, 403, { error: 'Forbidden' });
        }

        try {
          const stat = await fs.stat(resolved);
          if (stat.isFile()) {
            const ext = path.extname(resolved).toLowerCase();
            const content = await fs.readFile(resolved);
            res.writeHead(200, {
              'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
              'X-Content-Type-Options': 'nosniff',
              'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
            });
            return res.end(method === 'HEAD' ? undefined : content);
          }
        } catch {
          // Fall through to 404
        }
      }

      return sendJson(res, 404, { error: 'Route not found' });
    } catch (err) {
      const status = err.statusCode || 500;
      return sendJson(res, status, { error: err.message || 'Internal server error' });
    }
  });

  return { server, orchestrator };
}

// Direct CLI entrypoint
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  const port = Number(process.env.PORT || 8080);
  const host = process.env.HOST || '0.0.0.0';
  createApp().then(({ server }) => {
    server.listen(port, host, () => {
      console.log(`TraceGuard SRE listening on http://${host}:${port}`);
    });
  });
}
