// Controlled MCP performance/load testing with safety limits.
// Measures connection, discovery and invocation latency on a dedicated client session
// (so the UI's managed connections and circuit breakers are not affected).
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { openHttpClient } from './testClients.js';
import { percentile, saveTestRun } from '../core/store.js';
import { round } from './runner.js';
import { SERVER_IDS } from '../servers/catalog.js';

export const LIMITS = Object.freeze({ maxRequests: 500, maxConcurrency: 20, maxSlaMs: 30000 });
const READ_ONLY_TARGETS = {
  customer: ['lookup_customer', { customer_id: 1 }], loans: ['get_customer_loans', { customer_id: 1 }], credit: ['get_credit_usage', { customer_id: 1 }],
  interest_fees: ['list_customer_treatment_accounts', { customer_id: 1 }], budget: ['get_customer_budget', { customer_id: 1 }], policy: ['search_banking_policy', { query: 'loan approval' }],
  payments: ['get_payment_history', { customer_id: 1, limit: 5 }], fraud: ['get_suspicious_activity', { customer_id: 1 }], compliance: ['get_compliance_policy', { topic: 'kyc' }]
};

function stats(samples) {
  const s = [...samples].sort((a, b) => a - b);
  const n = s.length;
  return {
    samples: n, minMs: n ? round(s[0]) : null, maxMs: n ? round(s[n - 1]) : null,
    avgMs: n ? round(s.reduce((a, b) => a + b, 0) / n) : null, p50Ms: n ? round(percentile(s, 50)) : null,
    p95Ms: n >= 20 ? round(percentile(s, 95)) : null, p99Ms: n >= 100 ? round(percentile(s, 99)) : null,
    note: n < 20 ? 'P95 needs >= 20 samples' : n < 100 ? 'P99 needs >= 100 samples' : null
  };
}

export async function runLoadTest({ serverId = 'customer', toolName, args, requests = 50, concurrency = 5, slaP95Ms = 1000, maxErrorRatePct = 1, persist = true, source = 'ui' } = {}) {
  if (!SERVER_IDS.includes(serverId)) throw Object.assign(new Error('Unknown server'), { status: 400 });
  const [defTool, defArgs] = READ_ONLY_TARGETS[serverId];
  const tool = toolName || defTool; const toolArgs = args || defArgs;
  if (tool.startsWith('request_')) throw Object.assign(new Error('Load tests are limited to read-only tools.'), { status: 400 });
  const n = Math.max(1, Math.min(Number(requests) || 1, LIMITS.maxRequests));
  const c = Math.max(1, Math.min(Number(concurrency) || 1, LIMITS.maxConcurrency, n));
  const sla = Math.max(1, Math.min(Number(slaP95Ms) || 1000, LIMITS.maxSlaMs));

  const t0 = performance.now();
  const client = await openHttpClient(serverId, { principal: 'lab_admin' });
  const connectMs = round(performance.now() - t0);
  const d0 = performance.now();
  const { tools } = await client.client.listTools();
  const discoveryMs = round(performance.now() - d0);
  if (!tools.some(t => t.name === tool)) { await client.close(); throw Object.assign(new Error(`Tool ${tool} not found on ${serverId}`), { status: 400 }); }

  const latencies = []; const errors = []; let next = 0; let maxInFlight = 0; let inFlight = 0;
  const wall0 = performance.now();
  async function worker() {
    while (next < n) {
      next++;
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
      const s = performance.now();
      try {
        const r = await client.client.callTool({ name: tool, arguments: toolArgs }, CallToolResultSchema, { timeout: 15000 });
        if (r.isError) errors.push(r.content?.[0]?.text?.slice(0, 120) || 'isError');
      } catch (e) { errors.push(e.message.slice(0, 120)); }
      latencies.push(performance.now() - s);
      inFlight--;
    }
  }
  await Promise.all(Array.from({ length: c }, worker));
  const wallMs = performance.now() - wall0;
  await client.close();

  const invocation = stats(latencies);
  const errorRatePct = round((errors.length / n) * 100);
  const result = {
    serverId, toolName: tool, arguments: toolArgs, requests: n, concurrency: c, limits: LIMITS,
    connectionLatencyMs: connectMs, discoveryLatencyMs: discoveryMs, invocation,
    errorCount: errors.length, errorRatePct, sampleErrors: [...new Set(errors)].slice(0, 5),
    throughputRps: round(n / (wallMs / 1000)), wallTimeMs: round(wallMs), maxObservedInFlight: maxInFlight,
    thresholds: { slaP95Ms: sla, maxErrorRatePct },
    histogram: buildHistogram(latencies)
  };
  const p95 = invocation.p95Ms ?? invocation.maxMs;
  const pass = errorRatePct <= maxErrorRatePct && p95 <= sla;
  result.status = pass ? 'PASS' : 'FAIL';
  result.verdict = `${pass ? 'PASS' : 'FAIL'}: error rate ${errorRatePct}% (limit ${maxErrorRatePct}%), ${invocation.p95Ms !== null ? 'P95' : 'max'} ${p95} ms (SLA ${sla} ms)`;
  if (persist) {
    try {
      result.run = await saveTestRun({ suite: 'performance', source, durationMs: wallMs, notes: `${serverId}/${tool} n=${n} c=${c}`, results: [{
        testId: `PERF-${serverId}-${tool}`, name: `Load ${serverId}/${tool} (${n} req, concurrency ${c})`, category: 'performance', serverId, toolName: tool,
        status: result.status, severity: 'MEDIUM', latencyMs: invocation.avgMs, expected: `P95 <= ${sla} ms and error rate <= ${maxErrorRatePct}%`, actual: result.verdict, evidence: result
      }] });
    } catch (e) { result.persistError = e.message; }
  }
  return result;
}

function buildHistogram(latencies) {
  if (!latencies.length) return [];
  const edges = [5, 10, 20, 50, 100, 200, 500, 1000, 2000, Infinity];
  return edges.map((edge, i) => ({ le: edge === Infinity ? '>2000' : `<=${edge}`, count: latencies.filter(l => l <= edge && (i === 0 || l > edges[i - 1])).length }));
}

export { READ_ONLY_TARGETS };
