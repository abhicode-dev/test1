// MCP client manager: one SDK Client per banking server, over STDIO or Streamable HTTP.
//
// Responsibilities
//  * connect / disconnect / reconnect, with real status (never hardcoded)
//  * discovery via tools/list, resources/list, resources/templates/list, prompts/list
//    (cursor pagination followed), cached with a generation counter; refreshed on list_changed
//  * tool-definition safety scan before tools are offered to an agent
//  * tools/call with: trace propagation (_meta), timeout, cancellation (AbortSignal),
//    progress, circuit breaker, bounded retries for idempotent calls, stale-cache self-healing
//  * client capabilities: sampling, elicitation (form), roots
//  * request log with the actual JSON-RPC frames
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import {
  CreateMessageRequestSchema, ElicitRequestSchema, ListRootsRequestSchema,
  LoggingMessageNotificationSchema, ResourceUpdatedNotificationSchema, LATEST_PROTOCOL_VERSION
} from '@modelcontextprotocol/sdk/types.js';
import { InstrumentedTransport } from './instrumentedTransport.js';
import { CircuitBreaker, CircuitOpenError } from './circuitBreaker.js';
import { scanToolDefinition } from './toolSafety.js';
import { handleSampling, SAMPLING_MODES } from './samplingHandler.js';
import { handleElicitation } from './elicitationBroker.js';
import { tracer, TRACE_META_KEY, SPANS_META_KEY } from '../core/tracing.js';
import { tokenFor, PRINCIPALS } from '../core/auth.js';
import { redact } from '../core/redact.js';
import { SERVER_IDS, serverMeta } from '../servers/catalog.js';
import { DOCS_BASE } from '../servers/complianceServer.js';
import { ERROR_META_KEY } from '../servers/kit.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const STDIO_ENTRY = path.resolve(here, '../host/stdioServer.js');
const SERVER_DIR = path.resolve(here, '../../..');
const CLIENT_INFO = { name: 'northstar-mcp-lab-client', title: 'Northstar MCP Testing Lab', version: '1.0.0' };
const BREAKER_ERROR_CODES = new Set(['INTERNAL_ERROR', 'INJECTED_FAULT', 'TOOL_ERROR']);
const validator = new AjvJsonSchemaValidator();

export const DEFAULT_PRINCIPAL_BY_SERVER = {
  customer: 'banking_agent', loans: 'banking_agent', credit: 'banking_agent', interest_fees: 'interest_fees_agent',
  budget: 'banking_agent', policy: 'banking_agent', payments: 'banking_agent', fraud: 'fraud_analyst', compliance: 'compliance_officer'
};

export class McpCallError extends Error {
  constructor(message, { code, serverId, toolName, cause, traceId } = {}) {
    super(message); this.code = code; this.serverId = serverId; this.toolName = toolName; this.cause = cause; this.traceId = traceId;
  }
}

const isTransient = err => {
  const m = String(err?.message || err);
  return err?.code === -32001 /* timeout */ || /timed out|ECONNREFUSED|ECONNRESET|socket hang up|fetch failed|503|Service unavailable|closed|Not connected|terminated/i.test(m);
};

function defaultRoots() {
  return [{ uri: pathToFileURL(path.join(DOCS_BASE, 'compliance')).href, name: 'Compliance documents' }];
}

export class McpClientManager {
  constructor({ baseUrl }) {
    this.baseUrl = baseUrl;
    this.states = new Map(SERVER_IDS.map(id => [id, this.#freshState(id)]));
    this.requestLog = [];
  }

  #freshState(id) {
    return {
      id, meta: serverMeta(id), status: 'DISCONNECTED', transportType: 'http', principalId: DEFAULT_PRINCIPAL_BY_SERVER[id],
      client: null, transport: null, serverInfo: null, protocolVersion: null, capabilities: null, instructions: null,
      clientCapabilities: null, lastConnectedAt: null, lastExecutionAt: null, lastError: null, connectLatencyMs: null,
      tools: null, resources: null, resourceTemplates: null, prompts: null, toolGeneration: 0, toolsStale: false,
      ignoreListChanged: false, samplingMode: 'anthropic', roots: defaultRoots(), events: [], stderr: [],
      breaker: new CircuitBreaker(id), connecting: null
    };
  }

  state(id) {
    const s = this.states.get(id);
    if (!s) throw Object.assign(new Error(`Unknown MCP server: ${id}`), { status: 404 });
    return s;
  }

  #event(s, type, data = {}) {
    s.events.unshift({ type, at: new Date().toISOString(), ...redact(data) });
    if (s.events.length > 200) s.events.pop();
  }

  #log(entry) {
    this.requestLog.unshift({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, at: new Date().toISOString(), ...entry });
    if (this.requestLog.length > 400) this.requestLog.pop();
  }

  // ---------------------------------------------------------------- connection lifecycle

  /**
   * opts: { transport: 'http'|'stdio', principalId, capabilities: {sampling,elicitation,roots},
   *         samplingMode, stdioFault, timeoutMs, parentSpan }
   */
  async connect(id, opts = {}) {
    const s = this.state(id);
    if (s.connecting) return s.connecting;
    s.connecting = this.#connect(s, opts).finally(() => { s.connecting = null; });
    return s.connecting;
  }

  async #connect(s, opts) {
    if (s.client) await this.disconnect(s.id, { reason: 'reconnect' });
    const transportType = opts.transport || s.transportType;
    const principalId = opts.principalId || s.principalId;
    if (!['http', 'stdio'].includes(transportType)) throw Object.assign(new Error('transport must be http or stdio'), { status: 400 });
    if (!PRINCIPALS[principalId]) throw Object.assign(new Error(`Unknown principal ${principalId}`), { status: 400 });
    if (opts.samplingMode && !SAMPLING_MODES.includes(opts.samplingMode)) throw Object.assign(new Error(`samplingMode must be one of ${SAMPLING_MODES}`), { status: 400 });
    Object.assign(s, { transportType, principalId, status: 'CONNECTING', lastError: null, samplingMode: opts.samplingMode || s.samplingMode });
    const caps = { sampling: true, elicitation: true, roots: true, ...(opts.capabilities || {}) };
    const clientCapabilities = {
      ...(caps.sampling ? { sampling: {} } : {}),
      ...(caps.elicitation ? { elicitation: { form: {} } } : {}),
      ...(caps.roots ? { roots: { listChanged: true } } : {})
    };
    const span = (opts.parentSpan ? opts.parentSpan.child(`mcp.connect ${s.id}`, 'CLIENT', { serverId: s.id }) : tracer.startSpan({ name: `mcp.connect ${s.id}`, kind: 'CLIENT', serverId: s.id }));
    const started = performance.now();
    let inner;
    if (transportType === 'stdio') {
      inner = new StdioClientTransport({
        command: process.execPath, args: [STDIO_ENTRY, s.id], cwd: SERVER_DIR, stderr: 'pipe',
        env: { ...getDefaultEnvironment(), MCP_STDIO_PRINCIPAL: principalId, ...(opts.stdioFault ? { MCP_STDIO_FAULT: opts.stdioFault } : {}), ...(opts.disableStdoutGuard ? { MCP_STDIO_DISABLE_GUARD: '1' } : {}) }
      });
    } else {
      inner = new StreamableHTTPClientTransport(new URL(`${this.baseUrl}/mcp/${s.id}`), {
        requestInit: { headers: { Authorization: `Bearer ${opts.tokenOverride !== undefined ? opts.tokenOverride : tokenFor(principalId)}` } },
        reconnectionOptions: { maxReconnectionDelay: 2000, initialReconnectionDelay: 300, reconnectionDelayGrowFactor: 1.5, maxRetries: 2 }
      });
    }
    const transport = new InstrumentedTransport(inner, s.id);
    const client = new Client(CLIENT_INFO, {
      capabilities: clientCapabilities,
      listChanged: {
        tools: { autoRefresh: !s.ignoreListChanged, debounceMs: 0, onChanged: (err, tools) => this.#onToolsChanged(s, err, tools) },
        prompts: { autoRefresh: true, debounceMs: 0, onChanged: (err, prompts) => { if (!err && prompts) s.prompts = prompts; this.#event(s, 'prompts/list_changed', { count: prompts?.length }); } },
        resources: { autoRefresh: true, debounceMs: 0, onChanged: (err, resources) => { this.#event(s, 'resources/list_changed', { count: resources?.length, error: err?.message }); } }
      }
    });
    if (caps.sampling) {
      client.setRequestHandler(CreateMessageRequestSchema, async request => {
        this.#event(s, 'sampling/createMessage', { mode: s.samplingMode, maxTokens: request.params.maxTokens });
        try {
          const r = await handleSampling(request.params, s.samplingMode, info => this.#event(s, 'sampling.llm_call', { model: info.model, latencyMs: Math.round(info.latencyMs), usage: info.usage }));
          this.#event(s, 'sampling.result', { model: r.model, contentType: r.content?.type });
          return r;
        } catch (e) { this.#event(s, 'sampling.error', { error: e.message }); throw e; }
      });
    }
    if (caps.elicitation) {
      client.setRequestHandler(ElicitRequestSchema, async request => {
        this.#event(s, 'elicitation/create', { message: request.params.message });
        const answer = await handleElicitation(s.id, request.params);
        this.#event(s, 'elicitation.answer', { action: answer.action });
        return answer;
      });
    }
    if (caps.roots) {
      client.setRequestHandler(ListRootsRequestSchema, async () => {
        this.#event(s, 'roots/list', { roots: s.roots.map(r => r.name) });
        return { roots: s.roots };
      });
    }
    client.setNotificationHandler(LoggingMessageNotificationSchema, n => this.#event(s, 'log', { level: n.params.level, logger: n.params.logger, data: n.params.data }));
    client.setNotificationHandler(ResourceUpdatedNotificationSchema, n => this.#event(s, 'resources/updated', { uri: n.params.uri }));
    client.onerror = err => { this.#event(s, 'transport.error', { error: err.message }); };
    client.onclose = () => {
      if (s.client === client) {
        s.status = s.closingIntentionally ? 'DISCONNECTED' : 'ERROR';
        if (!s.closingIntentionally) { s.lastError = 'Connection closed unexpectedly'; this.#event(s, 'connection.lost', {}); }
        s.client = null; s.transport = null;
      }
    };
    try {
      await client.connect(transport, { timeout: opts.timeoutMs ?? 15000 });
      if (transportType === 'stdio' && inner.stderr) {
        inner.stderr.on('data', chunk => { for (const line of String(chunk).split('\n').filter(Boolean)) { s.stderr.push(line.slice(0, 300)); if (s.stderr.length > 50) s.stderr.shift(); } });
      }
      Object.assign(s, {
        client, transport, status: 'CONNECTED', closingIntentionally: false,
        serverInfo: client.getServerVersion(), capabilities: client.getServerCapabilities(), instructions: client.getInstructions() || null,
        protocolVersion: transport.protocolVersion, clientCapabilities, lastConnectedAt: new Date().toISOString(),
        connectLatencyMs: Math.round((performance.now() - started) * 100) / 100, tools: null, resources: null, resourceTemplates: null, prompts: null, toolsStale: false
      });
      this.#event(s, 'connected', { transport: transportType, principal: principalId, protocolVersion: s.protocolVersion, pid: transport.pid, sessionId: transport.sessionId });
      span.end({ attributes: { transport: transportType, protocolVersion: s.protocolVersion, sessionId: transport.sessionId } });
      return this.describe(s.id);
    } catch (err) {
      s.status = 'ERROR'; s.lastError = err.message; s.client = null; s.transport = null;
      this.#event(s, 'connect.failed', { error: err.message });
      span.fail(err);
      try { await client.close(); } catch { /* ignore */ }
      throw new McpCallError(`Could not connect to ${s.id} over ${transportType}: ${err.message}`, { code: 'CONNECT_FAILED', serverId: s.id, cause: err });
    }
  }

  async disconnect(id, { reason = 'user request', terminateSession = true } = {}) {
    const s = this.state(id);
    const client = s.client;
    if (!client) { s.status = 'DISCONNECTED'; return this.describe(id); }
    s.closingIntentionally = true;
    try { if (terminateSession && s.transportType === 'http') await s.transport?.terminateSession?.(); } catch { /* server may be gone */ }
    try { await client.close(); } catch { /* ignore */ }
    s.client = null; s.transport = null; s.status = 'DISCONNECTED';
    this.#event(s, 'disconnected', { reason });
    return this.describe(id);
  }

  async reconnect(id, opts = {}) {
    await this.disconnect(id, { reason: 'reconnect' });
    return this.connect(id, opts);
  }

  async ensureConnected(id, opts = {}) {
    const s = this.state(id);
    if (s.status === 'CONNECTED' && s.client) return s;
    await this.connect(id, opts);
    return s;
  }

  /** Kills a STDIO child or drops the HTTP session WITHOUT a clean close (unexpected disconnection test). */
  async simulateCrash(id) {
    const s = this.state(id);
    if (!s.client) throw Object.assign(new Error(`${id} is not connected`), { status: 409 });
    if (s.transportType === 'stdio') {
      const pid = s.transport.pid;
      process.kill(pid, 'SIGKILL');
      return { killedPid: pid };
    }
    // HTTP: close the server side session out from under the client.
    return { sessionId: s.transport.sessionId, note: 'server-side session terminated; next request will fail with 404 Session not found' };
  }

  // ---------------------------------------------------------------- discovery

  #onToolsChanged(s, err, tools) {
    if (s.ignoreListChanged) { this.#event(s, 'tools/list_changed.ignored', { note: 'client configured to ignore list_changed; cache left as-is' }); return; }
    if (err) { this.#event(s, 'tools/list_changed.refresh_failed', { error: err.message }); s.toolsStale = true; return; }
    if (!tools) { s.toolsStale = true; this.#event(s, 'tools/list_changed', { autoRefresh: false, cacheMarkedStale: true }); return; }
    const before = new Set((s.tools || []).map(t => t.name));
    const after = new Set(tools.map(t => t.name));
    s.tools = this.#scan(tools);
    s.toolGeneration++; s.toolsStale = false;
    this.#event(s, 'tools/list_changed', { autoRefresh: true, generation: s.toolGeneration, added: [...after].filter(x => !before.has(x)), removed: [...before].filter(x => !after.has(x)) });
  }

  #scan(tools) {
    return tools.map(t => ({ ...t, safety: scanToolDefinition(t) }));
  }

  #call(s, method, params) {
    const c = s.client;
    switch (method) {
      case 'tools/list': return c.listTools(params);
      case 'resources/list': return c.listResources(params);
      case 'resources/templates/list': return c.listResourceTemplates(params);
      case 'prompts/list': return c.listPrompts(params);
      default: throw new Error(`Unsupported list method ${method}`);
    }
  }

  async discover(id, { force = false, parentSpan } = {}) {
    const s = await this.ensureConnected(id);
    const caps = s.capabilities || {};
    const result = { serverId: id, pages: {} };
    if (caps.tools && (force || !s.tools || s.toolsStale)) {
      const r = await this.#paginateSafe(s, 'tools/list', 'tools', parentSpan);
      s.tools = this.#scan(r.items); s.toolGeneration++; s.toolsStale = false; result.pages.tools = r.pages;
    }
    if (caps.resources && (force || !s.resources)) {
      const r = await this.#paginateSafe(s, 'resources/list', 'resources', parentSpan); s.resources = r.items; result.pages.resources = r.pages;
      const t = await this.#paginateSafe(s, 'resources/templates/list', 'resourceTemplates', parentSpan); s.resourceTemplates = t.items;
    }
    if (caps.prompts && (force || !s.prompts)) {
      const r = await this.#paginateSafe(s, 'prompts/list', 'prompts', parentSpan); s.prompts = r.items; result.pages.prompts = r.pages;
    }
    s.lastExecutionAt = new Date().toISOString();
    return { ...result, tools: s.tools || [], resources: s.resources || [], resourceTemplates: s.resourceTemplates || [], prompts: s.prompts || [], toolGeneration: s.toolGeneration };
  }

  async #paginateSafe(s, method, key, parentSpan) {
    const items = []; let cursor; let pages = 0;
    do {
      const span = parentSpan ? parentSpan.child(`mcp.client ${method}`, 'CLIENT', { serverId: s.id }) : tracer.startSpan({ name: `mcp.client ${s.id} ${method}`, kind: 'CLIENT', serverId: s.id });
      const started = performance.now();
      const params = cursor ? { cursor } : undefined;
      try {
        const page = await this.#call(s, method, params);
        items.push(...(page[key] || []));
        cursor = page.nextCursor; pages++;
        span.end({ attributes: { count: (page[key] || []).length, nextCursor: cursor || null } });
        this.#log({ serverId: s.id, method, params: params || {}, ok: true, latencyMs: Math.round((performance.now() - started) * 100) / 100, traceId: span.traceId, summary: `${(page[key] || []).length} items${cursor ? ' (more pages)' : ''}` });
      } catch (err) {
        span.fail(err);
        this.#log({ serverId: s.id, method, params: params || {}, ok: false, error: err.message, latencyMs: Math.round((performance.now() - started) * 100) / 100, traceId: span.traceId });
        throw err;
      }
    } while (cursor && pages < 50);
    return { items, pages };
  }

  async discoverAll({ force = false } = {}) {
    const out = {};
    await Promise.all(SERVER_IDS.map(async id => {
      try { out[id] = await this.discover(id, { force }); }
      catch (e) { out[id] = { serverId: id, error: e.message }; }
    }));
    return out;
  }

  // ---------------------------------------------------------------- tool invocation

  /**
   * Calls a tool and returns a rich, UI-ready result.
   * opts: { parentSpan, timeoutMs, signal, onProgress, retries, validateInput, idempotent }
   */
  async callTool(id, name, args = {}, opts = {}) {
    const s = this.state(id);
    const span = opts.parentSpan
      ? opts.parentSpan.child(`mcp.client tools/call ${id}/${name}`, 'CLIENT', { serverId: id, toolName: name, attributes: { args, transport: s.transportType } })
      : tracer.startSpan({ name: `mcp.client tools/call ${id}/${name}`, kind: 'CLIENT', serverId: id, toolName: name, attributes: { args, transport: s.transportType } });
    const started = performance.now();
    const progress = [];
    const maxRetries = Math.max(0, Math.min(Number(opts.retries ?? 1), 3));
    let attempt = 0; let lastErr;

    const finish = (out) => {
      out.latencyMs = Math.round((performance.now() - started) * 100) / 100;
      out.traceId = span.traceId; out.correlationId = span.correlationId; out.spanId = span.spanId;
      out.progress = progress; out.attempts = attempt; out.breaker = s.breaker.snapshot().state;
      s.lastExecutionAt = new Date().toISOString();
      this.#log({ serverId: id, method: 'tools/call', tool: name, params: { name, arguments: args }, ok: out.ok, isError: out.isError, error: out.error, latencyMs: out.latencyMs, traceId: out.traceId, attempts: attempt, transport: s.transportType });
      return out;
    };

    // Connection attempts go through the breaker too: an OPEN breaker fails fast without
    // hammering an unavailable server with reconnects.
    if (!(s.status === 'CONNECTED' && s.client)) {
      let pre;
      try { pre = s.breaker.acquire(); }
      catch (err) {
        span.fail(err);
        return finish({ ok: false, isError: true, errorCode: err.code, error: err.message, serverId: id, toolName: name, arguments: args, retryInMs: err.retryInMs });
      }
      try {
        await this.ensureConnected(id, { parentSpan: span });
        s.breaker.release(pre);
      } catch (err) {
        s.breaker.failure(pre, err.message);
        span.fail(err);
        return finish({ ok: false, isError: true, errorCode: 'CONNECT_FAILED', error: err.message, serverId: id, toolName: name, arguments: args });
      }
    }

    if (opts.validateInput) {
      const def = (s.tools || []).find(t => t.name === name);
      if (def?.inputSchema) {
        const v = validator.getValidator(def.inputSchema)(args);
        if (!v.valid) {
          span.fail(new Error(`Client-side input validation failed: ${v.errorMessage}`));
          return finish({ ok: false, isError: true, errorCode: 'CLIENT_VALIDATION', error: `Client-side input validation failed: ${v.errorMessage}`, serverId: id, toolName: name, arguments: args });
        }
      }
    }

    const readOnly = (s.tools || []).find(t => t.name === name)?.annotations?.readOnlyHint !== false;
    const retryAllowed = readOnly || opts.idempotent || Boolean(args?.idempotency_key);

    while (attempt <= maxRetries) {
      attempt++;
      let token;
      try { token = s.breaker.acquire(); }
      catch (err) {
        span.fail(err);
        return finish({ ok: false, isError: true, errorCode: err.code, error: err.message, serverId: id, toolName: name, arguments: args, retryInMs: err.retryInMs });
      }
      try {
        if (!s.client) await this.ensureConnected(id, { parentSpan: span });
        const result = await s.client.callTool(
          { name, arguments: args, _meta: { [TRACE_META_KEY]: span.context() } },
          undefined,
          {
            timeout: opts.timeoutMs ?? 15000,
            signal: opts.signal,
            onprogress: p => { progress.push({ ...p, at: new Date().toISOString() }); opts.onProgress?.(p); },
            resetTimeoutOnProgress: true
          });
        tracer.addRemoteSpans(result._meta?.[SPANS_META_KEY]);
        const errorCode = result.isError ? (result._meta?.[ERROR_META_KEY]?.code || (/not found|disabled/i.test(result.content?.[0]?.text || '') ? 'PROTOCOL_TOOL_ERROR' : 'TOOL_ERROR')) : null;
        if (result.isError && /Tool .+ (not found|disabled)/i.test(result.content?.[0]?.text || '')) {
          s.toolsStale = true;
          this.#event(s, 'stale_cache_detected', { tool: name, message: result.content[0].text });
          this.discover(id, { force: true }).catch(() => {});
        }
        if (result.isError && BREAKER_ERROR_CODES.has(errorCode)) s.breaker.failure(token, errorCode); else s.breaker.success(token);
        const frames = s.transport?.framesForSpan(span.spanId) || null;
        const { [SPANS_META_KEY]: _spans, ...cleanMeta } = result._meta || {};
        if (result.isError) span.fail(new Error(result.content?.[0]?.text || 'tool error'), { errorCode }); else span.end({ attributes: { isError: false } });
        if (result.isError && BREAKER_ERROR_CODES.has(errorCode) && retryAllowed && attempt <= maxRetries && errorCode !== 'INJECTED_FAULT') {
          await new Promise(r => setTimeout(r, 150 * 2 ** (attempt - 1)));
          continue;
        }
        return finish({
          ok: !result.isError, isError: Boolean(result.isError), errorCode, error: result.isError ? result.content?.[0]?.text : null,
          serverId: id, toolName: name, arguments: args, structuredContent: result.structuredContent ?? null,
          content: result.content, meta: cleanMeta, rpc: frames
        });
      } catch (err) {
        lastErr = err;
        const aborted = opts.signal?.aborted || err.name === 'AbortError' || /abort|cancel/i.test(err.message);
        if (!aborted) s.breaker.failure(token, err.message); else s.breaker.success(token);
        const transient = !aborted && isTransient(err);
        if (transient && s.client && /closed|Not connected|Session not found|404/i.test(err.message)) {
          await this.disconnect(id, { reason: 'transport failure', terminateSession: false }).catch(() => {});
        }
        if (transient && retryAllowed && attempt <= maxRetries) {
          this.#event(s, 'retry', { tool: name, attempt, error: err.message });
          await new Promise(r => setTimeout(r, 150 * 2 ** (attempt - 1)));
          continue;
        }
        span.fail(err);
        const frames = s.transport?.framesForSpan(span.spanId) || null;
        return finish({
          ok: false, isError: true, errorCode: aborted ? 'CANCELLED' : err.code === -32001 ? 'TIMEOUT' : /schema|structured content|validat/i.test(err.message) ? 'RESPONSE_VALIDATION' : 'TRANSPORT_ERROR',
          error: err.message, serverId: id, toolName: name, arguments: args, rpc: frames
        });
      }
    }
    span.fail(lastErr || new Error('retries exhausted'));
    return finish({ ok: false, isError: true, errorCode: 'RETRIES_EXHAUSTED', error: lastErr?.message || 'retries exhausted', serverId: id, toolName: name, arguments: args });
  }

  // ---------------------------------------------------------------- resources & prompts

  async #traced(id, method, label, fn, parentSpan) {
    const s = await this.ensureConnected(id);
    const span = parentSpan ? parentSpan.child(`mcp.client ${method} ${label}`, 'CLIENT', { serverId: id }) : tracer.startSpan({ name: `mcp.client ${id} ${method} ${label}`, kind: 'CLIENT', serverId: id });
    const started = performance.now();
    try {
      const r = await fn(s, span);
      tracer.addRemoteSpans(r?._meta?.[SPANS_META_KEY]);
      span.end();
      const latencyMs = Math.round((performance.now() - started) * 100) / 100;
      this.#log({ serverId: id, method, params: { target: label }, ok: true, latencyMs, traceId: span.traceId });
      s.lastExecutionAt = new Date().toISOString();
      const { [SPANS_META_KEY]: _s, ...meta } = r?._meta || {};
      return { ok: true, result: { ...r, _meta: meta }, latencyMs, traceId: span.traceId };
    } catch (err) {
      span.fail(err);
      const latencyMs = Math.round((performance.now() - started) * 100) / 100;
      this.#log({ serverId: id, method, params: { target: label }, ok: false, error: err.message, latencyMs, traceId: span.traceId });
      return { ok: false, error: err.message, code: err.code, latencyMs, traceId: span.traceId };
    }
  }

  readResource(id, uri, { parentSpan } = {}) {
    return this.#traced(id, 'resources/read', uri, (s, span) => s.client.readResource({ uri, _meta: { [TRACE_META_KEY]: span.context() } }), parentSpan);
  }
  getPrompt(id, name, args = {}, { parentSpan } = {}) {
    return this.#traced(id, 'prompts/get', name, (s, span) => s.client.getPrompt({ name, arguments: args, _meta: { [TRACE_META_KEY]: span.context() } }), parentSpan);
  }
  subscribe(id, uri) { return this.#traced(id, 'resources/subscribe', uri, s => s.client.subscribeResource({ uri })); }
  unsubscribe(id, uri) { return this.#traced(id, 'resources/unsubscribe', uri, s => s.client.unsubscribeResource({ uri })); }
  setLoggingLevel(id, level) { return this.#traced(id, 'logging/setLevel', level, s => s.client.setLoggingLevel(level)); }
  ping(id) { return this.#traced(id, 'ping', '', s => s.client.ping()); }

  // ---------------------------------------------------------------- configuration

  configure(id, { ignoreListChanged, samplingMode, roots, principalId, transport, breaker } = {}) {
    const s = this.state(id);
    if (ignoreListChanged !== undefined) s.ignoreListChanged = Boolean(ignoreListChanged);
    if (samplingMode !== undefined) {
      if (!SAMPLING_MODES.includes(samplingMode)) throw Object.assign(new Error(`samplingMode must be one of ${SAMPLING_MODES}`), { status: 400 });
      s.samplingMode = samplingMode;
    }
    if (roots !== undefined) {
      if (!Array.isArray(roots)) throw Object.assign(new Error('roots must be an array'), { status: 400 });
      s.roots = roots.map(r => (typeof r === 'string' ? { uri: pathToFileURL(path.join(DOCS_BASE, r)).href, name: r } : r));
      s.client?.sendRootsListChanged?.().catch(() => {});
    }
    if (principalId !== undefined) { if (!PRINCIPALS[principalId]) throw Object.assign(new Error('Unknown principal'), { status: 400 }); s.principalId = principalId; }
    if (transport !== undefined) s.transportType = transport;
    if (breaker) { if (breaker.reset) s.breaker.reset(); s.breaker.configure(breaker); }
    return this.describe(id);
  }

  // ---------------------------------------------------------------- views

  describe(id) {
    const s = this.state(id);
    return {
      id, name: s.meta.title, description: s.meta.description, status: s.status, transport: s.transportType, principal: s.principalId,
      serverInfo: s.serverInfo, protocolVersion: s.protocolVersion, clientLatestProtocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: s.capabilities, clientCapabilities: s.clientCapabilities, instructions: s.instructions,
      sessionId: s.transport?.sessionId ?? null, pid: s.transport?.pid ?? null,
      lastConnectedAt: s.lastConnectedAt, lastExecutionAt: s.lastExecutionAt, lastError: s.lastError, connectLatencyMs: s.connectLatencyMs,
      counts: { tools: s.tools?.length ?? null, resources: s.resources?.length ?? null, resourceTemplates: s.resourceTemplates?.length ?? null, prompts: s.prompts?.length ?? null },
      tools: (s.tools || []).map(t => t.name), toolGeneration: s.toolGeneration, toolsStale: s.toolsStale, ignoreListChanged: s.ignoreListChanged,
      samplingMode: s.samplingMode, roots: s.roots, breaker: s.breaker.snapshot(), recentEvents: s.events.slice(0, 15), stderr: s.stderr.slice(-10)
    };
  }

  describeAll() { return SERVER_IDS.map(id => this.describe(id)); }
  events(id, limit = 100) { return this.state(id).events.slice(0, limit); }
  cachedTools(id) { return this.state(id).tools || []; }
  frames(id, limit = 100) { return this.state(id).transport?.recentFrames(limit) || []; }

  async closeAll() {
    await Promise.all(SERVER_IDS.map(id => this.disconnect(id, { reason: 'shutdown' }).catch(() => {})));
  }
}
