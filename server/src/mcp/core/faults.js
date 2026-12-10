// Fault injection registry. Faults are scoped to one server (optionally one tool) and live
// only in memory: they never touch MySQL data and disappear on restart.
//
// phase 'host'   -> applied by the Streamable HTTP host before MCP processing
// phase 'tool'   -> applied inside the in-process server's tool wrapper
// phase 'client' -> applied by the client's fault-injecting transport wrapper (works for
//                   STDIO and HTTP because the client always runs in the API process)
// phase 'dynamic'-> mutates the live tool definitions (handled by servers/dynamicTools.js)
import { randomUUID } from 'node:crypto';

export const FAULT_TYPES = Object.freeze({
  slow_server:            { phase: 'tool',   label: 'Slow MCP server',          defaults: { delayMs: 3000 }, description: 'Tool handler sleeps before responding.' },
  delayed_response:       { phase: 'tool',   label: 'Delayed response (jitter)', defaults: { minDelayMs: 400, maxDelayMs: 2500 }, description: 'Random delay per call.' },
  server_unavailable:     { phase: 'host',   label: 'Server unavailable',       defaults: {}, description: 'HTTP host answers 503 before MCP processing.' },
  connection_dropped:     { phase: 'host',   label: 'Connection dropped',       defaults: {}, description: 'HTTP host destroys the socket mid-request.' },
  tool_execution_error:   { phase: 'tool',   label: 'Tool execution error',     defaults: { message: 'Injected downstream failure' }, description: 'Tool throws; MCP returns isError=true.' },
  resource_unavailable:   { phase: 'tool',   label: 'Resource unavailable',     defaults: {}, description: 'resources/read fails for this server.' },
  concurrency_limit:      { phase: 'tool',   label: 'Concurrency limit',        defaults: { maxInFlight: 2 }, description: 'Calls above N in flight are rejected.' },
  invalid_tool_response:  { phase: 'client', label: 'Invalid tool response',    defaults: {}, description: 'Result content replaced with a non-array.' },
  malformed_json:         { phase: 'client', label: 'Malformed JSON',           defaults: {}, description: 'Response frame replaced by unparseable bytes.' },
  missing_required_field: { phase: 'client', label: 'Missing required field',   defaults: {}, description: 'A required structuredContent field is removed.' },
  unexpected_response_type:{ phase: 'client', label: 'Unexpected response type', defaults: {}, description: 'A structuredContent field changes type.' },
  duplicate_response:     { phase: 'client', label: 'Duplicate response',       defaults: {}, description: 'The same JSON-RPC response is delivered twice.' },
  stale_replica_data:     { phase: 'client', label: 'Stale replica data',       defaults: {}, description: 'Array results lose their newest item and counts drop by one (simulated read-replica lag) - creates cross-server inconsistency.' },
  tool_schema_changed:    { phase: 'dynamic',label: 'Tool schema changed',      defaults: {}, description: 'Live tool gains a new required parameter.' },
  tool_removed:           { phase: 'dynamic',label: 'Tool removed',             defaults: {}, description: 'Live tool is removed; list_changed is sent.' }
});

const faults = new Map(); // id -> fault
const inFlight = new Map(); // serverId -> count

export function enableFault({ type, serverId, toolName = null, config = {} }) {
  const def = FAULT_TYPES[type];
  if (!def) throw Object.assign(new Error(`Unknown fault type: ${type}`), { status: 400 });
  if (!serverId) throw Object.assign(new Error('serverId is required'), { status: 400 });
  const fault = { id: randomUUID(), type, phase: def.phase, serverId, toolName, config: { ...def.defaults, ...config }, enabledAt: new Date().toISOString(), hits: 0 };
  faults.set(fault.id, fault);
  return fault;
}

export function disableFault(id) { const f = faults.get(id); faults.delete(id); return f || null; }
export function disableAllFaults(serverId) {
  for (const [id, f] of faults) if (!serverId || f.serverId === serverId) faults.delete(id);
}
export function listFaults() { return [...faults.values()]; }

export function activeFaults(serverId, phase, toolName = null) {
  return [...faults.values()].filter(f => f.serverId === serverId && f.phase === phase && (!f.toolName || !toolName || f.toolName === toolName));
}

const injected = message => Object.assign(new Error(message), { code: 'INJECTED_FAULT', expose: true });

export function hit(fault) { fault.hits++; return fault; }

export const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener?.('abort', () => { clearTimeout(t); reject(Object.assign(new Error('Request cancelled'), { name: 'AbortError' })); }, { once: true });
});

/** Applied by the tool wrapper of in-process servers. Returns a release() for concurrency tracking. */
export async function applyToolFaults(serverId, toolName, { signal, kind = 'tool' } = {}) {
  const list = activeFaults(serverId, 'tool', toolName);
  let counted = false;
  for (const f of list) {
    if (f.type === 'concurrency_limit') {
      const n = (inFlight.get(serverId) || 0) + 1;
      inFlight.set(serverId, n); counted = true;
      if (n > f.config.maxInFlight) { hit(f); inFlight.set(serverId, n - 1); throw injected(`Server busy: concurrency limit ${f.config.maxInFlight} exceeded`); }
    }
  }
  const release = () => { if (counted) inFlight.set(serverId, Math.max(0, (inFlight.get(serverId) || 1) - 1)); };
  try {
    for (const f of list) {
      if (f.type === 'slow_server') { hit(f); await sleep(f.config.delayMs, signal); }
      if (f.type === 'delayed_response') { hit(f); await sleep(f.config.minDelayMs + Math.random() * (f.config.maxDelayMs - f.config.minDelayMs), signal); }
      if (f.type === 'tool_execution_error' && kind === 'tool') { hit(f); throw injected(f.config.message); }
      if (f.type === 'resource_unavailable' && kind === 'resource') { hit(f); throw injected('Resource temporarily unavailable (injected fault)'); }
    }
  } catch (e) { release(); throw e; }
  return release;
}
