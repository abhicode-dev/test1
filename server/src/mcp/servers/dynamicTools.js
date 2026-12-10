// Runtime tool mutations for Dynamic Tool Discovery testing (in-process servers only).
// Every mutation is applied to all live sessions of a server via the SDK's RegisteredTool
// API (update/remove), which makes the SDK emit notifications/tools/list_changed. Mutations are
// stored so that sessions created later see the same tool surface.
import { z } from 'zod';
import { bankingData } from '../data/bankingData.js';
import { customerId } from './schemas.js';

const mutations = new Map(); // serverId -> [mutation]
let liveKitsFn = () => [];
export function bindLiveKits(fn) { liveKitsFn = fn; }

export const MUTATION_TYPES = {
  add_tool: 'Add tool get_loan_eligibility_preview (loans server)',
  remove_tool: 'Remove a tool',
  change_description: 'Change a tool description',
  add_required_param: 'Add a new REQUIRED parameter "channel" (breaking)',
  change_param_type: 'Change customer_id type from integer to string (breaking)',
  bump_version: 'Change the tool version in _meta'
};

function originalShape(kit, toolName) {
  const shape = kit.originalShapes?.get(toolName);
  if (!shape) throw Object.assign(new Error(`Tool ${toolName} has no stored input shape on ${kit.serverId}`), { status: 400 });
  return shape;
}

function applyOne(kit, m) {
  const tools = kit.registered.tools;
  if (m.type === 'add_tool') {
    if (tools.has('get_loan_eligibility_preview')) return;
    kit.tool('get_loan_eligibility_preview', {
      title: 'Loan eligibility preview (EXPERIMENTAL, added at runtime)',
      description: 'Experimental: counts a customer\'s open applications. Informational only; not a credit decision.',
      inputSchema: { customer_id: customerId },
      outputSchema: { customer_id: z.number().int(), open_applications: z.number().int(), note: z.string() },
      scope: 'loans:read', customerId: a => a.customer_id, version: '0.1.0-experimental'
    }, async ({ customer_id }, ctx) => {
      const loans = await bankingData.getCustomerLoans(ctx.db, customer_id);
      return { customer_id, open_applications: loans.filter(l => ['SUBMITTED', 'UNDER_REVIEW'].includes(l.status)).length, note: 'Preview only. A human reviewer makes every decision.' };
    });
    return;
  }
  const tool = tools.get(m.toolName);
  if (!tool) return; // already removed in this session
  switch (m.type) {
    case 'remove_tool': tool.remove(); tools.delete(m.toolName); break;
    case 'change_description': tool.update({ description: m.description || `${tool.description} (revised ${new Date().toISOString()})` }); break;
    case 'add_required_param': tool.update({ paramsSchema: { ...originalShape(kit, m.toolName), channel: z.enum(['branch', 'phone', 'digital']).describe('NEW required parameter') } }); break;
    case 'change_param_type': {
      const shape = { ...originalShape(kit, m.toolName) };
      if (!shape.customer_id) throw Object.assign(new Error(`${m.toolName} has no customer_id parameter`), { status: 400 });
      shape.customer_id = z.string().describe('Customer ID as STRING (breaking type change)');
      tool.update({ paramsSchema: shape });
      break;
    }
    case 'bump_version': tool.update({ _meta: { ...(tool._meta || {}), 'northstar.bank/version': m.version || '2.0.0' } }); break;
    default: throw Object.assign(new Error(`Unknown mutation ${m.type}`), { status: 400 });
  }
}

export function applyMutation(serverId, mutation) {
  if (!MUTATION_TYPES[mutation.type]) throw Object.assign(new Error(`Unknown mutation type ${mutation.type}`), { status: 400 });
  if (mutation.type === 'add_tool' && serverId !== 'loans') throw Object.assign(new Error('add_tool is available on the loans server'), { status: 400 });
  if (mutation.type !== 'add_tool' && !mutation.toolName) throw Object.assign(new Error('toolName is required'), { status: 400 });
  const m = { ...mutation, appliedAt: new Date().toISOString() };
  const kits = liveKitsFn(serverId);
  for (const kit of kits) applyOne(kit, m);
  mutations.set(serverId, [...(mutations.get(serverId) || []), m]);
  return { mutation: m, sessionsUpdated: kits.length };
}

export function applyStoredMutations(kit) {
  for (const m of mutations.get(kit.serverId) || []) applyOne(kit, m);
}

export function listMutations() { return Object.fromEntries(mutations); }
export function clearMutations(serverId) { if (serverId) mutations.delete(serverId); else mutations.clear(); }
