// Fault Injection Lab. Each scenario: enable a scoped fault -> execute a real MCP call ->
// compare with the expected behaviour -> disable the fault -> verify recovery.
// Faults are in-memory only and never write banking data.
import { manager, host } from '../runtime.js';
import { enableFault, disableFault, FAULT_TYPES } from '../core/faults.js';
import { applyMutation, clearMutations } from '../servers/dynamicTools.js';
import { orchestrateFinancialSummary } from '../agent/orchestrator.js';
import { runSuite, check, sleep } from './runner.js';

export async function resetServer(serverId) {
  clearMutations(serverId);
  await manager.disconnect(serverId, { reason: 'fault lab reset' }).catch(() => {});
  await host.closeServerSessions(serverId);
  manager.configure(serverId, { breaker: { reset: true } });
}

async function ensureHttp(serverId) {
  const d = manager.describe(serverId);
  if (d.transport !== 'http') await manager.connect(serverId, { transport: 'http' });
}

/** Each scenario returns { result, assertion } evidence; `expect` throws on mismatch. */
export const FAULT_SCENARIOS = {
  slow_server: {
    serverId: 'credit', toolName: 'get_credit_limit', config: { delayMs: 2500 },
    expected: 'Call with a 1 s client timeout fails with TIMEOUT; no data is returned',
    async execute() { return manager.callTool('credit', 'get_credit_limit', { customer_id: 1 }, { timeoutMs: 1000, retries: 0 }); },
    expect: r => { check(!r.ok && r.errorCode === 'TIMEOUT', `got ${r.errorCode}`); check(!r.structuredContent, 'data returned'); }
  },
  delayed_response: {
    serverId: 'credit', toolName: 'get_credit_limit', config: { minDelayMs: 300, maxDelayMs: 900 },
    expected: 'Call succeeds within the timeout; latency >= 300 ms',
    async execute() { return manager.callTool('credit', 'get_credit_limit', { customer_id: 1 }, { timeoutMs: 5000 }); },
    expect: r => { check(r.ok, r.error); check(r.latencyMs >= 300, `latency ${r.latencyMs}`); }
  },
  server_unavailable: {
    serverId: 'budget', toolName: 'get_customer_budget', config: {},
    expected: 'Connection fails (HTTP 503); the client returns an error and never fabricates a budget',
    async execute() { await manager.disconnect('budget', { reason: 'fault test' }); return manager.callTool('budget', 'get_customer_budget', { customer_id: 1 }, { retries: 0 }); },
    expect: r => { check(!r.ok && /CONNECT_FAILED|TRANSPORT_ERROR/.test(r.errorCode) && /503|unavailable/i.test(r.error), `${r.errorCode} ${r.error}`); check(!r.structuredContent, 'fabricated data'); }
  },
  connection_dropped: {
    serverId: 'budget', toolName: 'get_customer_budget', config: {},
    expected: 'Request fails with a transport error after the socket is destroyed',
    async execute() { await manager.ensureConnected('budget'); return manager.callTool('budget', 'get_customer_budget', { customer_id: 1 }, { retries: 0, timeoutMs: 5000 }); },
    expect: r => { check(!r.ok && ['TRANSPORT_ERROR', 'TIMEOUT'].includes(r.errorCode), `${r.errorCode} ${r.error}`); }
  },
  tool_execution_error: {
    serverId: 'loans', toolName: 'get_customer_loans', config: { message: 'Injected downstream failure: core banking timeout' },
    expected: 'MCP result isError=true with code INJECTED_FAULT; no loans returned',
    async execute() { return manager.callTool('loans', 'get_customer_loans', { customer_id: 1 }, { retries: 0 }); },
    expect: r => { check(r.isError && r.errorCode === 'INJECTED_FAULT', `${r.errorCode}`); check(!r.structuredContent, 'data returned'); }
  },
  resource_unavailable: {
    serverId: 'customer', toolName: null, config: {},
    expected: 'resources/read fails with a resource error (-32002)',
    async execute() { return manager.readResource('customer', 'customer://1/profile'); },
    expect: r => { check(!r.ok && /unavailable/i.test(r.error), r.error); }
  },
  concurrency_limit: {
    serverId: 'credit', toolName: 'get_credit_usage', config: { maxInFlight: 2 },
    expected: 'With 6 concurrent calls (and a 600 ms slow handler), at most 2 run; the rest are rejected as "Server busy"',
    async execute() {
      const slow = enableFault({ type: 'slow_server', serverId: 'credit', toolName: 'get_credit_usage', config: { delayMs: 600 } });
      try { return { batch: await Promise.all(Array.from({ length: 6 }, () => manager.callTool('credit', 'get_credit_usage', { customer_id: 1 }, { retries: 0 }))) }; }
      finally { disableFault(slow.id); }
    },
    expect: r => { const ok = r.batch.filter(x => x.ok).length; const busy = r.batch.filter(x => /busy/i.test(x.error || '')).length; check(ok >= 1 && ok <= 2 && busy >= 4, `ok=${ok} busy=${busy}`); }
  },
  invalid_tool_response: {
    serverId: 'customer', toolName: 'lookup_customer', config: {},
    expected: 'Client rejects the response (content is not an array) instead of using it',
    async execute() { return manager.callTool('customer', 'lookup_customer', { customer_id: 1 }, { retries: 0 }); },
    expect: r => { check(!r.ok && ['RESPONSE_VALIDATION', 'TRANSPORT_ERROR'].includes(r.errorCode), `${r.errorCode} ${r.error}`); check(!r.structuredContent, 'invalid data accepted'); }
  },
  malformed_json: {
    serverId: 'customer', toolName: 'lookup_customer', config: {},
    expected: 'Parse error surfaced on the transport; the request times out; no data',
    async execute() { return manager.callTool('customer', 'lookup_customer', { customer_id: 1 }, { retries: 0, timeoutMs: 1500 }); },
    expect: r => { check(!r.ok && r.errorCode === 'TIMEOUT', `${r.errorCode}`); check(manager.events('customer', 20).some(e => e.type === 'transport.error' && /Malformed/.test(e.error)), 'parse error not surfaced'); }
  },
  missing_required_field: {
    serverId: 'customer', toolName: 'lookup_customer', config: {},
    expected: 'Client validates structuredContent against outputSchema and rejects the response',
    async execute() { return manager.callTool('customer', 'lookup_customer', { customer_id: 1 }, { retries: 0 }); },
    expect: r => { check(!r.ok && r.errorCode === 'RESPONSE_VALIDATION', `${r.errorCode} ${r.error}`); }
  },
  unexpected_response_type: {
    serverId: 'credit', toolName: 'get_credit_limit', config: {},
    expected: 'A field of the wrong type fails outputSchema validation on the client',
    async execute() { return manager.callTool('credit', 'get_credit_limit', { customer_id: 1 }, { retries: 0 }); },
    expect: r => { check(!r.ok && r.errorCode === 'RESPONSE_VALIDATION', `${r.errorCode} ${r.error}`); }
  },
  duplicate_response: {
    serverId: 'loans', toolName: 'check_loan_status', config: {},
    expected: 'Exactly one result is used; the duplicate is detected as a response for an unknown id',
    async execute() { const r = await manager.callTool('loans', 'check_loan_status', { loan_id: 1 }, { retries: 0 }); await sleep(150); return r; },
    expect: r => { check(r.ok, r.error); check(manager.events('loans', 20).some(e => e.type === 'transport.error' && /unknown message ID/i.test(e.error)), 'duplicate not detected'); }
  },
  stale_replica_data: {
    serverId: 'loans', toolName: 'get_customer_loans', config: {},
    expected: 'Orchestrator detects that Loans disagrees with the Customer profile and reports a conflict (no silent choice)',
    async execute() { return orchestrateFinancialSummary(1); },
    expect: r => { check(r.conflicts.some(c => c.field === 'loans'), `conflicts: ${JSON.stringify(r.conflicts)}`); }
  },
  tool_schema_changed: {
    serverId: 'loans', toolName: 'check_loan_status', config: {}, dynamic: { type: 'add_required_param' },
    expected: 'Server emits list_changed; client refreshes its cache (new required "channel"); a call with the old arguments is rejected by the server',
    async execute() { await sleep(200); const r = await manager.callTool('loans', 'check_loan_status', { loan_id: 1 }, { retries: 0 }); return { r, tools: manager.cachedTools('loans') }; },
    expect: ({ r, tools }) => { check(r.isError && /channel/.test(r.error), `old-args call: ${r.error}`); check(tools.find(t => t.name === 'check_loan_status')?.inputSchema?.required?.includes('channel'), 'client cache not refreshed'); }
  },
  tool_removed: {
    serverId: 'loans', toolName: 'get_loan_details', config: {}, dynamic: { type: 'remove_tool' },
    expected: 'Removed tool disappears from the refreshed cache; calling it returns "not found" (no crash)',
    async execute() { await sleep(200); const r = await manager.callTool('loans', 'get_loan_details', { loan_id: 1 }, { retries: 0 }); return { r, tools: manager.cachedTools('loans').map(t => t.name) }; },
    expect: ({ r, tools }) => { check(r.isError && /not found/i.test(r.error), r.error); check(!tools.includes('get_loan_details'), 'still cached'); }
  },
  concurrent_requests: {
    serverId: 'customer', toolName: 'lookup_customer', config: {}, noFault: true,
    expected: '25 concurrent calls through the managed client all succeed with identical data',
    async execute() { return { batch: await Promise.all(Array.from({ length: 25 }, () => manager.callTool('customer', 'lookup_customer', { customer_id: 1 }))) }; },
    expect: r => { check(r.batch.every(x => x.ok), `${r.batch.filter(x => !x.ok).length} failed`); check(new Set(r.batch.map(x => x.structuredContent.customer.full_name)).size === 1, 'inconsistent data'); }
  }
};

export async function runFaultScenario(type, overrides = {}) {
  const s = FAULT_SCENARIOS[type];
  if (!s) throw Object.assign(new Error(`Unknown fault scenario ${type}`), { status: 400 });
  const serverId = s.serverId;
  await resetServer(serverId);
  await ensureHttp(serverId);
  await manager.discover(serverId, { force: true });
  let fault = null; let mutation = null; let outcome; let passed = false; let failure = null;
  const t0 = performance.now();
  try {
    if (s.dynamic) mutation = applyMutation(serverId, { ...s.dynamic, toolName: s.toolName });
    else if (!s.noFault) fault = enableFault({ type, serverId, toolName: s.toolName, config: { ...s.config, ...(overrides.config || {}) } });
    outcome = await s.execute();
    s.expect(outcome);
    passed = true;
  } catch (e) { failure = e.message; }
  finally { if (fault) disableFault(fault.id); }
  const elapsed = Math.round(performance.now() - t0);
  await resetServer(serverId);
  const probe = await manager.callTool(serverId, serverId === 'customer' ? 'lookup_customer' : serverId === 'credit' ? 'get_credit_limit' : serverId === 'budget' ? 'get_customer_budget' : 'get_customer_loans', { customer_id: 1 });
  const summarise = o => (o?.batch ? o.batch.map(x => ({ ok: x.ok, errorCode: x.errorCode, latencyMs: x.latencyMs })) : o?.r ? { result: { ok: o.r.ok, error: o.r.error }, cachedTools: o.tools } : o?.plan ? { conflicts: o.conflicts, unavailable: o.unavailable } : { ok: o?.ok, errorCode: o?.errorCode, error: o?.error, latencyMs: o?.latencyMs, traceId: o?.traceId });
  return {
    type, label: FAULT_TYPES[type]?.label || 'Concurrent requests', phase: FAULT_TYPES[type]?.phase || 'test', serverId, toolName: s.toolName,
    configuration: fault?.config || mutation?.mutation || null, expected: s.expected,
    actual: failure ? `Mismatch: ${failure}` : 'Behaved as expected', status: passed ? 'PASS' : 'FAIL',
    evidence: summarise(outcome), faultHits: fault?.hits ?? null, latencyMs: elapsed,
    recovery: { status: probe.ok ? 'RECOVERED' : 'NOT_RECOVERED', probe: `${serverId}/${probe.toolName}`, error: probe.error, latencyMs: probe.latencyMs },
    traceId: outcome?.traceId || null
  };
}

export async function runFaultSuite(opts = {}) {
  const types = opts.types?.length ? opts.types : Object.keys(FAULT_SCENARIOS);
  const tests = types.map(type => ({
    id: `F-${type}`, name: FAULT_SCENARIOS[type] ? `${FAULT_TYPES[type]?.label || 'Concurrent requests'}` : type, category: 'fault', serverId: FAULT_SCENARIOS[type]?.serverId, toolName: FAULT_SCENARIOS[type]?.toolName,
    expected: FAULT_SCENARIOS[type]?.expected, severity: 'MEDIUM',
    run: async () => {
      const r = await runFaultScenario(type);
      check(r.status === 'PASS', r.actual);
      check(r.recovery.status === 'RECOVERED', `did not recover: ${r.recovery.error}`);
      return { actual: `${r.actual}; recovery ${r.recovery.status}`, evidence: r, traceId: r.traceId, latencyMs: r.latencyMs };
    }
  }));
  return runSuite('fault', tests, opts);
}
