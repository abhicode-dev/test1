// Singleton MCP runtime for the API process: Streamable HTTP session host, client manager
// and tracer persistence. server.js calls mountMcp(app) once.
import { createSessionHost } from './host/sessionHost.js';
import { McpClientManager } from './client/clientManager.js';
import { tracer } from './core/tracing.js';
import { persistSpans } from './core/store.js';

export const port = Number(process.env.PORT || 3001);
export const host = createSessionHost({ inProcess: true });
export const manager = new McpClientManager({ baseUrl: process.env.MCP_SELF_BASE_URL || `http://127.0.0.1:${port}` });

tracer.configurePersistence(persistSpans);

export async function shutdownMcp() {
  await manager.closeAll();
  await host.closeServerSessions();
  host.stop();
  await tracer.flush();
}
