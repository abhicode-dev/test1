// Catalog of the 9 banking MCP servers + registry of live in-process instances.
// One McpServer instance exists per client session (Streamable HTTP is session-based); the
// registry lets the lab apply dynamic tool changes and subscription notifications to all of them.
import { createKit } from './kit.js';
import * as customer from './customerServer.js';
import * as loans from './loansServer.js';
import * as credit from './creditServer.js';
import * as interestFees from './interestFeesServer.js';
import * as budget from './budgetServer.js';
import * as policy from './policyServer.js';
import * as payments from './paymentsServer.js';
import * as fraud from './fraudServer.js';
import * as compliance from './complianceServer.js';
import { applyStoredMutations, bindLiveKits } from './dynamicTools.js';

export const SERVER_MODULES = { customer, loans, credit, interest_fees: interestFees, budget, policy, payments, fraud, compliance };
export const SERVER_IDS = Object.keys(SERVER_MODULES);

const live = new Map(SERVER_IDS.map(id => [id, new Set()]));

export function serverMeta(serverId) {
  const m = SERVER_MODULES[serverId]?.meta;
  if (!m) throw Object.assign(new Error(`Unknown MCP server: ${serverId}`), { status: 404 });
  return m;
}

/** Builds a fully registered server. opts: { defaultPrincipal, inProcess } */
export function createBankingServer(serverId, opts = {}) {
  const mod = SERVER_MODULES[serverId];
  if (!mod) throw Object.assign(new Error(`Unknown MCP server: ${serverId}`), { status: 404 });
  const kit = createKit(serverId, mod.meta, opts);
  mod.register(kit);
  if (opts.inProcess) {
    applyStoredMutations(kit);
    live.get(serverId).add(kit);
  }
  return kit;
}

export function releaseServer(kit) { live.get(kit.serverId)?.delete(kit); }
export function liveKits(serverId) { return [...(live.get(serverId) || [])]; }
bindLiveKits(liveKits);

export function liveSessionCounts() { return Object.fromEntries(SERVER_IDS.map(id => [id, live.get(id).size])); }
