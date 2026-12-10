// Transport decorator used by the MCP client manager. It wraps a real SDK transport
// (StdioClientTransport or StreamableHTTPClientTransport) and:
//   * records the actual JSON-RPC frames in both directions (shown in the Tools Explorer)
//   * captures the negotiated protocol version (setProtocolVersion is called by Client.connect)
//   * applies client-phase faults to tools/call responses (malformed, duplicate, schema drift)
import { activeFaults, hit } from '../core/faults.js';
import { TRACE_META_KEY } from '../core/tracing.js';
import { redact } from '../core/redact.js';

export class InstrumentedTransport {
  constructor(inner, serverId, { maxFrames = 400 } = {}) {
    this.inner = inner;
    this.serverId = serverId;
    this.frames = [];
    this.maxFrames = maxFrames;
    this.outgoing = new Map(); // request id -> { method, toolName, spanId }
    this.bySpan = new Map();   // client span id -> { request, response }
    this.negotiatedProtocolVersion = null;
    this.faultEvents = [];
    inner.onmessage = (message, extra) => this.#incoming(message, extra);
    inner.onclose = () => this.onclose?.();
    inner.onerror = err => this.onerror?.(err);
  }

  get sessionId() { return this.inner.sessionId; }
  get protocolVersion() { return this.inner.protocolVersion ?? this.negotiatedProtocolVersion; }
  get pid() { return this.inner.pid ?? null; }
  get stderr() { return this.inner.stderr ?? null; }

  setProtocolVersion(version) {
    this.negotiatedProtocolVersion = version;
    this.inner.setProtocolVersion?.(version);
  }

  start() { return this.inner.start(); }
  close() { return this.inner.close(); }
  terminateSession() { return this.inner.terminateSession?.(); }

  #record(direction, message) {
    this.frames.push({ direction, at: new Date().toISOString(), message: redact(message) });
    if (this.frames.length > this.maxFrames) this.frames.shift();
  }

  async send(message, options) {
    this.#record('out', message);
    if ('id' in message && message.method) {
      const spanId = message.params?._meta?.[TRACE_META_KEY]?.spanId;
      this.outgoing.set(message.id, { method: message.method, toolName: message.params?.name, spanId });
      if (spanId) this.bySpan.set(spanId, { request: redact(message), response: null });
      if (this.bySpan.size > 300) this.bySpan.delete(this.bySpan.keys().next().value);
    }
    return this.inner.send(message, options);
  }

  #deliver(message, extra) {
    this.#record('in', message);
    this.onmessage?.(message, extra);
  }

  #incoming(message, extra) {
    const isResponse = message && 'id' in message && ('result' in message || 'error' in message) && !message.method;
    const req = isResponse ? this.outgoing.get(message.id) : null;
    if (req) {
      this.outgoing.delete(message.id);
      if (req.spanId && this.bySpan.has(req.spanId)) this.bySpan.get(req.spanId).response = redact(message);
    }
    if (req?.method === 'tools/call' && message.result) {
      for (const f of activeFaults(this.serverId, 'client', req.toolName)) {
        hit(f);
        this.faultEvents.push({ type: f.type, toolName: req.toolName, at: new Date().toISOString() });
        switch (f.type) {
          case 'malformed_json':
            // The bytes on the wire could not be parsed: surface a parse error and drop the frame,
            // exactly as the SDK's ReadBuffer/JSON.parse failure would.
            this.#record('in', { malformed: '{"jsonrpc":"2.0","id":' + message.id + ',"result": <<garbage>>' });
            this.onerror?.(new SyntaxError(`Malformed JSON-RPC frame from ${this.serverId} (injected fault)`));
            return;
          case 'invalid_tool_response':
            message = { ...message, result: { ...message.result, content: 'this should be an array' } };
            break;
          case 'missing_required_field': {
            const sc = message.result.structuredContent;
            if (sc && typeof sc === 'object') { const [first] = Object.keys(sc); const { [first]: _removed, ...rest } = sc; message = { ...message, result: { ...message.result, structuredContent: rest } }; }
            break;
          }
          case 'unexpected_response_type': {
            const sc = message.result.structuredContent;
            if (sc && typeof sc === 'object') { const [first] = Object.keys(sc); message = { ...message, result: { ...message.result, structuredContent: { ...sc, [first]: typeof sc[first] === 'string' ? 12345 : 'unexpected-string' } } }; }
            break;
          }
          case 'stale_replica_data': {
            const sc = message.result.structuredContent;
            if (sc && typeof sc === 'object') {
              const stale = { ...sc };
              for (const [k, v] of Object.entries(sc)) if (Array.isArray(v) && v.length) { stale[k] = v.slice(0, -1); if (typeof sc.count === 'number') stale.count = sc.count - 1; }
              message = { ...message, result: { ...message.result, structuredContent: stale, content: [{ type: 'text', text: JSON.stringify(stale) }] } };
            }
            break;
          }
          case 'duplicate_response': {
            const copy = structuredClone(message);
            setTimeout(() => this.#deliver(copy, extra), 25);
            break;
          }
          default: break;
        }
      }
    }
    this.#deliver(message, extra);
  }

  framesForSpan(spanId) { return this.bySpan.get(spanId) || null; }
  recentFrames(limit = 100) { return this.frames.slice(-limit); }
}
