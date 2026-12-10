// Integration: runs every MCP lab suite against real MCP servers over Streamable HTTP / STDIO
// and the configured MySQL database. A suite passes only when every test's own protocol
// assertions pass. Results are stored with source "node".
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMcpTestServer, summarise } from './helpers.js';

let srv;
before(async () => { srv = await startMcpTestServer(); });
after(async () => { await srv?.stop(); });

const SUITES = [
  ['protocol', 'protocolTests.js', 'runProtocolSuite'],
  ['security', 'securityTests.js', 'runSecuritySuite'],
  ['approval', 'approvalTests.js', 'runApprovalSuite'],
  ['agent_integration', 'integrationTests.js', 'runIntegrationSuite'],
  ['dynamic_discovery', 'integrationTests.js', 'runDiscoverySuite'],
  ['contract', 'contractTests.js', 'runContractSuite'],
  ['fault', 'faultLab.js', 'runFaultSuite'],
  ['transport', 'transportTests.js', 'runTransportSuite']
];

for (const [name, file, fn] of SUITES) {
  test(`MCP suite: ${name}`, { timeout: 180000 }, async t => {
    const mod = await import(`../../src/mcp/labs/${file}`);
    const result = await mod[fn]({ source: 'node', persist: true });
    const failures = summarise(t, result);
    assert.ok(result.total > 0, 'suite executed no tests');
    assert.deepEqual(failures, [], `${failures.length} failing test(s)`);
  });
}

test('checkpointed workflow resumes without duplicating side effects', { timeout: 60000 }, async () => {
  const { startWorkflow, resumeWorkflow, sideEffectCount } = await import('../../src/mcp/labs/workflows.js');
  const w = await startWorkflow({ customerId: 1, interruptAfterStep: 2 });
  assert.equal(w.status, 'INTERRUPTED');
  const done = await resumeWorkflow(w.id);
  assert.equal(done.status, 'COMPLETED');
  assert.ok(done.log.filter(l => l.action === 'SKIPPED_FROM_CHECKPOINT').length === 2);
  const again = await resumeWorkflow(w.id);
  assert.equal(again.log[0].action, 'NO_OP');
  assert.ok(await sideEffectCount(w.id) <= 1);
});

test('load test computes percentiles from real samples', { timeout: 60000 }, async () => {
  const { runLoadTest } = await import('../../src/mcp/labs/performance.js');
  const r = await runLoadTest({ serverId: 'policy', requests: 40, concurrency: 4, persist: false });
  assert.equal(r.invocation.samples, 40);
  assert.ok(r.invocation.p95Ms > 0 && r.invocation.p99Ms === null, 'P99 must be withheld below 100 samples');
  assert.equal(r.errorCount, 0);
});
