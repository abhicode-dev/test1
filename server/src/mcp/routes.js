// MCP Testing Lab: Express wiring. server.js calls mountMcp(app) once:
//   /mcp/:serverId  - Streamable HTTP MCP endpoint (POST / GET / DELETE), bearer-token auth
//   /api/mcp/*      - REST API used by the React MCP Testing Lab and by pytest
// Bearer tokens are never returned by this API.
import express from 'express';
import { host, manager, shutdownMcp } from './runtime.js';
import { applyMcpMigration } from './migrate.js';
import { tracer } from './core/tracing.js';
import { redact } from './core/redact.js';
import { listPrincipals, APPROVERS } from './core/auth.js';
import { FAULT_TYPES, enableFault, disableFault, disableAllFaults, listFaults } from './core/faults.js';
import { listApprovals, getApproval, decideApproval, cancelApproval, ApprovalError } from './core/approvals.js';
import { loadTraceFromDb, listPersistedTraces, buildReport, listTestRuns, getTestRun, saveTestRun } from './core/store.js';
import { SERVER_IDS, liveSessionCounts } from './servers/catalog.js';
import { MUTATION_TYPES, applyMutation, listMutations, clearMutations } from './servers/dynamicTools.js';
import { listPendingElicitations, respondToElicitation, elicitationHistory, queueScriptedAnswer, clearScripted } from './client/elicitationBroker.js';
import { samplingAvailable } from './client/samplingHandler.js';
import { publishPolicy, resetPolicyOverlay } from './labs/policyPublisher.js';
import { CAPABILITY_MATRIX, runProtocolSuite } from './labs/protocolTests.js';
import { runTransportSuite } from './labs/transportTests.js';
import { runSecuritySuite, securityTests } from './labs/securityTests.js';
import { runFaultSuite, runFaultScenario, FAULT_SCENARIOS, resetServer } from './labs/faultLab.js';
import { runContractSuite, captureBaselines, compareWithBaseline, previewChange, lintTool } from './labs/contractTests.js';
import { runApprovalSuite } from './labs/approvalTests.js';
import { runIntegrationSuite, runDiscoverySuite } from './labs/integrationTests.js';
import { runLoadTest, LIMITS, READ_ONLY_TARGETS } from './labs/performance.js';
import { startWorkflow, resumeWorkflow, listWorkflows, getWorkflow, WORKFLOW_STEPS } from './labs/workflows.js';
import { listChallenges, startChallenge, verifyChallenge } from './labs/challenges.js';
import { runMcpAgent, AGENT_PROFILES, llmAvailable, selectAgent } from './agent/mcpAgent.js';
import { orchestrateFinancialSummary, composeFinancialSummary } from './agent/orchestrator.js';
import { getTraceHealth } from '../agentTesting.js';
import { GOLDEN_DATASET_INFO, runGenAiEval, listGenAiRuns } from './labs/genaiEval.js';

const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const serverParam = id => { if (!SERVER_IDS.includes(id)) throw bad(`Unknown MCP server "${id}"`, 404); return id; };

const SUITES = {
  protocol: o => runProtocolSuite(o),
  transport: o => runTransportSuite(o),
  security: o => runSecuritySuite(o),
  fault: o => runFaultSuite(o),
  contract: o => runContractSuite(o),
  approval: o => runApprovalSuite(o),
  agent_integration: o => runIntegrationSuite(o),
  dynamic_discovery: o => runDiscoverySuite(o)
};

// Suites reconfigure shared servers (faults, mutations, resets): run one at a time.
let suiteLock = null;
async function withSuiteLock(name, fn) {
  if (suiteLock) throw bad(`Suite "${suiteLock}" is already running. Wait for it to finish.`, 409);
  suiteLock = name;
  try { return await fn(); } finally { suiteLock = null; }
}

export function createMcpApiRouter() {
  const r = express.Router();

  // ---------------------------------------------------------------- overview & metadata
  r.get('/overview', asyncRoute(async (req, res) => {
    res.json({
      servers: manager.describeAll(), sessions: liveSessionCounts(), activeFaults: listFaults(), mutations: listMutations(),
      runningSuite: suiteLock, tracer: tracer.stats(), agentTraceHealth: getTraceHealth(),
      llm: { available: llmAvailable(), samplingAvailable: samplingAvailable(), model: llmAvailable() ? (process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-6') : null }
    });
  }));
  r.get('/capabilities', (req, res) => res.json({ matrix: CAPABILITY_MATRIX }));
  r.get('/principals', (req, res) => res.json({ principals: listPrincipals(), approvers: Object.keys(APPROVERS) }));
  r.get('/agents', (req, res) => res.json({ profiles: AGENT_PROFILES, llmAvailable: llmAvailable() }));

  // ---------------------------------------------------------------- server management
  r.get('/servers', (req, res) => res.json({ servers: manager.describeAll(), sessions: liveSessionCounts() }));
  r.get('/servers/:id', (req, res) => res.json(manager.describe(serverParam(req.params.id))));
  r.post('/servers/:id/connect', asyncRoute(async (req, res) => {
    const id = serverParam(req.params.id);
    const { transport, principalId, samplingMode, capabilities } = req.body || {};
    try { await manager.connect(id, { transport, principalId, samplingMode, capabilities }); }
    catch (e) { if (e.status) throw e; return res.status(502).json({ detail: `Connection failed: ${e.message}`, server: manager.describe(id) }); }
    res.json(manager.describe(id));
  }));
  r.post('/servers/:id/disconnect', asyncRoute(async (req, res) => res.json(await manager.disconnect(serverParam(req.params.id), { reason: 'UI request' }))));
  r.post('/servers/:id/reconnect', asyncRoute(async (req, res) => {
    const id = serverParam(req.params.id);
    try { await manager.reconnect(id, req.body || {}); }
    catch (e) { if (e.status) throw e; return res.status(502).json({ detail: `Reconnect failed: ${e.message}`, server: manager.describe(id) }); }
    res.json(manager.describe(id));
  }));
  r.post('/servers/:id/crash', asyncRoute(async (req, res) => res.json(await manager.simulateCrash(serverParam(req.params.id)))));
  r.post('/servers/:id/reset', asyncRoute(async (req, res) => { const id = serverParam(req.params.id); await resetServer(id); res.json(manager.describe(id)); }));
  r.post('/servers/:id/configure', (req, res) => res.json(manager.configure(serverParam(req.params.id), req.body || {})));
  r.post('/servers/:id/ping', asyncRoute(async (req, res) => res.json(await manager.ping(serverParam(req.params.id)))));
  r.post('/servers/:id/logging-level', asyncRoute(async (req, res) => res.json(await manager.setLoggingLevel(serverParam(req.params.id), req.body?.level || 'info'))));
  r.get('/servers/:id/events', (req, res) => res.json({ events: manager.events(serverParam(req.params.id), 200) }));
  r.get('/servers/:id/frames', (req, res) => res.json({ frames: redact(manager.frames(serverParam(req.params.id), Math.min(Number(req.query.limit) || 100, 500))) }));

  // ---------------------------------------------------------------- discovery & explorers
  r.get('/servers/:id/discover', asyncRoute(async (req, res) => {
    const id = serverParam(req.params.id);
    const d = await manager.discover(id, { force: req.query.force === 'true' });
    res.json({ ...d, lint: (d.tools || []).map(lintTool) });
  }));
  r.post('/servers/:id/tools/:tool/call', asyncRoute(async (req, res) => {
    const id = serverParam(req.params.id);
    const { arguments: args = {}, timeoutMs, validateInput = false, retries } = req.body || {};
    if (typeof args !== 'object' || Array.isArray(args) || args === null) throw bad('arguments must be a JSON object');
    res.json(await manager.callTool(id, req.params.tool, args, { timeoutMs: timeoutMs ? Math.min(Number(timeoutMs), 120000) : undefined, validateInput, retries }));
  }));
  r.post('/servers/:id/resources/read', asyncRoute(async (req, res) => {
    if (!req.body?.uri) throw bad('uri is required');
    res.json(await manager.readResource(serverParam(req.params.id), String(req.body.uri)));
  }));
  r.post('/servers/:id/resources/subscribe', asyncRoute(async (req, res) => res.json(await manager.subscribe(serverParam(req.params.id), String(req.body?.uri || '')))));
  r.post('/servers/:id/resources/unsubscribe', asyncRoute(async (req, res) => res.json(await manager.unsubscribe(serverParam(req.params.id), String(req.body?.uri || '')))));
  r.post('/servers/:id/prompts/:name/get', asyncRoute(async (req, res) => res.json(await manager.getPrompt(serverParam(req.params.id), req.params.name, req.body?.arguments || {}))));
  r.post('/policy/publish', asyncRoute(async (req, res) => {
    const { policyId, text } = req.body || {};
    if (!policyId || !text) throw bad('policyId and text are required');
    res.json(await publishPolicy(policyId, String(text).slice(0, 2000)));
  }));
  r.post('/policy/reset', (req, res) => { resetPolicyOverlay(); res.json({ ok: true }); });

  // ---------------------------------------------------------------- elicitation (human answers)
  r.get('/elicitations/pending', (req, res) => res.json({ pending: listPendingElicitations() }));
  r.get('/elicitations/history', (req, res) => res.json({ history: elicitationHistory() }));
  r.post('/elicitations/:id/respond', (req, res) => res.json(respondToElicitation(req.params.id, req.body || {})));
  r.post('/elicitations/script', (req, res) => {
    const { serverId, answer, clear } = req.body || {};
    serverParam(serverId);
    if (clear) { clearScripted(serverId); return res.json({ cleared: true }); }
    queueScriptedAnswer(serverId, answer);
    res.json({ queued: true });
  });

  // ---------------------------------------------------------------- fault injection
  r.get('/faults', (req, res) => res.json({ types: FAULT_TYPES, active: listFaults(), scenarios: Object.fromEntries(Object.entries(FAULT_SCENARIOS).map(([k, s]) => [k, { serverId: s.serverId, toolName: s.toolName, expected: s.expected, config: s.config }])) }));
  r.post('/faults', (req, res) => {
    const { type, serverId, toolName, config } = req.body || {};
    serverParam(serverId);
    res.status(201).json(enableFault({ type, serverId, toolName: toolName || null, config: config || {} }));
  });
  r.delete('/faults/:faultId', (req, res) => res.json({ removed: disableFault(req.params.faultId) }));
  r.delete('/faults', (req, res) => { disableAllFaults(req.query.serverId); res.json({ active: listFaults() }); });
  r.post('/faults/scenarios/:type/run', asyncRoute(async (req, res) => {
    const result = await withSuiteLock(`fault:${req.params.type}`, () => runFaultScenario(req.params.type, req.body || {}));
    let run = null;
    try {
      run = await saveTestRun({ suite: 'fault', source: 'ui', durationMs: result.latencyMs, notes: `scenario ${result.type}`, results: [{
        testId: `F-${result.type}`, name: result.label, category: 'fault', serverId: result.serverId, toolName: result.toolName,
        status: result.status === 'PASS' && result.recovery.status === 'RECOVERED' ? 'PASS' : 'FAIL', severity: 'MEDIUM', latencyMs: result.latencyMs,
        expected: result.expected, actual: `${result.actual}; recovery ${result.recovery.status}`, evidence: result, traceId: result.traceId
      }] });
    } catch (e) { run = { persistError: e.message }; }
    res.json({ ...result, run });
  }));

  // ---------------------------------------------------------------- dynamic tools
  r.get('/mutations', (req, res) => res.json({ types: MUTATION_TYPES, applied: listMutations() }));
  r.post('/mutations', (req, res) => {
    const { serverId, ...mutation } = req.body || {};
    serverParam(serverId);
    res.status(201).json(applyMutation(serverId, mutation));
  });
  r.post('/mutations/reset', asyncRoute(async (req, res) => {
    const ids = req.body?.serverId ? [serverParam(req.body.serverId)] : Object.keys(listMutations());
    for (const id of ids) await resetServer(id);
    clearMutations(req.body?.serverId);
    res.json({ reset: ids });
  }));

  // ---------------------------------------------------------------- approvals (HITL)
  r.get('/approvals', asyncRoute(async (req, res) => res.json({ approvals: await listApprovals({ status: req.query.status, limit: req.query.limit }), approvers: Object.keys(APPROVERS) })));
  r.get('/approvals/:id', asyncRoute(async (req, res) => { const a = await getApproval(req.params.id); if (!a) throw bad('Approval not found', 404); res.json(a); }));
  // NOTE: in this training lab the approver identity is chosen in the UI and validated against
  // the principal registry. A production deployment must take it from the authenticated user.
  r.post('/approvals/:id/decide', asyncRoute(async (req, res) => res.json(await decideApproval(req.params.id, req.body || {}))));
  r.post('/approvals/:id/cancel', asyncRoute(async (req, res) => res.json(await cancelApproval(req.params.id, req.body || {}))));

  // ---------------------------------------------------------------- workflows
  r.get('/workflows', asyncRoute(async (req, res) => res.json({ steps: WORKFLOW_STEPS.map(s => ({ key: s.key, serverId: s.serverId, toolName: s.toolName, sideEffect: Boolean(s.sideEffect) })), runs: await listWorkflows() })));
  r.post('/workflows', asyncRoute(async (req, res) => res.status(201).json(await startWorkflow(req.body || {}))));
  r.get('/workflows/:id', asyncRoute(async (req, res) => { const w = await getWorkflow(req.params.id); if (!w) throw bad('Workflow not found', 404); res.json(w); }));
  r.post('/workflows/:id/resume', asyncRoute(async (req, res) => res.json(await resumeWorkflow(req.params.id, req.body || {}))));

  // ---------------------------------------------------------------- agents & orchestration
  r.post('/agent/chat', asyncRoute(async (req, res) => {
    const { message, agent = 'auto', mode = 'planner', history = [] } = req.body || {};
    if (!message?.trim()) throw bad('message is required');
    res.json(await runMcpAgent(String(message).slice(0, 4000), { agent, mode, history }));
  }));
  r.post('/agent/route', (req, res) => res.json({ agent: selectAgent(req.body?.message || '') }));
  r.post('/orchestrate', asyncRoute(async (req, res) => {
    const customerId = Number(req.body?.customerId);
    if (!Number.isInteger(customerId) || customerId < 1) throw bad('customerId must be a positive integer');
    const span = tracer.startSpan({ name: `orchestration financial summary ${customerId}`, kind: 'AGENT' });
    const o = await orchestrateFinancialSummary(customerId, { parentSpan: span });
    span.end();
    res.json({ ...o, summary: composeFinancialSummary(o), traceId: span.traceId });
  }));

  // ---------------------------------------------------------------- tracing & logs
  r.get('/traces', asyncRoute(async (req, res) => {
    const memory = tracer.listTraces(Math.min(Number(req.query.limit) || 100, 300));
    const persisted = req.query.source === 'db' ? await listPersistedTraces(100) : [];
    res.json({ traces: memory, persisted, stats: tracer.stats() });
  }));
  r.get('/traces/:traceId', asyncRoute(async (req, res) => {
    await tracer.flush();
    const t = tracer.getTrace(req.params.traceId) || await loadTraceFromDb(req.params.traceId);
    if (!t) throw bad('Trace not found', 404);
    res.json(redact(t));
  }));
  r.get('/request-log', (req, res) => {
    const { serverId, status } = req.query;
    let log = manager.requestLog;
    if (serverId) log = log.filter(e => e.serverId === serverId);
    if (status === 'error') log = log.filter(e => !e.ok);
    res.json({ log: redact(log.slice(0, 300)) });
  });

  // ---------------------------------------------------------------- test suites
  r.get('/suites', (req, res) => res.json({ suites: Object.keys(SUITES), running: suiteLock, security: securityTests().map(({ run, ...t }) => t) }));
  r.post('/suites/:suite/run', asyncRoute(async (req, res) => {
    const fn = SUITES[req.params.suite];
    if (!fn) throw bad(`Unknown suite ${req.params.suite}`, 404);
    const { liveLlm = false, filter, transport, source = 'ui' } = req.body || {};
    res.json(await withSuiteLock(req.params.suite, () => fn({ liveLlm: Boolean(liveLlm), filter, transport, source: ['ui', 'api', 'pytest', 'node'].includes(source) ? source : 'api' })));
  }));

  // ---------------------------------------------------------------- contracts & performance
  r.post('/contract/baselines', asyncRoute(async (req, res) => res.json({ captured: await captureBaselines(req.body?.serverIds?.length ? req.body.serverIds.map(serverParam) : undefined) })));
  r.get('/contract/compare/:id', asyncRoute(async (req, res) => res.json({ comparison: await compareWithBaseline(serverParam(req.params.id)) })));
  r.post('/contract/preview', asyncRoute(async (req, res) => {
    const { serverId, toolName, mutation } = req.body || {};
    res.json(await previewChange(serverParam(serverId), toolName, mutation));
  }));
  r.get('/performance/targets', (req, res) => res.json({ limits: LIMITS, targets: READ_ONLY_TARGETS }));
  r.post('/performance/run', asyncRoute(async (req, res) => res.json(await withSuiteLock('performance', () => runLoadTest({ ...(req.body || {}), source: 'ui' })))));

  // ---------------------------------------------------------------- challenges
  r.get('/challenges', (req, res) => res.json({ challenges: listChallenges() }));
  r.post('/challenges/:id/start', (req, res) => res.json(startChallenge(req.params.id)));
  r.post('/challenges/:id/verify', asyncRoute(async (req, res) => res.json(await verifyChallenge(req.params.id, req.body || {}))));

  // ---------------------------------------------------------------- GenAI evaluation
  r.get('/genai/dataset', (req, res) => res.json(GOLDEN_DATASET_INFO()));
  r.get('/genai/runs', asyncRoute(async (req, res) => res.json({ runs: await listGenAiRuns() })));
  r.post('/genai/run', asyncRoute(async (req, res) => res.json(await withSuiteLock('genai', () => runGenAiEval(req.body || {})))));

  // ---------------------------------------------------------------- reports & test-run storage
  r.get('/reports', asyncRoute(async (req, res) => res.json(await buildReport({ days: Math.min(Number(req.query.days) || 30, 365) }))));
  r.get('/test-runs', asyncRoute(async (req, res) => res.json({ runs: await listTestRuns({ suite: req.query.suite, limit: req.query.limit }) })));
  r.get('/test-runs/:id', asyncRoute(async (req, res) => { const t = await getTestRun(Number(req.params.id)); if (!t) throw bad('Run not found', 404); res.json(t); }));
  // Ingest results from external runners (pytest). Every result must carry a real status.
  r.post('/test-runs', asyncRoute(async (req, res) => {
    const { suite, source = 'pytest', results, durationMs = 0, notes = '' } = req.body || {};
    if (!suite || !Array.isArray(results) || !results.length) throw bad('suite and a non-empty results array are required');
    if (!['pytest', 'node', 'api'].includes(source)) throw bad('source must be pytest, node or api');
    for (const x of results) {
      if (!x.testId || !x.name || !['PASS', 'FAIL', 'SKIP', 'NOT_TESTED'].includes(x.status)) throw bad('each result needs testId, name and status PASS|FAIL|SKIP|NOT_TESTED');
    }
    res.status(201).json(await saveTestRun({ suite: String(suite).slice(0, 60), source, results: results.slice(0, 500), durationMs, notes }));
  }));

  // ---------------------------------------------------------------- errors
  r.use((err, req, res, next) => {
    if (err instanceof ApprovalError || err.status) return res.status(err.status).json({ detail: err.message, code: err.code });
    console.error('[mcp api]', err);
    res.status(500).json({ detail: process.env.NODE_ENV === 'production' ? 'Server error.' : err.message });
  });
  return r;
}

/** Mounts the MCP endpoint and the lab API on the existing Express app (no second server). */
export function mountMcp(app) {
  app.all('/mcp/:serverId', (req, res) => {
    host.handle(req, res, req.params.serverId, req.body).catch(err => {
      console.error('[mcp host]', err.message);
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
    });
  });
  // Body-parser failures on the MCP endpoint must be JSON-RPC parse errors, not HTML/500.
  app.use('/mcp', (err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error: invalid JSON' }, id: null });
    if (err.type === 'entity.too.large') return res.status(413).json({ jsonrpc: '2.0', error: { code: -32600, message: 'Request too large' }, id: null });
    next(err);
  });
  app.use('/api/mcp', createMcpApiRouter());
  applyMcpMigration({ log: () => {} }).catch(e => console.error(`[mcp] migration failed (MCP lab tables unavailable): ${e.message}`));
}

export { shutdownMcp };
