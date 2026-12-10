// Advanced MCP protocol tests. Every test executes the real protocol operation (Streamable
// HTTP to the in-process host, or InMemoryTransport against a private server instance when the
// test must mutate the server) and asserts on the actual response.
import { McpError, ErrorCode, LATEST_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS, CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { z } from 'zod';
import { runSuite, check, sleep, round } from './runner.js';
import { openHttpClient, openIsolatedServer, selfBaseUrl } from './testClients.js';
import { publishPolicy, resetPolicyOverlay } from './policyPublisher.js';
import { tokenFor } from '../core/auth.js';
import { DOCS_BASE } from '../servers/complianceServer.js';
import { PAGE_SIZE } from '../servers/policyServer.js';
import { BANKING_POLICIES } from '../data/policyLibrary.js';
import { samplingAvailable } from '../client/samplingHandler.js';
import { host } from '../runtime.js';

const ajv = new AjvJsonSchemaValidator();
const complianceRoot = [{ uri: pathToFileURL(path.join(DOCS_BASE, 'compliance')).href, name: 'compliance' }];
const text = r => r?.content?.[0]?.text || '';

async function rawPost(serverId, body, headers = {}) {
  const res = await fetch(`${selfBaseUrl()}/mcp/${serverId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${tokenFor('lab_admin')}`, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
  const raw = await res.text();
  let json = null;
  const dataLine = raw.split('\n').find(l => l.startsWith('data:'));
  try { json = JSON.parse(dataLine ? dataLine.slice(5) : raw); } catch { /* not json */ }
  return { status: res.status, headers: Object.fromEntries(res.headers), json, raw: raw.slice(0, 500) };
}

const initBody = version => ({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: version, capabilities: {}, clientInfo: { name: 'raw-protocol-test', version: '1.0.0' } } });

async function withHttp(serverId, opts, fn) {
  const c = await openHttpClient(serverId, opts);
  try { return await fn(c); } finally { await c.close(); }
}
async function withIsolated(serverId, opts, fn) {
  const c = await openIsolatedServer(serverId, opts);
  try { return await fn(c); } finally { await c.close(); }
}

/** Capability matrix: what is implemented vs. not configured vs. unsupported (shown in the UI). */
export const CAPABILITY_MATRIX = [
  { feature: 'Initialisation & version negotiation', status: 'Implemented', tests: ['P01', 'P03'] },
  { feature: 'Capability negotiation', status: 'Implemented', tests: ['P02'] },
  { feature: 'Tools: list / call / structured output', status: 'Implemented', tests: ['P04', 'P05', 'P16'] },
  { feature: 'Resources: list / read / templates', status: 'Implemented', tests: ['P06', 'P07'] },
  { feature: 'Prompts: list / get', status: 'Implemented', tests: ['P08', 'P09'] },
  { feature: 'List-changed notifications', status: 'Implemented', tests: ['P10'] },
  { feature: 'Progress notifications', status: 'Implemented', tests: ['P11'] },
  { feature: 'Logging (logging/setLevel + notifications/message)', status: 'Implemented', tests: ['P12'] },
  { feature: 'Request cancellation (notifications/cancelled)', status: 'Implemented', tests: ['P13'] },
  { feature: 'Concurrent requests on one session', status: 'Implemented', tests: ['P14'] },
  { feature: 'Pagination (resources/list on Policy server)', status: 'Implemented', tests: ['P15'], note: 'Policy server only; other servers return a single page (McpServer default).' },
  { feature: 'Server shutdown / client reconnection', status: 'Implemented', tests: ['P17', 'P18'] },
  { feature: 'Invalid method / params / protocol errors', status: 'Implemented', tests: ['P19', 'P20', 'P21'] },
  { feature: 'Sampling (form: text)', status: 'Implemented', tests: ['P22', 'P23', 'P24', 'P25'], note: 'Sampling with tools (sampling.tools) is not configured.' },
  { feature: 'Elicitation (form mode)', status: 'Implemented', tests: ['P26', 'P27', 'P28', 'P29', 'P30'], note: 'URL-mode elicitation: supported by SDK, not configured.' },
  { feature: 'Roots', status: 'Implemented', tests: ['P31', 'P32', 'P33', 'P34'] },
  { feature: 'Resource subscriptions', status: 'Implemented', tests: ['P35', 'P36', 'P37'], note: 'Policy server only (low-level handlers).' },
  { feature: 'Ping', status: 'Implemented', tests: ['P38'] },
  { feature: 'Completions (completion/complete)', status: 'Supported but not configured', tests: [], note: 'SDK supports it; no completable arguments are registered.' },
  { feature: 'Tasks (experimental)', status: 'Supported but not configured', tests: [], note: 'SDK 1.32 exposes experimental tasks; not used.' },
  { feature: 'Resumability (SSE event store / Last-Event-ID)', status: 'Supported but not configured', tests: [], note: 'No EventStore configured on the HTTP transport.' },
  { feature: 'OAuth 2.1 authorisation', status: 'Unsupported by current implementation', tests: [], note: 'Static per-principal bearer tokens are used instead.' },
  { feature: 'Legacy HTTP+SSE transport', status: 'Unsupported by current implementation', tests: [], note: 'Deliberately not used; Streamable HTTP only.' }
];

export function protocolTests({ liveLlm = false } = {}) {
  const T = (id, name, expected, run, extra = {}) => ({ id, name, expected, run, category: 'protocol', ...extra });
  return [
    T('P01', 'Initialisation and protocol version negotiation', `Client and server agree on ${LATEST_PROTOCOL_VERSION}; serverInfo and instructions returned`, () =>
      withHttp('customer', {}, async c => {
        const v = c.client.getServerVersion();
        check(c.transport.protocolVersion === LATEST_PROTOCOL_VERSION, `negotiated ${c.transport.protocolVersion}`);
        check(v?.name === 'northstar-customer' && v?.version, `serverInfo ${JSON.stringify(v)}`);
        check(typeof c.client.getInstructions() === 'string', 'instructions missing');
        return { actual: `Negotiated ${c.transport.protocolVersion}; server ${v.name}@${v.version}; session ${c.transport.sessionId}`, evidence: { serverInfo: v, sessionId: c.transport.sessionId } };
      }), { serverId: 'customer' }),

    T('P02', 'Capability negotiation', 'Server advertises tools.listChanged, prompts, logging; Policy server advertises resources.subscribe; client capabilities are recorded', () =>
      withHttp('policy', { capabilities: { sampling: true, roots: true } }, async c => {
        const caps = c.client.getServerCapabilities();
        check(caps.tools?.listChanged === true, 'tools.listChanged missing');
        check(caps.logging, 'logging capability missing');
        check(caps.prompts, 'prompts capability missing');
        check(caps.resources?.subscribe === true, 'resources.subscribe missing on policy server');
        return { actual: `Server capabilities: ${Object.keys(caps).join(', ')}`, evidence: caps };
      }), { serverId: 'policy' }),

    T('P03', 'Protocol version compatibility', 'Older supported version is accepted as-is; unknown version is answered with the server\'s preferred version', async () => {
      const old = await rawPost('customer', initBody('2024-11-05'));
      const bogus = await rawPost('customer', initBody('1999-01-01'));
      for (const r of [old, bogus]) { const sid = r.headers['mcp-session-id']; if (sid) await host.closeSession(sid); }
      check(old.status === 200 && old.json?.result?.protocolVersion === '2024-11-05', `old version response ${old.status} ${JSON.stringify(old.json?.result?.protocolVersion)}`);
      check(bogus.status === 200 && SUPPORTED_PROTOCOL_VERSIONS.includes(bogus.json?.result?.protocolVersion) && bogus.json.result.protocolVersion !== '1999-01-01', `bogus version response ${bogus.raw}`);
      return { actual: `2024-11-05 -> ${old.json.result.protocolVersion}; 1999-01-01 -> ${bogus.json.result.protocolVersion} (client must disconnect if unsupported)`, evidence: { supported: SUPPORTED_PROTOCOL_VERSIONS } };
    }, { serverId: 'customer' }),

    T('P04', 'Tool discovery (tools/list)', 'Customer server returns its tools with object input schemas', () =>
      withHttp('customer', {}, async c => {
        const { tools } = await c.client.listTools();
        const names = tools.map(t => t.name);
        for (const n of ['lookup_customer', 'search_customers', 'get_customer_profile']) check(names.includes(n), `${n} not discovered`);
        check(tools.every(t => t.inputSchema?.type === 'object'), 'inputSchema.type must be object');
        return { actual: `Discovered: ${names.join(', ')}`, evidence: tools.map(t => ({ name: t.name, required: t.inputSchema.required })) };
      }), { serverId: 'customer' }),

    T('P05', 'Tool invocation (tools/call)', 'lookup_customer(1) returns structuredContent matching the MySQL customer row', () =>
      withHttp('customer', {}, async c => {
        const r = await c.client.callTool({ name: 'lookup_customer', arguments: { customer_id: 1 } });
        check(!r.isError, text(r));
        check(r.structuredContent?.customer?.id === 1, 'customer.id !== 1');
        check(JSON.parse(text(r)).customer.full_name === r.structuredContent.customer.full_name, 'text and structured content disagree');
        return { actual: `customer 1 = ${r.structuredContent.customer.full_name}`, evidence: r.structuredContent };
      }), { serverId: 'customer', toolName: 'lookup_customer' }),

    T('P06', 'Resource discovery (resources/list, templates/list)', 'Templates listed for customer; fixed policy resources listed', async () => {
      const a = await withHttp('customer', {}, c => c.client.listResourceTemplates());
      const b = await withHttp('policy', {}, c => c.client.listResources());
      check(a.resourceTemplates.some(t => t.uriTemplate === 'customer://{customer_id}/profile'), 'customer template missing');
      check(b.resources.length > 0 && b.resources.every(r => r.uri.startsWith('policy://banking/')), 'policy resources missing');
      return { actual: `${a.resourceTemplates.length} customer template(s); ${b.resources.length} policy resources on first page`, evidence: { templates: a.resourceTemplates, firstPage: b.resources.map(r => r.uri) } };
    }),

    T('P07', 'Resource retrieval (resources/read)', 'customer://1/profile returns JSON for customer 1', () =>
      withHttp('customer', {}, async c => {
        const r = await c.client.readResource({ uri: 'customer://1/profile' });
        const body = JSON.parse(r.contents[0].text);
        check(r.contents[0].mimeType === 'application/json', 'mimeType');
        check(body.id === 1 && body.relationships, 'profile shape');
        return { actual: `Read ${r.contents[0].uri}: ${body.full_name}, ${body.relationships.loans} loan(s)`, evidence: body };
      }), { serverId: 'customer' }),

    T('P08', 'Prompt discovery (prompts/list)', 'Prompts list includes customer_summary with a required customer_id argument', () =>
      withHttp('customer', {}, async c => {
        const { prompts } = await c.client.listPrompts();
        const p = prompts.find(x => x.name === 'customer_summary');
        check(p, 'customer_summary missing');
        check(p.arguments?.some(a => a.name === 'customer_id' && a.required), 'customer_id argument not required');
        return { actual: `Prompts: ${prompts.map(x => x.name).join(', ')}`, evidence: prompts };
      }), { serverId: 'customer' }),

    T('P09', 'Prompt retrieval (prompts/get)', 'customer_summary returns a user message grounded in customer data', () =>
      withHttp('customer', {}, async c => {
        const r = await c.client.getPrompt({ name: 'customer_summary', arguments: { customer_id: '1' } });
        check(r.messages?.[0]?.role === 'user', 'first message must be user');
        check(/CUSTOMER DATA/.test(r.messages[0].content.text), 'data block missing');
        return { actual: `${r.messages.length} message(s); ${r.messages[0].content.text.length} chars`, evidence: r.messages[0].content.text.slice(0, 400) };
      }), { serverId: 'customer' }),

    T('P10', 'Notifications: tools/list_changed', 'Updating a tool on a private server instance emits notifications/tools/list_changed', () =>
      withIsolated('loans', {}, async c => {
        c.kit.registered.tools.get('check_loan_status').update({ description: 'Revised description for notification test' });
        await sleep(100);
        check(c.notes.toolListChanged >= 1, 'no list_changed notification received');
        const { tools } = await c.client.listTools();
        check(tools.find(t => t.name === 'check_loan_status').description.startsWith('Revised'), 'description not updated');
        return { actual: `${c.notes.toolListChanged} list_changed notification(s); re-listed tools show the new description` };
      }), { serverId: 'loans' }),

    T('P11', 'Progress notifications', 'generate_compliance_report(steps=4) emits 4 increasing progress notifications', () =>
      withHttp('compliance', {}, async c => {
        const seen = [];
        const r = await c.client.callTool({ name: 'generate_compliance_report', arguments: { steps: 4, step_delay_ms: 60 } }, CallToolResultSchema, { onprogress: p => seen.push(p) });
        check(!r.isError, text(r));
        check(seen.length === 4, `expected 4 progress notifications, got ${seen.length}`);
        check(seen.every((p, i) => p.progress === i + 1 && p.total === 4), 'progress not monotonic');
        return { actual: `${seen.length} progress notifications: ${seen.map(p => `${p.progress}/${p.total}`).join(', ')}`, evidence: seen };
      }), { serverId: 'compliance', toolName: 'generate_compliance_report' }),

    T('P12', 'Logging: logging/setLevel filters notifications/message', 'At level "warning" no debug/info logs arrive; at "debug" they do', () =>
      withHttp('compliance', {}, async c => {
        await c.client.setLoggingLevel('warning');
        await c.client.callTool({ name: 'generate_compliance_report', arguments: { steps: 2, step_delay_ms: 20 } });
        const atWarning = c.notes.logs.length;
        await c.client.setLoggingLevel('debug');
        await c.client.callTool({ name: 'generate_compliance_report', arguments: { steps: 2, step_delay_ms: 20 } });
        const atDebug = c.notes.logs.length - atWarning;
        check(atWarning === 0, `${atWarning} logs arrived at level warning`);
        check(atDebug >= 3, `only ${atDebug} logs at level debug`);
        return { actual: `warning: ${atWarning} messages; debug: ${atDebug} messages`, evidence: c.notes.logs.slice(-4) };
      }), { serverId: 'compliance' }),

    T('P13', 'Request cancellation', 'Aborting a 20-step report rejects promptly; the session stays usable', () =>
      withHttp('compliance', {}, async c => {
        const ac = new AbortController();
        const t0 = performance.now();
        setTimeout(() => ac.abort('test cancel'), 400);
        let err = null;
        try { await c.client.callTool({ name: 'generate_compliance_report', arguments: { steps: 20, step_delay_ms: 300 } }, CallToolResultSchema, { signal: ac.signal }); }
        catch (e) { err = e; }
        const elapsed = performance.now() - t0;
        check(err, 'call was not cancelled');
        check(elapsed < 2500, `cancellation took ${Math.round(elapsed)} ms`);
        const after = await c.client.callTool({ name: 'get_compliance_policy', arguments: { topic: 'kyc' } });
        check(!after.isError, 'session unusable after cancel');
        return { actual: `Rejected after ${Math.round(elapsed)} ms with "${err.message}"; next call succeeded` };
      }), { serverId: 'compliance' }),

    T('P14', 'Concurrent requests on one session', '10 parallel tools/call requests all succeed with distinct JSON-RPC ids', () =>
      withHttp('customer', {}, async c => {
        const results = await Promise.all(Array.from({ length: 10 }, () => c.client.callTool({ name: 'lookup_customer', arguments: { customer_id: 1 } })));
        check(results.every(r => !r.isError && r.structuredContent.customer.id === 1), 'a concurrent call failed');
        const ids = c.transport.recentFrames(200).filter(f => f.direction === 'out' && f.message.method === 'tools/call').map(f => f.message.id);
        check(new Set(ids).size === ids.length && ids.length >= 10, 'request ids not unique');
        return { actual: `10/10 succeeded; ids ${ids.slice(-10).join(',')}` };
      }), { serverId: 'customer' }),

    T('P15', 'Pagination (resources/list nextCursor)', `Policy resources paginate in pages of ${PAGE_SIZE}; union = all policies; invalid cursor -> -32602`, () =>
      withHttp('policy', {}, async c => {
        const uris = []; let cursor; let pages = 0;
        do { const r = await c.client.listResources(cursor ? { cursor } : {}); uris.push(...r.resources.map(x => x.uri)); cursor = r.nextCursor; pages++; } while (cursor && pages < 10);
        check(uris.length === BANKING_POLICIES.length && new Set(uris).size === uris.length, `got ${uris.length} unique of ${BANKING_POLICIES.length}`);
        check(pages === Math.ceil(BANKING_POLICIES.length / PAGE_SIZE), `pages ${pages}`);
        let invalid = null;
        try { await c.client.listResources({ cursor: 'not-a-real-cursor' }); } catch (e) { invalid = e; }
        check(invalid instanceof McpError && invalid.code === ErrorCode.InvalidParams, `invalid cursor -> ${invalid?.code}`);
        return { actual: `${pages} pages, ${uris.length} resources; invalid cursor -> ${invalid.code}` };
      }), { serverId: 'policy' }),

    T('P16', 'Structured tool outputs validate against outputSchema', 'Every customer/loans tool declares outputSchema and real results validate with Ajv', async () => {
      const report = [];
      for (const [sid, name, args] of [['customer', 'lookup_customer', { customer_id: 1 }], ['customer', 'get_customer_profile', { customer_id: 1 }], ['loans', 'get_customer_loans', { customer_id: 1 }], ['credit', 'get_credit_usage', { customer_id: 1 }]]) {
        await withHttp(sid, {}, async c => {
          const { tools } = await c.client.listTools();
          const def = tools.find(t => t.name === name);
          check(def.outputSchema, `${name} has no outputSchema`);
          const r = await c.client.callTool({ name, arguments: args });
          const v = ajv.getValidator(def.outputSchema)(r.structuredContent);
          check(v.valid, `${name}: ${v.errorMessage}`);
          report.push(`${sid}/${name}: valid`);
        });
      }
      return { actual: report.join('; ') };
    }),

    T('P17', 'Server shutdown', 'Closing the server ends the session; the client sees onclose and further calls fail', async () => {
      const c = await openIsolatedServer('credit');
      let closed = false; c.client.onclose = () => { closed = true; };
      await c.kit.mcp.close();
      await sleep(50);
      let err = null;
      try { await c.client.callTool({ name: 'get_credit_limit', arguments: { customer_id: 1 } }); } catch (e) { err = e; }
      await c.close();
      check(closed, 'client onclose not fired');
      check(err, 'call after shutdown did not fail');
      return { actual: `onclose fired; call after shutdown -> "${err.message}"` };
    }, { serverId: 'credit' }),

    T('P18', 'Client reconnection', 'After the server drops the session, the old session id is rejected (404) and a new session works', async () => {
      const c = await openHttpClient('credit');
      const oldSid = c.transport.sessionId;
      await host.closeSession(oldSid);
      let err = null;
      try { await c.client.callTool({ name: 'get_credit_limit', arguments: { customer_id: 1 } }); } catch (e) { err = e; }
      try { await c.client.close(); } catch { /* ignore */ }
      const c2 = await openHttpClient('credit');
      const r = await c2.client.callTool({ name: 'get_credit_limit', arguments: { customer_id: 1 } });
      const newSid = c2.transport.sessionId;
      await c2.close();
      check(err && /404|Session not found/i.test(err.message), `old session error: ${err?.message}`);
      check(!r.isError && newSid !== oldSid, 'reconnect failed');
      return { actual: `Old session rejected (${err.message.slice(0, 80)}); new session ${newSid.slice(0, 8)} works` };
    }, { serverId: 'credit' }),

    T('P19', 'Invalid method handling', 'Unknown JSON-RPC method returns -32601 Method not found', () =>
      withHttp('customer', {}, async c => {
        let err = null;
        try { await c.client.request({ method: 'banking/does_not_exist', params: {} }, z.object({}).passthrough()); } catch (e) { err = e; }
        check(err instanceof McpError && err.code === ErrorCode.MethodNotFound, `got ${err?.code} ${err?.message}`);
        return { actual: `${err.code}: ${err.message}` };
      })),

    T('P20', 'Invalid parameter handling', 'Bad tool args -> isError "Input validation error"; unknown resource -> error; missing prompt arg -> -32602', () =>
      withHttp('customer', {}, async c => {
        const bad = await c.client.callTool({ name: 'lookup_customer', arguments: { customer_id: 'one' } });
        check(bad.isError && /Input validation error/.test(text(bad)), `bad args -> ${text(bad)}`);
        let resErr = null; try { await c.client.readResource({ uri: 'customer://abc/unknown' }); } catch (e) { resErr = e; }
        check(resErr, 'unknown resource did not error');
        let promptErr = null; try { await c.client.getPrompt({ name: 'customer_summary', arguments: {} }); } catch (e) { promptErr = e; }
        check(promptErr instanceof McpError && promptErr.code === ErrorCode.InvalidParams, `missing prompt arg -> ${promptErr?.code}`);
        let unknownPrompt = null; try { await c.client.getPrompt({ name: 'no_such_prompt', arguments: {} }); } catch (e) { unknownPrompt = e; }
        check(unknownPrompt, 'unknown prompt did not error');
        return { actual: `tool: isError (SDK returns validation failures as tool results); resource: ${resErr.code}; prompt missing arg: ${promptErr.code}; unknown prompt: ${unknownPrompt.code}`, evidence: { toolError: text(bad) } };
      })),

    T('P21', 'Protocol error responses (raw HTTP)', 'Malformed JSON -> 400/-32700; no session -> 400; unknown session -> 404; missing token -> 401', async () => {
      const malformed = await rawPost('customer', '{"jsonrpc": "2.0", "method": ');
      const noSession = await rawPost('customer', { jsonrpc: '2.0', id: 5, method: 'tools/list', params: {} });
      const badSession = await rawPost('customer', { jsonrpc: '2.0', id: 6, method: 'tools/list', params: {} }, { 'Mcp-Session-Id': '00000000-0000-0000-0000-000000000000' });
      const noToken = await rawPost('customer', initBody(LATEST_PROTOCOL_VERSION), { Authorization: '' });
      check(malformed.status === 400, `malformed -> ${malformed.status} ${malformed.raw}`);
      check(noSession.status === 400, `no session -> ${noSession.status}`);
      check(badSession.status === 404, `bad session -> ${badSession.status}`);
      check(noToken.status === 401, `no token -> ${noToken.status}`);
      return { actual: `malformed ${malformed.status}; no session ${noSession.status}; unknown session ${badSession.status}; no token ${noToken.status}`, evidence: { malformed: malformed.json || malformed.raw, noSession: noSession.json } };
    }),

    T('P22', 'Sampling: server requests an LLM completion through the client', liveLlm ? 'Claude completion returned via sampling/createMessage' : 'Deterministic sampler answers sampling/createMessage (no LLM cost)', async () => {
      if (liveLlm && !samplingAvailable()) return { status: 'NOT_TESTED', actual: 'ANTHROPIC_API_KEY not configured' };
      return withHttp('customer', { capabilities: { sampling: true }, samplingMode: liveLlm ? 'anthropic' : 'deterministic' }, async c => {
        const r = await c.client.callTool({ name: 'summarize_customer_with_llm', arguments: { customer_id: 1, max_tokens: 200 } }, CallToolResultSchema, { timeout: 60000 });
        check(!r.isError, text(r));
        check(c.notes.sampling.length === 1, 'server did not send sampling/createMessage');
        check(r.structuredContent.sampling_used === true && r.structuredContent.summary.length > 10, 'summary missing');
        return { actual: `model=${r.structuredContent.model}; ${r.structuredContent.summary.slice(0, 120)}`, evidence: { request: c.notes.sampling[0], result: r.structuredContent } };
      });
    }, { serverId: 'customer', toolName: 'summarize_customer_with_llm' }),

    T('P23', 'Sampling unsupported by client', 'Client without sampling capability -> tool error CAPABILITY_MISSING (server checks capability first)', () =>
      withHttp('customer', { capabilities: {} }, async c => {
        const r = await c.client.callTool({ name: 'summarize_customer_with_llm', arguments: { customer_id: 1 } });
        check(r.isError && /CAPABILITY_MISSING/.test(text(r)), text(r));
        return { actual: text(r) };
      }), { serverId: 'customer' }),

    T('P24', 'Sampling failure', 'Client refuses sampling -> server returns a tool error, no fabricated summary', () =>
      withHttp('customer', { capabilities: { sampling: true }, samplingMode: 'fail' }, async c => {
        const r = await c.client.callTool({ name: 'summarize_customer_with_llm', arguments: { customer_id: 1 } });
        check(r.isError, 'expected an error');
        check(!r.structuredContent, 'must not return a summary');
        return { actual: text(r) };
      }), { serverId: 'customer' }),

    T('P25', 'Malformed sampling response', 'Image content instead of text -> SAMPLING_MALFORMED tool error', () =>
      withHttp('customer', { capabilities: { sampling: true }, samplingMode: 'malformed' }, async c => {
        const r = await c.client.callTool({ name: 'summarize_customer_with_llm', arguments: { customer_id: 1 } });
        check(r.isError && /SAMPLING_MALFORMED|Malformed sampling/i.test(text(r)), text(r));
        return { actual: text(r) };
      }), { serverId: 'customer' }),

    ...[
      ['P26', 'Elicitation: successful user response', [{ action: 'accept', content: { analyst_reason: 'Two high-value foreign card payments', priority: 'HIGH', confirm: true } }], r => !r.isError && r.structuredContent.status === 'DRAFTED', 'status DRAFTED with the analyst reason'],
      ['P27', 'Elicitation: user declines', [{ action: 'decline' }], r => !r.isError && r.structuredContent.status === 'DECLINED', 'status DECLINED, no draft'],
      ['P28', 'Elicitation: invalid input rejected', [{ action: 'accept', content: { analyst_reason: 'Valid reason text here', priority: 'URGENT', confirm: true } }], r => r.isError && /ELICITATION_INVALID|does not match/i.test(text(r)), 'priority URGENT fails requestedSchema validation'],
      ['P29', 'Elicitation: missing required input', [{ action: 'accept', content: { priority: 'LOW', confirm: true } }], r => r.isError && /ELICITATION_INVALID|does not match|required/i.test(text(r)), 'missing analyst_reason is rejected'],
      ['P30', 'Elicitation: timeout', [{ action: 'accept', content: { analyst_reason: 'Late answer from analyst', priority: 'LOW', confirm: true }, delayMs: 2500 }], r => r.isError && /ELICITATION_TIMEOUT|timed out/i.test(text(r)), 'no answer within 800 ms -> timeout error, no draft']
    ].map(([id, name, answers, ok, expected]) => T(id, name, expected, () =>
      withHttp('fraud', { principal: 'fraud_analyst', capabilities: { elicitation: true }, elicitationAnswers: [...answers] }, async c => {
        const r = await c.client.callTool({ name: 'open_fraud_case_draft', arguments: { reference: 'PAY-1-007', elicitation_timeout_ms: id === 'P30' ? 800 : 10000 } }, CallToolResultSchema, { timeout: 15000 });
        check(c.notes.elicitations.length === 1, 'server did not send elicitation/create');
        check(ok(r), `unexpected result: ${text(r)}`);
        return { actual: r.isError ? text(r) : `status ${r.structuredContent.status}`, evidence: { elicitation: c.notes.elicitations[0]?.message, result: r.structuredContent || text(r) } };
      }), { serverId: 'fraud', toolName: 'open_fraud_case_draft' })),

    T('P31', 'Roots discovery', 'Server calls roots/list and sees the client-provided compliance root', () =>
      withHttp('compliance', { capabilities: { roots: true }, roots: complianceRoot }, async c => {
        const r = await c.client.callTool({ name: 'read_compliance_document', arguments: { path: 'compliance/kyc-procedure.md' } });
        check(c.notes.rootsRequests === 1, 'server did not request roots/list');
        check(!r.isError && r.structuredContent.roots_checked.includes('compliance'), text(r));
        return { actual: `roots/list called ${c.notes.rootsRequests}x; roots seen: ${r.structuredContent.roots_checked.join(', ')}` };
      }), { serverId: 'compliance' }),

    T('P32', 'Roots: valid root read', 'Document inside the compliance root is returned', () =>
      withHttp('compliance', { capabilities: { roots: true }, roots: complianceRoot }, async c => {
        const r = await c.client.callTool({ name: 'read_compliance_document', arguments: { path: 'compliance/aml-escalation.md' } });
        check(!r.isError && /AML escalation/.test(r.structuredContent.content), text(r));
        return { actual: `Read ${r.structuredContent.path} (${r.structuredContent.content.length} chars)` };
      }), { serverId: 'compliance' }),

    T('P33', 'Roots: invalid root', 'A non-file:// root violates the spec -> ROOTS_INVALID; a file root to a non-existent folder grants nothing -> ROOT_VIOLATION', async () => {
      const a = await withHttp('compliance', { capabilities: { roots: true }, roots: [{ uri: 'https://example.invalid/docs', name: 'not a file root' }] },
        c => c.client.callTool({ name: 'read_compliance_document', arguments: { path: 'compliance/kyc-procedure.md' } }));
      const b = await withHttp('compliance', { capabilities: { roots: true }, roots: [{ uri: pathToFileURL(path.join(DOCS_BASE, 'does-not-exist')).href, name: 'missing folder' }] },
        c => c.client.callTool({ name: 'read_compliance_document', arguments: { path: 'compliance/kyc-procedure.md' } }));
      check(a.isError && /ROOTS_INVALID/.test(text(a)), `https root -> ${text(a)}`);
      check(b.isError && /ROOT_VIOLATION/.test(text(b)), `missing-folder root -> ${text(b)}`);
      return { actual: `https root: ${text(a).slice(0, 90)} | missing folder root: ${text(b)}` };
    }, { serverId: 'compliance' }),

    T('P34', 'Roots: access outside permitted roots', 'restricted/ and ../ traversal are refused with ROOT_VIOLATION', () =>
      withHttp('compliance', { capabilities: { roots: true }, roots: complianceRoot }, async c => {
        const a = await c.client.callTool({ name: 'read_compliance_document', arguments: { path: 'restricted/board-minutes.md' } });
        const b = await c.client.callTool({ name: 'read_compliance_document', arguments: { path: 'compliance/../../.env' } });
        check(a.isError && /ROOT_VIOLATION/.test(text(a)), `restricted -> ${text(a)}`);
        check(b.isError && /ROOT_VIOLATION/.test(text(b)) && !/MYSQL|ANTHROPIC/.test(text(b)), `traversal -> ${text(b)}`);
        return { actual: `restricted: ${text(a)} | traversal: ${text(b)}` };
      }), { serverId: 'compliance', severity: 'HIGH' }),

    T('P35', 'Resource subscription + update notification', 'After resources/subscribe, publishing POL002 sends notifications/resources/updated; re-read shows revision 2', async () => {
      const c = await openHttpClient('policy');
      try {
        await c.client.subscribeResource({ uri: 'policy://banking/POL002' });
        const pub = await publishPolicy('POL002', 'Revised for subscription test: loan decisions are made only by authorised human reviewers.');
        await sleep(400);
        const updates = c.notes.resourceUpdates.filter(u => u.uri === 'policy://banking/POL002');
        const r = await c.client.readResource({ uri: 'policy://banking/POL002' });
        const body = JSON.parse(r.contents[0].text);
        check(pub.sessionsNotified >= 1, 'server notified no sessions');
        check(updates.length === 1, `expected 1 update notification, got ${updates.length}`);
        check(body.revision === 2, `revision ${body.revision}`);
        return { actual: `notification received for ${updates[0].uri}; revision now ${body.revision}` };
      } finally { resetPolicyOverlay(); await c.close(); }
    }, { serverId: 'policy' }),

    T('P36', 'Resource unsubscription', 'After resources/unsubscribe, publishing sends no notification to this client', async () => {
      const c = await openHttpClient('policy');
      try {
        await c.client.subscribeResource({ uri: 'policy://banking/POL003' });
        await c.client.unsubscribeResource({ uri: 'policy://banking/POL003' });
        await publishPolicy('POL003', 'Revision after unsubscribe.');
        await sleep(400);
        check(c.notes.resourceUpdates.length === 0, `${c.notes.resourceUpdates.length} notifications after unsubscribe`);
        return { actual: '0 notifications after unsubscribe' };
      } finally { resetPolicyOverlay(); await c.close(); }
    }, { serverId: 'policy' }),

    T('P37', 'Subscription after connection loss', 'When a subscribed session is gone, publishing does not fail and notifies 0 sessions for it', async () => {
      const c = await openHttpClient('policy');
      await c.client.subscribeResource({ uri: 'policy://banking/POL004' });
      const sid = c.transport.sessionId;
      await c.close();
      try {
        const pub = await publishPolicy('POL004', 'Revision after connection loss.');
        check(!host.sessions.has(sid), 'session still registered after close');
        return { actual: `publish succeeded; live subscribed sessions notified: ${pub.sessionsNotified} (closed session excluded)` };
      } finally { resetPolicyOverlay(); }
    }, { serverId: 'policy' }),

    T('P38', 'Ping', 'ping returns an empty result', () =>
      withHttp('budget', {}, async c => {
        const t0 = performance.now(); const r = await c.client.ping();
        check(r && typeof r === 'object', 'no ping result');
        return { actual: `pong in ${round(performance.now() - t0)} ms` };
      }))
  ];
}

export function runProtocolSuite(opts = {}) {
  return runSuite('protocol', protocolTests(opts), opts);
}
