// Isolated MCP clients for lab tests, so tests never disturb the UI's managed connections.
//  openHttpClient()     - real Streamable HTTP to the in-process host (/mcp/:serverId)
//  openIsolatedServer() - real MCP protocol over InMemoryTransport against a PRIVATE server
//                         instance (used when a test must mutate the server, e.g. list_changed)
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  CreateMessageRequestSchema, ElicitRequestSchema, ListRootsRequestSchema,
  LoggingMessageNotificationSchema, ResourceUpdatedNotificationSchema, ToolListChangedNotificationSchema
} from '@modelcontextprotocol/sdk/types.js';
import { InstrumentedTransport } from '../client/instrumentedTransport.js';
import { handleSampling } from '../client/samplingHandler.js';
import { tokenFor } from '../core/auth.js';
import { createBankingServer } from '../servers/catalog.js';
import { port } from '../runtime.js';

export const selfBaseUrl = () => process.env.MCP_SELF_BASE_URL || `http://127.0.0.1:${port}`;

function wire(client, opts, notes) {
  if (opts.capabilities?.sampling) client.setRequestHandler(CreateMessageRequestSchema, async req => { notes.sampling.push(req.params); return handleSampling(req.params, opts.samplingMode || 'deterministic'); });
  if (opts.capabilities?.elicitation) {
    client.setRequestHandler(ElicitRequestSchema, async req => {
      notes.elicitations.push(req.params);
      const next = (opts.elicitationAnswers || []).shift() || { action: 'cancel' };
      if (next.delayMs) await new Promise(r => setTimeout(r, next.delayMs));
      const { delayMs, ...answer } = next;
      return answer;
    });
  }
  if (opts.capabilities?.roots) client.setRequestHandler(ListRootsRequestSchema, async () => { notes.rootsRequests++; return { roots: opts.roots || [] }; });
  client.setNotificationHandler(LoggingMessageNotificationSchema, n => notes.logs.push(n.params));
  client.setNotificationHandler(ResourceUpdatedNotificationSchema, n => notes.resourceUpdates.push(n.params));
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => { notes.toolListChanged++; });
  client.onerror = e => notes.errors.push(e.message);
}

const caps = c => ({
  ...(c?.sampling ? { sampling: {} } : {}),
  ...(c?.elicitation ? { elicitation: { form: {} } } : {}),
  ...(c?.roots ? { roots: { listChanged: true } } : {})
});

const newNotes = () => ({ logs: [], resourceUpdates: [], toolListChanged: 0, sampling: [], elicitations: [], rootsRequests: 0, errors: [] });

/** opts: { principal, token, capabilities, samplingMode, elicitationAnswers, roots, url } */
export async function openHttpClient(serverId, opts = {}) {
  const notes = newNotes();
  const token = opts.token !== undefined ? opts.token : tokenFor(opts.principal || 'lab_admin');
  const inner = new StreamableHTTPClientTransport(new URL(opts.url || `${selfBaseUrl()}/mcp/${serverId}`), {
    requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : {}
  });
  const transport = new InstrumentedTransport(inner, `test:${serverId}`);
  const client = new Client({ name: 'mcp-lab-test-client', version: '1.0.0' }, { capabilities: caps(opts.capabilities) });
  wire(client, opts, notes);
  await client.connect(transport, { timeout: opts.timeoutMs ?? 10000 });
  return {
    client, transport, notes,
    async close() { try { await transport.terminateSession(); } catch { /* ignore */ } try { await client.close(); } catch { /* ignore */ } }
  };
}

/** Private server instance + client over InMemoryTransport (still the full MCP protocol). */
export async function openIsolatedServer(serverId, opts = {}) {
  const notes = newNotes();
  const kit = createBankingServer(serverId, { defaultPrincipal: opts.principal || 'lab_admin', inProcess: false });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await kit.mcp.connect(serverSide);
  const transport = new InstrumentedTransport(clientSide, `isolated:${serverId}`);
  const client = new Client({ name: 'mcp-lab-isolated-client', version: '1.0.0' }, { capabilities: caps(opts.capabilities) });
  wire(client, opts, notes);
  await client.connect(transport);
  return { kit, client, transport, notes, async close() { try { await client.close(); } catch { /* ignore */ } try { await kit.mcp.close(); } catch { /* ignore */ } } };
}
