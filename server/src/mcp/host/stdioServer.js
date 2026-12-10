// STDIO entry point for one banking MCP server.
//   node src/mcp/host/stdioServer.js <serverId>
// Environment:
//   MCP_STDIO_PRINCIPAL   principal this process acts for (default banking_agent)
//   MCP_STDIO_FAULT       test-only faults: malformed_json | crash_on_call | slow_start
//   MCP_STDIO_DISABLE_GUARD=1  demonstrate stdout pollution (transport test only)
import './stdioGuard.js'; // keep first: protects stdout before any other module logs
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createBankingServer, SERVER_IDS } from '../servers/catalog.js';
import { PRINCIPALS } from '../core/auth.js';
import { pool } from '../../db.js';

const serverId = process.argv[2];
if (!SERVER_IDS.includes(serverId)) {
  process.stderr.write(`Usage: node stdioServer.js <${SERVER_IDS.join('|')}>\n`);
  process.exit(2);
}
const principal = process.env.MCP_STDIO_PRINCIPAL || 'banking_agent';
if (!PRINCIPALS[principal]) { process.stderr.write(`Unknown MCP_STDIO_PRINCIPAL ${principal}\n`); process.exit(2); }

const fault = process.env.MCP_STDIO_FAULT || '';
if (fault === 'slow_start') await new Promise(r => setTimeout(r, 4000));

const kit = createBankingServer(serverId, { defaultPrincipal: principal, inProcess: false });
const transport = new StdioServerTransport();

if (fault === 'malformed_json' || fault === 'crash_on_call') {
  const send = transport.send.bind(transport);
  let triggered = false;
  transport.send = async message => {
    const isToolResult = message && 'result' in message && message.result && ('content' in message.result || 'isError' in message.result);
    if (isToolResult && !triggered) {
      triggered = true;
      if (fault === 'crash_on_call') { process.stderr.write('Injected crash before responding\n'); process.exit(17); }
      process.stdout.write('{"jsonrpc":"2.0","id":' + JSON.stringify(message.id) + ',"result": THIS IS NOT JSON}\n');
      return;
    }
    return send(message);
  };
}

async function shutdown(code = 0) {
  try { await kit.mcp.close(); } catch { /* ignore */ }
  try { await pool.end(); } catch { /* ignore */ }
  process.exit(code);
}
process.stdin.on('close', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));

await kit.mcp.connect(transport);
process.stderr.write(`[stdio] ${serverId} MCP server ready (principal=${principal}, pid=${process.pid})\n`);
