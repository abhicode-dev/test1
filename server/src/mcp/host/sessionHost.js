// Stateful Streamable HTTP hosting for the banking MCP servers (SDK StreamableHTTPServerTransport).
// Used by the Express mount (/mcp/:serverId, httpRouter.js) and by the standalone fixture host.
//
// Per request:
//   1. host-phase faults (503 / dropped socket)          - only when faults are enabled
//   2. bearer-token authentication -> req.auth (AuthInfo) - 401 before any MCP processing
//   3. session routing by Mcp-Session-Id; sessions are bound to the authenticating principal
//   4. new session on an `initialize` POST: one McpServer + one transport per session
import { randomUUID } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { createBankingServer, releaseServer, SERVER_IDS } from '../servers/catalog.js';
import { resolveToken, toAuthInfo } from '../core/auth.js';
import { activeFaults, hit } from '../core/faults.js';

const IDLE_MS = 30 * 60 * 1000;

function jsonRpcError(res, status, code, message, extraHeaders = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...extraHeaders });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }));
}

export function createSessionHost({ inProcess = true, applyHostFaults = true, resolveAuth = resolveToken } = {}) {
  const sessions = new Map(); // sessionId -> { transport, kit, serverId, principalId, createdAt, lastSeen }

  async function closeSession(id) {
    const s = sessions.get(id);
    if (!s) return false;
    sessions.delete(id);
    releaseServer(s.kit);
    try { await s.transport.close(); } catch { /* already closed */ }
    try { await s.kit.mcp.close(); } catch { /* already closed */ }
    return true;
  }

  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [id, s] of sessions) if (now - s.lastSeen > IDLE_MS) closeSession(id);
  }, 60_000);
  sweeper.unref();

  async function handle(req, res, serverId, body) {
    if (!SERVER_IDS.includes(serverId)) return jsonRpcError(res, 404, -32601, `Unknown MCP server "${serverId}"`);

    if (applyHostFaults) {
      for (const f of activeFaults(serverId, 'host')) {
        hit(f);
        if (f.type === 'server_unavailable') return jsonRpcError(res, 503, -32000, 'Service unavailable (injected fault)', { 'Retry-After': '1' });
        if (f.type === 'connection_dropped') { req.socket.destroy(); return; }
      }
    }

    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
    if (!token) return jsonRpcError(res, 401, -32001, 'Authentication required: missing bearer token', { 'WWW-Authenticate': 'Bearer realm="northstar-mcp"' });
    const who = resolveAuth(token);
    if (!who) return jsonRpcError(res, 401, -32001, 'Authentication failed: invalid bearer token', { 'WWW-Authenticate': 'Bearer realm="northstar-mcp", error="invalid_token"' });
    req.auth = toAuthInfo(token, who.principalId);

    const sid = req.headers['mcp-session-id'];
    if (sid) {
      const s = sessions.get(sid);
      if (!s || s.serverId !== serverId) return jsonRpcError(res, 404, -32001, 'Session not found');
      if (s.principalId !== who.principalId) return jsonRpcError(res, 403, -32001, 'Session belongs to a different principal');
      s.lastSeen = Date.now();
      await s.transport.handleRequest(req, res, body);
      if (req.method === 'DELETE') await closeSession(sid);
      return;
    }

    if (req.method !== 'POST' || !isInitializeRequest(body)) {
      return jsonRpcError(res, 400, -32000, 'Bad Request: no valid session ID provided');
    }

    const kit = createBankingServer(serverId, { inProcess });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: id => sessions.set(id, { transport, kit, serverId, principalId: who.principalId, createdAt: new Date().toISOString(), lastSeen: Date.now() })
    });
    transport.onclose = () => { if (transport.sessionId) { sessions.delete(transport.sessionId); releaseServer(kit); } };
    await kit.mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  return {
    handle,
    sessions,
    closeSession,
    async closeServerSessions(serverId) {
      let n = 0;
      for (const [id, s] of sessions) if (!serverId || s.serverId === serverId) { await closeSession(id); n++; }
      return n;
    },
    kitsFor: serverId => [...sessions.values()].filter(s => s.serverId === serverId).map(s => s.kit),
    describe: () => [...sessions.entries()].map(([id, s]) => ({ sessionId: id, serverId: s.serverId, principalId: s.principalId, createdAt: s.createdAt, lastSeen: new Date(s.lastSeen).toISOString() })),
    stop() { clearInterval(sweeper); }
  };
}
