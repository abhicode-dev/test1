// Standalone Streamable HTTP test fixture (plain node:http, NOT a second Express app).
// The transport tests spawn it as a child process so they can genuinely stop, restart and
// break an HTTP MCP server without touching the main API process.
//   node src/mcp/host/fixtureHttpHost.js
// Environment:
//   MCP_FIXTURE_PORT     port (default 3101)
//   MCP_FIXTURE_TOKEN    bearer token accepted for principal lab_admin (required, >= 16 chars)
//   MCP_FIXTURE_MODE     normal | malformed  (malformed: answers tools/call with invalid JSON)
import '../host/stdioGuard.js';
import http from 'node:http';
import { createSessionHost } from './sessionHost.js';
import { pool } from '../../db.js';

const port = Number(process.env.MCP_FIXTURE_PORT || 3101);
const token = process.env.MCP_FIXTURE_TOKEN || '';
const mode = process.env.MCP_FIXTURE_MODE || 'normal';
if (token.length < 16) { process.stderr.write('MCP_FIXTURE_TOKEN (>=16 chars) is required\n'); process.exit(2); }

const host = createSessionHost({
  inProcess: false,
  applyHostFaults: false,
  resolveAuth: t => (t === token ? { principalId: 'lab_admin' } : null)
});

const server = http.createServer(async (req, res) => {
  const match = req.url.match(/^\/mcp\/([a-z_]+)/);
  if (!match) { res.writeHead(404).end(); return; }
  let body;
  if (req.method === 'POST') {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'); }
    catch { res.writeHead(400, { 'Content-Type': 'application/json' }).end('{"jsonrpc":"2.0","error":{"code":-32700,"message":"Parse error"},"id":null}'); return; }
    if (mode === 'malformed' && body?.method === 'tools/call') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"jsonrpc":"2.0","id":' + JSON.stringify(body.id) + ',"result":{ this is not json');
      return;
    }
  }
  try { await host.handle(req, res, match[1], body); }
  catch (e) { if (!res.headersSent) res.writeHead(500).end(); process.stderr.write(`fixture error: ${e.message}\n`); }
});

server.listen(port, '127.0.0.1', () => process.stderr.write(`[fixture] MCP HTTP fixture on http://127.0.0.1:${port} mode=${mode} pid=${process.pid}\n`));

async function shutdown() {
  host.stop();
  await host.closeServerSessions();
  server.close();
  try { await pool.end(); } catch { /* ignore */ }
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
