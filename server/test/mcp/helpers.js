// Starts a private Express app that mounts the real MCP endpoint, so suites run the full
// Streamable HTTP protocol without depending on the dev server. Uses the configured MySQL DB.
import express from 'express';

export async function startMcpTestServer() {
  const port = 3200 + Math.floor(Math.random() * 500);
  process.env.MCP_SELF_BASE_URL = `http://127.0.0.1:${port}`;
  const { host, shutdownMcp } = await import('../../src/mcp/runtime.js');
  const { pool } = await import('../../src/db.js');
  const app = express();
  app.use(express.json());
  app.all('/mcp/:serverId', (req, res) => host.handle(req, res, req.params.serverId, req.body).catch(() => { if (!res.headersSent) res.status(500).end(); }));
  const server = await new Promise(resolve => { const s = app.listen(port, '127.0.0.1', () => resolve(s)); });
  return {
    port,
    async stop() { await shutdownMcp(); server.closeAllConnections?.(); server.close(); await pool.end(); }
  };
}

/** Asserts a suite result has no failures and prints a compact table for the test log. */
export function summarise(t, result) {
  for (const r of result.results) t.diagnostic(`${r.status.padEnd(10)} ${r.testId} ${r.name} | ${String(r.actual).slice(0, 140)}`);
  return result.results.filter(r => r.status === 'FAIL').map(r => `${r.testId}: ${r.actual}`);
}
