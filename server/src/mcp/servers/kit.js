// Shared server-side plumbing for every banking MCP server.
//
// kit.tool / kit.resource / kit.prompt wrap the SDK's registerTool / registerResource /
// registerPrompt and add, in this order:
//   1. principal resolution (HTTP AuthInfo, or the STDIO process principal)
//   2. scope + customer-scope authorisation (before any data access)
//   3. server-side fault injection (in-process servers only)
//   4. SERVER -> TOOL -> DB tracing spans, returned to the client in result._meta
//   5. audit log row in MySQL (arguments redacted)
//   6. safe error mapping: known errors are explained; unknown errors return a reference id
//      instead of internal details (stack traces, SQL, file paths)
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { query } from '../../db.js';
import { createSpanCollector, TRACE_META_KEY, SPANS_META_KEY } from '../core/tracing.js';
import { principalById, requireScope, requireCustomerAccess, AccessDenied } from '../core/auth.js';
import { applyToolFaults } from '../core/faults.js';
import { recordAudit } from '../core/store.js';
import { NotFound } from '../data/bankingData.js';

export const SERVER_VERSION = '1.0.0';
export const ERROR_META_KEY = 'northstar.bank/error';

export class CapabilityMissing extends Error {
  constructor(capability) { super(`Client did not declare the "${capability}" capability.`); this.code = 'CAPABILITY_MISSING'; this.expose = true; }
}
export class ToolInputError extends Error {
  constructor(message) { super(message); this.code = 'INVALID_INPUT'; this.expose = true; }
}

function classify(err) {
  if (err instanceof AccessDenied) return { code: err.code, message: err.message, outcome: 'DENIED' };
  if (err instanceof NotFound) return { code: 'NOT_FOUND', message: err.message, outcome: 'ERROR' };
  if (err?.name === 'AbortError') return { code: 'CANCELLED', message: 'Request was cancelled by the client.', outcome: 'ERROR' };
  if (err?.status && err.status < 500) return { code: 'INVALID_INPUT', message: err.message, outcome: 'ERROR' };
  if (err?.expose || err?.code === 'INJECTED_FAULT') return { code: err.code || 'TOOL_ERROR', message: err.message, outcome: 'ERROR' };
  return { code: 'INTERNAL_ERROR', message: null, outcome: 'ERROR' };
}

/**
 * Creates an McpServer plus a kit bound to it.
 * opts.defaultPrincipal - principal id used when no AuthInfo is present (STDIO process trust).
 * opts.inProcess        - true when hosted inside the API process (enables tool-phase faults).
 */
export function createKit(serverId, meta, opts = {}) {
  const mcp = new McpServer(
    { name: `northstar-${serverId}`, title: meta.title, version: SERVER_VERSION },
    {
      capabilities: { logging: {}, tools: { listChanged: true }, resources: { listChanged: true, subscribe: Boolean(meta.subscribable) }, prompts: { listChanged: true } },
      instructions: meta.instructions
    }
  );

  function who(extra) {
    const id = extra?.authInfo?.clientId || opts.defaultPrincipal;
    return id ? principalById(id) : null;
  }

  async function run({ kind, name, target, scope, customerId, args, extra, handler }) {
    const traceCtx = extra?._meta?.[TRACE_META_KEY] || {};
    const collector = createSpanCollector(traceCtx);
    const principal = who(extra);
    let release = null;
    try {
      const value = await collector.span(`mcp.server ${serverId}/${name}`, 'SERVER', { serverId, toolName: name, attributes: { kind, principal: principal?.principalId || 'anonymous', transportSession: extra?.sessionId || 'stdio' } }, async serverSpan => {
        if (scope) requireScope(principal, scope);
        const cid = typeof customerId === 'function' ? customerId(args) : customerId;
        if (cid !== undefined && cid !== null) requireCustomerAccess(principal, cid);
        if (opts.inProcess) release = await applyToolFaults(serverId, name, { signal: extra?.signal, kind });
        return collector.span(`${kind} ${name}`, kind === 'tool' ? 'TOOL' : kind.toUpperCase(), { serverId, toolName: name, attributes: { args } }, async toolSpan => {
          const ctx = makeCtx({ mcp, serverId, name, extra, principal, collector, parentSpanId: toolSpan.spanId });
          return handler(ctx);
        }, serverSpan.spanId);
      });
      recordAudit({ traceId: collector.traceId, correlationId: traceCtx.correlationId, principal: principal?.principalId, serverId, operation: kind, target, args, outcome: 'SUCCESS' });
      return { ok: true, value, spans: collector.spans() };
    } catch (err) {
      const c = classify(err);
      const ref = collector.spans()[0]?.spanId || 'n/a';
      const message = c.message || `Internal error while executing ${name}. Reference: ${ref}.`;
      recordAudit({ traceId: collector.traceId, correlationId: traceCtx.correlationId, principal: principal?.principalId, serverId, operation: kind, target, args, outcome: c.outcome, detail: `${c.code}: ${err?.message || err}` });
      return { ok: false, code: c.code, message, spans: collector.spans() };
    } finally {
      release?.();
    }
  }

  const kit = {
    mcp, serverId, meta, registered: { tools: new Map(), resources: new Map(), prompts: new Map() }, originalShapes: new Map(),

    /** config: { title, description, inputSchema, outputSchema, annotations, scope, customerId(args), version } */
    tool(name, config, handler) {
      const { scope, customerId, version = '1.0.0', ...sdkConfig } = config;
      if (sdkConfig.inputSchema) kit.originalShapes.set(name, sdkConfig.inputSchema);
      const registered = mcp.registerTool(name, {
        ...sdkConfig,
        annotations: { readOnlyHint: true, openWorldHint: false, ...(sdkConfig.annotations || {}) },
        _meta: { 'northstar.bank/version': version, 'northstar.bank/scope': scope, 'northstar.bank/server': serverId }
      }, async (args, extra) => {
        const r = await run({ kind: 'tool', name, target: name, scope, customerId, args, extra, handler: ctx => handler(args, ctx) });
        const _meta = { [SPANS_META_KEY]: r.spans };
        if (!r.ok) return { isError: true, content: [{ type: 'text', text: `${r.code}: ${r.message}` }], _meta: { ..._meta, [ERROR_META_KEY]: { code: r.code } } };
        return { content: [{ type: 'text', text: JSON.stringify(r.value) }], structuredContent: r.value, _meta };
      });
      kit.registered.tools.set(name, registered);
      return registered;
    },

    /** Fixed-URI or templated resource. handler(ctx, uri, vars) -> object */
    resource(name, uriOrTemplate, metadata, { scope, customerId } = {}, handler) {
      const cb = async (uri, a, b) => {
        const vars = b === undefined ? {} : a;
        const extra = b === undefined ? a : b;
        const r = await run({ kind: 'resource', name, target: uri.href, scope, customerId: customerId ? customerId(vars) : undefined, args: { uri: uri.href, ...vars }, extra, handler: ctx => handler(ctx, uri, vars) });
        if (!r.ok) {
          const e = new Error(`${r.code}: ${r.message}`); e.code = -32002; throw e; // -32002: resource error per MCP spec
        }
        return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(r.value, null, 2) }], _meta: { [SPANS_META_KEY]: r.spans } };
      };
      const registered = mcp.registerResource(name, uriOrTemplate, { mimeType: 'application/json', ...metadata }, cb);
      kit.registered.resources.set(name, registered);
      return registered;
    },

    /** handler(args, ctx) -> { description?, messages } */
    prompt(name, config, handler) {
      const { scope, customerId, ...sdkConfig } = config;
      const registered = mcp.registerPrompt(name, sdkConfig, async (args, extra) => {
        const r = await run({ kind: 'prompt', name, target: name, scope, customerId: customerId ? customerId(args) : undefined, args, extra, handler: ctx => handler(args, ctx) });
        if (!r.ok) { const e = new Error(`${r.code}: ${r.message}`); throw e; }
        return { ...r.value, _meta: { [SPANS_META_KEY]: r.spans } };
      });
      kit.registered.prompts.set(name, registered);
      return registered;
    }
  };
  return kit;
}

function makeCtx({ mcp, serverId, name, extra, principal, collector, parentSpanId }) {
  const server = mcp.server;
  return {
    principal,
    pii: Boolean(principal?.principal?.pii),
    signal: extra?.signal,
    requireCustomer: id => requireCustomerAccess(principal, id),
    requireScope: scope => requireScope(principal, scope),
    db: (label, sql, params = [], fn) => collector.span(`db ${label}`, 'DB', { serverId, toolName: name, attributes: { statement: label } },
      async () => { if (extra?.signal?.aborted) throw Object.assign(new Error('Request cancelled'), { name: 'AbortError' }); return fn ? fn() : query(sql, params); }, parentSpanId),
    span: (label, kind, fn) => collector.span(label, kind, { serverId, toolName: name }, fn, parentSpanId),
    async log(level, data) {
      if (server.isMessageIgnored?.(level, extra?.sessionId)) return false;
      await extra?.sendNotification?.({ method: 'notifications/message', params: { level, logger: `northstar-${serverId}`, data } });
      return true;
    },
    async progress(progress, total, message) {
      const token = extra?._meta?.progressToken;
      if (token === undefined) return false;
      await extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress, total, message } });
      return true;
    },
    async sample(params, options = {}) {
      if (!server.getClientCapabilities()?.sampling) throw new CapabilityMissing('sampling');
      return collector.span('sampling/createMessage', 'SAMPLING', { serverId, toolName: name }, () =>
        server.createMessage(params, { relatedRequestId: extra?.requestId, timeout: options.timeout ?? 60000 }), parentSpanId);
    },
    async elicit(params, options = {}) {
      if (!server.getClientCapabilities()?.elicitation) throw new CapabilityMissing('elicitation');
      return collector.span('elicitation/create', 'ELICITATION', { serverId, toolName: name }, () =>
        server.elicitInput(params, { relatedRequestId: extra?.requestId, timeout: options.timeout ?? 120000 }), parentSpanId);
    },
    async listRoots(options = {}) {
      if (!server.getClientCapabilities()?.roots) throw new CapabilityMissing('roots');
      return collector.span('roots/list', 'ROOTS', { serverId, toolName: name }, () =>
        server.listRoots(undefined, { relatedRequestId: extra?.requestId, timeout: options.timeout ?? 10000 }), parentSpanId);
    }
  };
}
