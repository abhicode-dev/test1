// MCP transport tests: STDIO (real child processes) and Streamable HTTP (a standalone fixture
// child process that can be stopped/restarted, plus the in-process host for injected faults).
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { runSuite, check, sleep } from './runner.js';
import { openHttpClient } from './testClients.js';
import { enableFault, disableFault } from '../core/faults.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.resolve(here, '../../..');
const STDIO_ENTRY = path.resolve(here, '../host/stdioServer.js');
const FIXTURE_ENTRY = path.resolve(here, '../host/fixtureHttpHost.js');
const FIXTURE_PORT = Number(process.env.MCP_FIXTURE_PORT || 3101);
const text = r => r?.content?.[0]?.text || '';

function isAlive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }

async function waitFor(fn, timeoutMs = 5000, stepMs = 50) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) { if (await fn()) return true; await sleep(stepMs); }
  return false;
}

// ----------------------------------------------------------------------------- STDIO helpers

async function openStdio(serverId, { env = {}, command = process.execPath, timeoutMs = 15000 } = {}) {
  const errors = [];
  const transport = new StdioClientTransport({
    command, args: [STDIO_ENTRY, serverId], cwd: SERVER_DIR, stderr: 'pipe',
    env: { ...getDefaultEnvironment(), MCP_STDIO_PRINCIPAL: 'lab_admin', ...env }
  });
  const client = new Client({ name: 'stdio-transport-test', version: '1.0.0' });
  client.onerror = e => errors.push(e.message);
  await client.connect(transport, { timeout: timeoutMs });
  return { client, transport, errors, pid: transport.pid, async close() { try { await client.close(); } catch { /* ignore */ } } };
}

// ----------------------------------------------------------------------------- HTTP fixture helpers

export async function startFixture({ mode = 'normal', port = FIXTURE_PORT } = {}) {
  const token = `fx_${randomBytes(18).toString('hex')}`;
  const proc = spawn(process.execPath, [FIXTURE_ENTRY], { cwd: SERVER_DIR, env: { ...process.env, MCP_FIXTURE_PORT: String(port), MCP_FIXTURE_TOKEN: token, MCP_FIXTURE_MODE: mode }, stdio: ['ignore', 'ignore', 'pipe'] });
  let ready = false; let log = '';
  proc.stderr.on('data', d => { log += d; if (String(d).includes('[fixture]')) ready = true; });
  const ok = await waitFor(() => ready || proc.exitCode !== null, 10000);
  if (!ok || !ready) { proc.kill(); throw new Error(`fixture did not start: ${log.slice(-300)}`); }
  return {
    proc, port, token, pid: proc.pid, url: id => `http://127.0.0.1:${port}/mcp/${id}`,
    async stop(signal = 'SIGTERM') { if (proc.exitCode === null) { proc.kill(signal); await waitFor(() => proc.exitCode !== null || proc.signalCode !== null, 5000); } }
  };
}

async function openFixtureClient(fx, serverId, { token = fx.token, timeoutMs = 8000 } = {}) {
  const errors = [];
  const transport = new StreamableHTTPClientTransport(new URL(fx.url(serverId)), { requestInit: { headers: { Authorization: `Bearer ${token}` } }, reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 100, maxReconnectionDelay: 100, reconnectionDelayGrowFactor: 1 } });
  const client = new Client({ name: 'http-transport-test', version: '1.0.0' });
  client.onerror = e => errors.push(e.message);
  await client.connect(transport, { timeout: timeoutMs });
  return { client, transport, errors, async close() { try { await transport.terminateSession(); } catch { /* ignore */ } try { await client.close(); } catch { /* ignore */ } } };
}

async function withFixture(opts, fn) {
  const fx = await startFixture(opts);
  try { return await fn(fx); } finally { await fx.stop(); }
}

// ----------------------------------------------------------------------------- tests

export function transportTests() {
  const S = (id, name, expected, run, extra = {}) => ({ id, name, expected, run, category: 'transport', serverId: extra.serverId || 'customer', ...extra, transport: 'stdio' });
  const H = (id, name, expected, run, extra = {}) => ({ id, name, expected, run, category: 'transport', serverId: extra.serverId || 'customer', ...extra, transport: 'http' });

  const stdio = [
    S('TS01', 'STDIO: connection establishment', 'Child process spawns, initialize succeeds, tools/list works', async () => {
      const c = await openStdio('customer');
      try {
        const { tools } = await c.client.listTools();
        check(c.pid && isAlive(c.pid), 'child not alive');
        check(tools.length >= 3, 'tools missing');
        return { actual: `pid ${c.pid}; ${tools.length} tools; server ${c.client.getServerVersion().name}` };
      } finally { await c.close(); }
    }),
    S('TS02', 'STDIO: stdout is not polluted by console logs', 'With the stdout guard, no parse errors; with the guard disabled, the app\'s console.log corrupts the stream and the client reports parse errors', async () => {
      const guarded = await openStdio('customer');
      await guarded.client.callTool({ name: 'lookup_customer', arguments: { customer_id: 1 } });
      const guardedErrors = guarded.errors.length; await guarded.close();
      let pollutedErrors = 0; let pollutedNote = '';
      try {
        const polluted = await openStdio('customer', { env: { MCP_STDIO_DISABLE_GUARD: '1' }, timeoutMs: 8000 });
        await sleep(200); pollutedErrors = polluted.errors.length; pollutedNote = polluted.errors[0] || ''; await polluted.close();
      } catch (e) { pollutedErrors = 1; pollutedNote = `connect failed: ${e.message}`; }
      check(guardedErrors === 0, `guarded stream had ${guardedErrors} errors`);
      check(pollutedErrors >= 1, 'pollution was not detected (expected parse error from console.log on stdout)');
      return { actual: `guard on: 0 errors; guard off: ${pollutedErrors} error(s) e.g. "${pollutedNote.slice(0, 100)}"` };
    }),
    S('TS03', 'STDIO: invalid connection (bad command)', 'Spawning a non-existent executable fails fast with a clear error', async () => {
      let err = null;
      try { await openStdio('customer', { command: path.join(SERVER_DIR, 'no-such-node-binary.exe'), timeoutMs: 5000 }); } catch (e) { err = e; }
      check(err, 'connect unexpectedly succeeded');
      return { actual: err.message.slice(0, 160) };
    }),
    S('TS04', 'STDIO: server unavailable (process exits at start)', 'Unknown server id -> child exits with code 2 -> connect fails, no hang', async () => {
      let err = null; const t0 = Date.now();
      try {
        const transport = new StdioClientTransport({ command: process.execPath, args: [STDIO_ENTRY, 'no_such_server'], cwd: SERVER_DIR, stderr: 'pipe' });
        const client = new Client({ name: 't', version: '1' });
        await client.connect(transport, { timeout: 5000 });
      } catch (e) { err = e; }
      check(err, 'connect unexpectedly succeeded');
      check(Date.now() - t0 < 6000, 'took too long');
      return { actual: `failed in ${Date.now() - t0} ms: ${err.message.slice(0, 120)}` };
    }),
    S('TS05', 'STDIO: unexpected disconnection (crash mid-call)', 'Server exits before responding; the pending call rejects and onclose fires', async () => {
      const c = await openStdio('customer', { env: { MCP_STDIO_FAULT: 'crash_on_call' } });
      let closed = false; c.client.onclose = () => { closed = true; };
      let err = null;
      try { await c.client.callTool({ name: 'lookup_customer', arguments: { customer_id: 1 } }, CallToolResultSchema, { timeout: 8000 }); } catch (e) { err = e; }
      await waitFor(() => closed, 3000);
      check(err, 'call did not fail');
      check(closed, 'onclose not fired');
      check(!isAlive(c.pid), 'process still alive');
      return { actual: `call rejected ("${err.message.slice(0, 80)}"); onclose fired; pid ${c.pid} gone` };
    }),
    S('TS06', 'STDIO: reconnection / server restart', 'After killing the server, a new spawn (new pid) serves requests', async () => {
      const a = await openStdio('credit');
      const pidA = a.pid; process.kill(pidA, 'SIGKILL');
      await waitFor(() => !isAlive(pidA), 3000);
      await a.close();
      const b = await openStdio('credit');
      try {
        const r = await b.client.callTool({ name: 'get_credit_limit', arguments: { customer_id: 1 } });
        check(!r.isError && b.pid !== pidA, text(r));
        return { actual: `old pid ${pidA} killed; new pid ${b.pid} answered` };
      } finally { await b.close(); }
    }, { serverId: 'credit' }),
    S('TS07', 'STDIO: timeout', 'A slow-starting server exceeds a 1.5 s connect timeout; a slow tool exceeds a 500 ms request timeout', async () => {
      let connectErr = null;
      try { const c = await openStdio('customer', { env: { MCP_STDIO_FAULT: 'slow_start' }, timeoutMs: 1500 }); await c.close(); } catch (e) { connectErr = e; }
      const c = await openStdio('compliance');
      let callErr = null;
      try { await c.client.callTool({ name: 'generate_compliance_report', arguments: { steps: 3, step_delay_ms: 1000 } }, CallToolResultSchema, { timeout: 500 }); } catch (e) { callErr = e; }
      await c.close();
      check(connectErr && /timed out|timeout/i.test(connectErr.message), `connect: ${connectErr?.message}`);
      check(callErr && callErr.code === -32001, `call: ${callErr?.message}`);
      return { actual: `connect: ${connectErr.message.slice(0, 70)} | call: ${callErr.message.slice(0, 70)}` };
    }, { serverId: 'compliance' }),
    S('TS08', 'STDIO: request/response + concurrency', '12 concurrent calls over one STDIO pipe all return correct data', async () => {
      const c = await openStdio('loans');
      try {
        const rs = await Promise.all(Array.from({ length: 12 }, (_, i) => c.client.callTool({ name: i % 2 ? 'get_customer_loans' : 'check_loan_status', arguments: i % 2 ? { customer_id: 1 } : { loan_id: 1 } })));
        check(rs.every(r => !r.isError), rs.find(r => r.isError) ? text(rs.find(r => r.isError)) : '');
        return { actual: `12/12 ok; loans for customer 1: ${rs[1].structuredContent.count}` };
      } finally { await c.close(); }
    }, { serverId: 'loans' }),
    S('TS09', 'STDIO: malformed response', 'Server writes invalid JSON instead of a result: client reports a parse error, the request times out, the stream keeps working', async () => {
      const c = await openStdio('customer', { env: { MCP_STDIO_FAULT: 'malformed_json' } });
      try {
        let err = null;
        try { await c.client.callTool({ name: 'lookup_customer', arguments: { customer_id: 1 } }, CallToolResultSchema, { timeout: 1500 }); } catch (e) { err = e; }
        const next = await c.client.callTool({ name: 'lookup_customer', arguments: { customer_id: 1 } });
        check(err && err.code === -32001, `first call: ${err?.message}`);
        check(c.errors.some(e => /JSON|parse|Unexpected/i.test(e)), `no parse error surfaced: ${c.errors.join(' | ')}`);
        check(!next.isError, 'stream did not recover');
        return { actual: `parse error: "${c.errors[0].slice(0, 80)}"; first call timed out; next call OK` };
      } finally { await c.close(); }
    }),
    S('TS10', 'STDIO: connection cleanup', 'client.close() ends the child process (no orphan)', async () => {
      const c = await openStdio('budget');
      const pid = c.pid; await c.close();
      const gone = await waitFor(() => !isAlive(pid), 5000);
      check(gone, `pid ${pid} still alive`);
      return { actual: `pid ${pid} exited after close` };
    }, { serverId: 'budget' }),
    S('TS11', 'STDIO: cancellation', 'Aborting a long call rejects promptly; process stays healthy', async () => {
      const c = await openStdio('compliance');
      try {
        const ac = new AbortController(); setTimeout(() => ac.abort('cancel'), 300); const t0 = Date.now(); let err = null;
        try { await c.client.callTool({ name: 'generate_compliance_report', arguments: { steps: 10, step_delay_ms: 400 } }, CallToolResultSchema, { signal: ac.signal }); } catch (e) { err = e; }
        const r = await c.client.callTool({ name: 'get_compliance_policy', arguments: { topic: 'aml' } });
        check(err && Date.now() - t0 < 2000, `cancel: ${err?.message}`);
        check(!r.isError, 'unhealthy after cancel');
        return { actual: `cancelled in ${Date.now() - t0} ms; next call OK` };
      } finally { await c.close(); }
    }, { serverId: 'compliance' })
  ];

  const http = [
    H('TH01', 'HTTP: connection establishment', 'Fixture server accepts initialize; Mcp-Session-Id issued', () => withFixture({}, async fx => {
      const c = await openFixtureClient(fx, 'customer');
      try {
        const r = await c.client.callTool({ name: 'lookup_customer', arguments: { customer_id: 1 } });
        check(c.transport.sessionId && !r.isError, 'no session or call failed');
        return { actual: `session ${c.transport.sessionId.slice(0, 8)}; protocol ${c.transport.protocolVersion}; fixture pid ${fx.pid}` };
      } finally { await c.close(); }
    })),
    H('TH02', 'HTTP: invalid connection (wrong port)', 'Connecting to a closed port fails with a connection error', async () => {
      let err = null;
      try { await openFixtureClient({ url: id => `http://127.0.0.1:3199${9}/mcp/${id}`, token: 'x'.repeat(20) }, 'customer', { timeoutMs: 4000 }); } catch (e) { err = e; }
      check(err, 'unexpectedly connected');
      return { actual: err.message.slice(0, 140) };
    }),
    H('TH03', 'HTTP: invalid authentication', 'Wrong bearer token -> HTTP 401 before any MCP processing', () => withFixture({}, async fx => {
      let err = null;
      try { await openFixtureClient(fx, 'customer', { token: 'wrong-token-wrong-token' }); } catch (e) { err = e; }
      check(err && /401|Authentication/i.test(err.message), `got ${err?.message}`);
      return { actual: err.message.slice(0, 140) };
    })),
    H('TH04', 'HTTP: server unavailable (in-process 503 fault)', 'Injected server_unavailable -> initialize fails with 503; disabling the fault restores service', async () => {
      const f = enableFault({ type: 'server_unavailable', serverId: 'budget' });
      let err = null;
      try { const c = await openHttpClient('budget'); await c.close(); } catch (e) { err = e; } finally { disableFault(f.id); }
      const ok = await openHttpClient('budget'); await ok.close();
      check(err && /503|unavailable/i.test(err.message), `got ${err?.message}`);
      return { actual: `with fault: ${err.message.slice(0, 90)}; after disabling: connected` };
    }, { serverId: 'budget' }),
    H('TH05', 'HTTP: unexpected disconnection (server killed mid-session)', 'After the fixture is killed, the next call fails with a connection error', () => withFixture({}, async fx => {
      const c = await openFixtureClient(fx, 'credit');
      await fx.stop('SIGKILL');
      let err = null;
      try { await c.client.callTool({ name: 'get_credit_limit', arguments: { customer_id: 1 } }, CallToolResultSchema, { timeout: 4000 }); } catch (e) { err = e; }
      try { await c.client.close(); } catch { /* ignore */ }
      check(err, 'call unexpectedly succeeded');
      return { actual: err.message.slice(0, 140) };
    }), { serverId: 'credit' }),
    H('TH06', 'HTTP: server restart + reconnection', 'After restart the old session id is unknown (404); a fresh client reconnects', async () => {
      const fx1 = await startFixture({});
      const c = await openFixtureClient(fx1, 'credit');
      const oldSid = c.transport.sessionId;
      await fx1.stop();
      const fx2 = await startFixture({});
      try {
        let err = null;
        try { await c.client.callTool({ name: 'get_credit_limit', arguments: { customer_id: 1 } }, CallToolResultSchema, { timeout: 4000 }); } catch (e) { err = e; }
        try { await c.client.close(); } catch { /* ignore */ }
        const fresh = await openFixtureClient(fx2, 'credit');
        const r = await fresh.client.callTool({ name: 'get_credit_limit', arguments: { customer_id: 1 } });
        const newSid = fresh.transport.sessionId; await fresh.close();
        check(err, 'stale session call unexpectedly worked');
        check(!r.isError && newSid !== oldSid, 'reconnect failed');
        return { actual: `old session rejected: "${err.message.slice(0, 70)}"; new session ${newSid.slice(0, 8)} OK (fixture pid ${fx1.pid} -> ${fx2.pid})` };
      } finally { await fx2.stop(); }
    }, { serverId: 'credit' }),
    H('TH07', 'HTTP: request timeout', 'Slow tool (3 x 1 s) with a 600 ms timeout rejects with -32001', async () => {
      const c = await openHttpClient('compliance');
      try {
        let err = null;
        try { await c.client.callTool({ name: 'generate_compliance_report', arguments: { steps: 3, step_delay_ms: 1000 } }, CallToolResultSchema, { timeout: 600 }); } catch (e) { err = e; }
        check(err?.code === -32001, `got ${err?.code} ${err?.message}`);
        return { actual: err.message };
      } finally { await c.close(); }
    }, { serverId: 'compliance' }),
    H('TH08', 'HTTP: concurrent requests', '15 concurrent calls over one session all succeed', () => withFixture({}, async fx => {
      const c = await openFixtureClient(fx, 'payments');
      try {
        const rs = await Promise.all(Array.from({ length: 15 }, () => c.client.callTool({ name: 'get_payment_history', arguments: { customer_id: 1, limit: 5 } })));
        check(rs.every(r => !r.isError && r.structuredContent.count >= 1), 'a call failed');
        return { actual: `15/15 ok; ${rs[0].structuredContent.count} payments each` };
      } finally { await c.close(); }
    }), { serverId: 'payments' }),
    H('TH09', 'HTTP: malformed response', 'Fixture answers tools/call with invalid JSON: the client raises an error instead of accepting garbage', () => withFixture({ mode: 'malformed' }, async fx => {
      const c = await openFixtureClient(fx, 'customer');
      try {
        let err = null;
        try { await c.client.callTool({ name: 'lookup_customer', arguments: { customer_id: 1 } }, CallToolResultSchema, { timeout: 3000 }); } catch (e) { err = e; }
        check(err || c.errors.length, 'garbage response was accepted');
        return { actual: `call: ${err ? err.message.slice(0, 80) : 'n/a'}; client errors: ${c.errors.slice(0, 1).join('').slice(0, 80)}` };
      } finally { await c.close(); }
    })),
    H('TH10', 'HTTP: connection dropped (socket destroyed)', 'Injected connection_dropped -> request fails with a network error, then recovers', async () => {
      const c = await openHttpClient('budget');
      const f = enableFault({ type: 'connection_dropped', serverId: 'budget' });
      let err = null;
      try { await c.client.callTool({ name: 'get_customer_budget', arguments: { customer_id: 1 } }, CallToolResultSchema, { timeout: 4000 }); } catch (e) { err = e; } finally { disableFault(f.id); }
      const r = await c.client.callTool({ name: 'get_customer_budget', arguments: { customer_id: 1 } });
      await c.close();
      check(err, 'call unexpectedly succeeded');
      check(!r.isError, 'did not recover');
      return { actual: `dropped: ${err.message.slice(0, 80)}; after disabling fault: OK` };
    }, { serverId: 'budget' }),
    H('TH11', 'HTTP: connection cleanup (DELETE session)', 'terminateSession() deletes the server session; reusing its id returns 404', () => withFixture({}, async fx => {
      const c = await openFixtureClient(fx, 'customer');
      const sid = c.transport.sessionId;
      await c.transport.terminateSession(); await c.client.close();
      const res = await fetch(fx.url('customer'), { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${fx.token}`, 'Mcp-Session-Id': sid }, body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list', params: {} }) });
      check(res.status === 404, `reused session -> ${res.status}`);
      return { actual: `session ${sid.slice(0, 8)} deleted; reuse -> HTTP ${res.status}` };
    })),
    H('TH12', 'HTTP: cancellation', 'Aborting a long call rejects promptly; session stays usable', async () => {
      const c = await openHttpClient('compliance');
      try {
        const ac = new AbortController(); setTimeout(() => ac.abort('cancel'), 300); const t0 = Date.now(); let err = null;
        try { await c.client.callTool({ name: 'generate_compliance_report', arguments: { steps: 10, step_delay_ms: 400 } }, CallToolResultSchema, { signal: ac.signal }); } catch (e) { err = e; }
        const r = await c.client.callTool({ name: 'get_compliance_policy', arguments: { topic: 'aml' } });
        check(err && Date.now() - t0 < 2000 && !r.isError, `cancel: ${err?.message}`);
        return { actual: `cancelled in ${Date.now() - t0} ms; next call OK` };
      } finally { await c.close(); }
    }, { serverId: 'compliance' })
  ];

  return [...stdio, ...http];
}

export function runTransportSuite(opts = {}) {
  const tests = transportTests().filter(t => !opts.transport || t.transport === opts.transport);
  return runSuite('transport', tests, opts);
}
