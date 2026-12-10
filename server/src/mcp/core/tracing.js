// Distributed tracing for: user request -> agent -> MCP client -> MCP server -> tool -> DB.
//
// Two halves:
//  * createSpanCollector()  - used INSIDE an MCP server (in-process or a STDIO child). It only
//    collects finished spans; they travel back to the client in the result's _meta.
//  * tracer                 - used by the client side. Owns traces, merges remote spans and
//    persists every finished span to MySQL (mcp_trace_spans) in small batches.
//
// Trace context is propagated over MCP in request params._meta[TRACE_META_KEY].
import { randomBytes, randomUUID } from 'node:crypto';
import { redact } from './redact.js';

export const TRACE_META_KEY = 'northstar.bank/trace';
export const SPANS_META_KEY = 'northstar.bank/spans';

export const newTraceId = () => randomBytes(16).toString('hex');
export const newSpanId = () => randomBytes(8).toString('hex');
export const newCorrelationId = () => `corr-${randomUUID()}`;

function makeSpan({ traceId, parentSpanId = null, correlationId = null, name, kind, serverId = null, toolName = null, attributes = {} }) {
  return {
    traceId, spanId: newSpanId(), parentSpanId, correlationId, name, kind,
    serverId, toolName, status: 'RUNNING', error: null,
    startTime: new Date().toISOString(), endTime: null, latencyMs: null,
    attributes: redact(attributes), _t0: performance.now()
  };
}

function finish(span, { status = 'OK', error = null, attributes = {} } = {}) {
  if (span.status !== 'RUNNING') return span;
  span.status = status;
  span.error = error ? String(error?.message || error).slice(0, 1000) : null;
  span.endTime = new Date().toISOString();
  span.latencyMs = Math.round((performance.now() - span._t0) * 100) / 100;
  span.attributes = { ...span.attributes, ...redact(attributes) };
  return span;
}

const publicSpan = ({ _t0, ...rest }) => rest;

/** Server-side collector. ctx comes from request _meta; missing context starts a new trace. */
export function createSpanCollector(context = {}) {
  const traceId = context.traceId || newTraceId();
  const spans = [];
  async function span(name, kind, attrs, fn, parentSpanId) {
    const s = makeSpan({ traceId, parentSpanId: parentSpanId ?? context.spanId ?? null, correlationId: context.correlationId, name, kind, serverId: attrs?.serverId, toolName: attrs?.toolName, attributes: attrs?.attributes });
    spans.push(s);
    try {
      const result = await fn(s);
      finish(s, { attributes: attrs?.resultAttributes ? attrs.resultAttributes(result) : {} });
      return result;
    } catch (err) {
      finish(s, { status: 'ERROR', error: err });
      throw err;
    }
  }
  return { traceId, correlationId: context.correlationId, span, spans: () => spans.map(publicSpan) };
}

class Tracer {
  constructor() {
    this.traces = new Map();
    this.maxTraces = 400;
    this.queue = [];
    this.persistErrors = 0;
    this.lastPersistError = null;
    this.persist = null; // set by configurePersistence
    this.timer = null;
  }

  configurePersistence(fn) { this.persist = fn; }

  ensureTrace(traceId, correlationId, name) {
    let t = this.traces.get(traceId);
    if (!t) {
      t = { traceId, correlationId, name, startedAt: new Date().toISOString(), spans: [] };
      this.traces.set(traceId, t);
      if (this.traces.size > this.maxTraces) this.traces.delete(this.traces.keys().next().value);
    }
    return t;
  }

  startSpan(opts) {
    const traceId = opts.traceId || newTraceId();
    const correlationId = opts.correlationId || (opts.parentSpanId ? null : newCorrelationId());
    const trace = this.ensureTrace(traceId, correlationId, opts.name);
    const span = makeSpan({ ...opts, traceId, correlationId: correlationId || trace.correlationId });
    trace.spans.push(span);
    const tracer = this;
    return {
      span,
      get traceId() { return span.traceId; },
      get spanId() { return span.spanId; },
      get correlationId() { return span.correlationId; },
      context() { return { traceId: span.traceId, spanId: span.spanId, correlationId: span.correlationId }; },
      child(name, kind, extra = {}) {
        return tracer.startSpan({ ...extra, name, kind, traceId: span.traceId, parentSpanId: span.spanId, correlationId: span.correlationId });
      },
      end(result = {}) { finish(span, result); tracer.enqueue(span); return span; },
      fail(error, attributes = {}) { finish(span, { status: 'ERROR', error, attributes }); tracer.enqueue(span); return span; }
    };
  }

  /** Spans produced by an MCP server (returned in result _meta). */
  addRemoteSpans(spans = []) {
    for (const s of Array.isArray(spans) ? spans : []) {
      if (!s?.traceId || !s?.spanId) continue;
      const t = this.ensureTrace(s.traceId, s.correlationId, s.name);
      if (t.spans.some(x => x.spanId === s.spanId)) continue;
      const span = { ...s, attributes: redact(s.attributes || {}), remote: true };
      t.spans.push(span);
      this.enqueue(span);
    }
  }

  enqueue(span) {
    if (!this.persist) return;
    this.queue.push(publicSpan(span));
    if (!this.timer) this.timer = setTimeout(() => this.flush(), 400);
  }

  async flush() {
    this.timer = null;
    const batch = this.queue.splice(0, this.queue.length);
    if (!batch.length || !this.persist) return;
    try { await this.persist(batch); }
    catch (err) {
      // Tracing must never break or mask the request it describes. Record and move on.
      this.persistErrors++;
      this.lastPersistError = err.message;
    }
  }

  getTrace(traceId) {
    const t = this.traces.get(traceId);
    if (!t) return null;
    return { ...t, spans: t.spans.map(publicSpan).sort((a, b) => a.startTime.localeCompare(b.startTime)) };
  }

  listTraces(limit = 100) {
    return [...this.traces.values()].reverse().slice(0, limit).map(t => {
      const spans = t.spans;
      const root = spans.find(s => !s.parentSpanId) || spans[0];
      return {
        traceId: t.traceId, correlationId: t.correlationId, name: root?.name || t.name,
        startedAt: t.startedAt, spanCount: spans.length,
        status: spans.some(s => s.status === 'ERROR') ? 'ERROR' : spans.some(s => s.status === 'RUNNING') ? 'RUNNING' : 'OK',
        latencyMs: root?.latencyMs ?? null,
        servers: [...new Set(spans.map(s => s.serverId).filter(Boolean))],
        tools: [...new Set(spans.map(s => s.toolName).filter(Boolean))]
      };
    });
  }

  stats() { return { inMemoryTraces: this.traces.size, queued: this.queue.length, persistErrors: this.persistErrors, lastPersistError: this.lastPersistError }; }
}

export const tracer = new Tracer();
