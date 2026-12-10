// MCP contract & schema testing.
//  * lintTool()        - contract rules for one discovered tool definition
//  * diffTool()        - classifies changes between two definitions as BREAKING / NON_BREAKING / INFO
//  * baselines         - snapshots of discovered definitions stored in mcp_tool_registry
//  * previewChange()   - applies a mutation to a PRIVATE server instance and diffs it against
//                        the live definition (contract comparison without touching live servers)
import { createHash } from 'node:crypto';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { manager } from '../runtime.js';
import { SERVER_IDS } from '../servers/catalog.js';
import { saveToolSnapshot, getBaselines } from '../core/store.js';
import { openIsolatedServer } from './testClients.js';
import { runSuite, check } from './runner.js';
import { z } from 'zod';

const ajv = new AjvJsonSchemaValidator();

const canonical = v => (Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v);
export const contractOf = t => canonical({ name: t.name, description: t.description, inputSchema: t.inputSchema, outputSchema: t.outputSchema || null, annotations: t.annotations || null, version: t._meta?.['northstar.bank/version'] || null });
export const hashTool = t => createHash('sha256').update(JSON.stringify(contractOf(t))).digest('hex');

const typeOf = s => s?.type ?? (s?.enum ? 'enum' : s?.anyOf ? 'anyOf' : s?.oneOf ? 'oneOf' : 'unspecified');

export function lintTool(t) {
  const findings = [];
  const add = (rule, ok, detail, severity = 'MEDIUM') => findings.push({ rule, ok, detail, severity });
  add('name_format', /^[a-z][a-z0-9_]{2,63}$/.test(t.name), `name "${t.name}" should be snake_case, 3-64 chars`);
  add('description_present', (t.description || '').trim().length >= 20, `description length ${(t.description || '').length} (min 20)`);
  add('input_schema_object', t.inputSchema?.type === 'object', `inputSchema.type = ${t.inputSchema?.type}`, 'HIGH');
  const props = t.inputSchema?.properties || {};
  const required = t.inputSchema?.required || [];
  add('required_declared', required.every(r => r in props), `required not in properties: ${required.filter(r => !(r in props)).join(', ') || 'none'}`, 'HIGH');
  add('property_types', Object.values(props).every(p => typeOf(p) !== 'unspecified'), `untyped properties: ${Object.entries(props).filter(([, p]) => typeOf(p) === 'unspecified').map(([k]) => k).join(', ') || 'none'}`);
  add('additional_properties_policy', true, `additionalProperties = ${JSON.stringify(t.inputSchema?.additionalProperties ?? 'not declared (unknown args are stripped by the server)')}`, 'INFO');
  add('output_schema_declared', Boolean(t.outputSchema), 'outputSchema declared (structured output contract)', 'HIGH');
  if (t.outputSchema) {
    let compiles = true; let err = '';
    try { ajv.getValidator(t.outputSchema); } catch (e) { compiles = false; err = e.message; }
    add('output_schema_valid', compiles && t.outputSchema.type === 'object', compiles ? 'compiles with Ajv' : err, 'HIGH');
  }
  const sensitive = t.name.startsWith('request_');
  add('annotations_consistent', sensitive ? t.annotations?.readOnlyHint === false : t.annotations?.readOnlyHint !== false, `readOnlyHint=${t.annotations?.readOnlyHint} for ${sensitive ? 'state-changing' : 'read'} tool`, 'HIGH');
  add('version_declared', Boolean(t._meta?.['northstar.bank/version']), `version ${t._meta?.['northstar.bank/version'] || 'missing'}`, 'LOW');
  return { tool: t.name, passed: findings.every(f => f.ok || f.severity === 'INFO'), findings };
}

function diffSchema(prefix, before = {}, after = {}, direction) {
  const changes = [];
  const bp = before?.properties || {}; const ap = after?.properties || {};
  const br = new Set(before?.required || []); const ar = new Set(after?.required || []);
  for (const k of Object.keys(bp)) {
    if (!(k in ap)) changes.push({ path: `${prefix}.${k}`, change: 'property removed', breaking: true });
    else {
      if (JSON.stringify(typeOf(bp[k])) !== JSON.stringify(typeOf(ap[k]))) changes.push({ path: `${prefix}.${k}`, change: `type ${typeOf(bp[k])} -> ${typeOf(ap[k])}`, breaking: true });
      if (bp[k].enum && ap[k].enum) {
        const removed = bp[k].enum.filter(v => !ap[k].enum.includes(v));
        const added = ap[k].enum.filter(v => !bp[k].enum.includes(v));
        if (removed.length) changes.push({ path: `${prefix}.${k}`, change: `enum values removed: ${removed}`, breaking: true });
        if (added.length) changes.push({ path: `${prefix}.${k}`, change: `enum values added: ${added}`, breaking: direction === 'output' });
      }
    }
  }
  for (const k of Object.keys(ap)) if (!(k in bp)) changes.push({ path: `${prefix}.${k}`, change: `property added${ar.has(k) ? ' (REQUIRED)' : ' (optional)'}`, breaking: direction === 'input' && ar.has(k) });
  for (const k of ar) if (!br.has(k) && k in bp) changes.push({ path: `${prefix}.${k}`, change: 'became required', breaking: direction === 'input' });
  for (const k of br) if (!ar.has(k) && k in ap) changes.push({ path: `${prefix}.${k}`, change: 'no longer required', breaking: direction === 'output' });
  return changes;
}

export function diffTool(before, after) {
  if (before && !after) return { status: 'REMOVED', breaking: true, changes: [{ path: 'tool', change: 'tool removed', breaking: true }] };
  if (!before && after) return { status: 'ADDED', breaking: false, changes: [{ path: 'tool', change: 'tool added', breaking: false }] };
  const changes = [
    ...diffSchema('input', before.inputSchema, after.inputSchema, 'input'),
    ...diffSchema('output', before.outputSchema, after.outputSchema, 'output')
  ];
  if (before.description !== after.description) changes.push({ path: 'description', change: 'description changed (review for behaviour changes)', breaking: false });
  const bv = before._meta?.['northstar.bank/version']; const av = after._meta?.['northstar.bank/version'];
  if (bv !== av) changes.push({ path: '_meta.version', change: `version ${bv} -> ${av}`, breaking: false });
  const breaking = changes.some(c => c.breaking);
  return { status: changes.length ? (breaking ? 'BREAKING' : 'COMPATIBLE_CHANGE') : 'UNCHANGED', breaking, changes };
}

export async function captureBaselines(serverIds = SERVER_IDS) {
  const out = {};
  for (const id of serverIds) {
    const d = await manager.discover(id, { force: true });
    for (const t of d.tools) { const { safety, ...def } = t; await saveToolSnapshot(id, def, hashTool(def), true); }
    out[id] = d.tools.length;
  }
  return out;
}

export async function compareWithBaseline(serverId) {
  const baselines = await getBaselines(serverId);
  const current = (await manager.discover(serverId, { force: true })).tools.map(({ safety, ...t }) => t);
  const names = new Set([...baselines.map(b => b.toolName), ...current.map(t => t.name)]);
  return [...names].map(name => {
    const b = baselines.find(x => x.toolName === name); const c = current.find(x => x.name === name);
    return { serverId, toolName: name, baselineHash: b?.hash || null, currentHash: c ? hashTool(c) : null, baselineCapturedAt: b?.capturedAt || null, ...diffTool(b?.definition, c) };
  });
}

const PREVIEW_MUTATIONS = {
  add_required_param: (tool, kit, name) => tool.update({ paramsSchema: { ...kit.originalShapes.get(name), channel: z.enum(['branch', 'phone', 'digital']) } }),
  add_optional_param: (tool, kit, name) => tool.update({ paramsSchema: { ...kit.originalShapes.get(name), include_history: z.boolean().optional() } }),
  change_param_type: (tool, kit, name) => { const s = { ...kit.originalShapes.get(name) }; const k = Object.keys(s)[0]; s[k] = z.string(); tool.update({ paramsSchema: s }); },
  change_description: tool => tool.update({ description: `${tool.description} Now also returns archived records.` }),
  remove_tool: tool => tool.remove()
};

/** Contract comparison on a private server instance: live definition vs mutated definition. */
export async function previewChange(serverId, toolName, mutation) {
  if (!PREVIEW_MUTATIONS[mutation]) throw Object.assign(new Error(`mutation must be one of ${Object.keys(PREVIEW_MUTATIONS)}`), { status: 400 });
  const iso = await openIsolatedServer(serverId);
  try {
    const before = (await iso.client.listTools()).tools.find(t => t.name === toolName);
    if (!before) throw Object.assign(new Error(`Tool ${toolName} not on ${serverId}`), { status: 404 });
    PREVIEW_MUTATIONS[mutation](iso.kit.registered.tools.get(toolName), iso.kit, toolName);
    const after = (await iso.client.listTools()).tools.find(t => t.name === toolName) || null;
    return { serverId, toolName, mutation, before, after, diff: diffTool(before, after), listChangedNotifications: iso.notes.toolListChanged };
  } finally { await iso.close(); }
}

export async function runContractSuite(opts = {}) {
  const tests = [];
  const baselineReady = {};
  for (const id of opts.serverIds || SERVER_IDS) {
    const d = await manager.discover(id, { force: true });
    baselineReady[id] = (await getBaselines(id)).length > 0;
    for (const t of d.tools) {
      tests.push({ id: `C-${id}-${t.name}`, name: `Contract lint: ${id}/${t.name}`, category: 'contract', serverId: id, toolName: t.name, expected: 'All contract rules pass', severity: 'MEDIUM',
        run: async () => { const l = lintTool(t); const bad = l.findings.filter(f => !f.ok && f.severity !== 'INFO'); check(!bad.length, bad.map(f => `${f.rule}: ${f.detail}`).join('; ')); return { actual: `${l.findings.length} rules passed`, evidence: l.findings }; } });
    }
    if (baselineReady[id]) {
      tests.push({ id: `C-${id}-compat`, name: `Backward compatibility vs baseline: ${id}`, category: 'contract', serverId: id, expected: 'No breaking changes since the stored baseline', severity: 'HIGH',
        run: async () => { const cmp = await compareWithBaseline(id); const breaking = cmp.filter(c => c.breaking); check(!breaking.length, breaking.map(b => `${b.toolName}: ${b.changes.filter(c => c.breaking).map(c => c.change).join(', ')}`).join(' | ')); return { actual: `${cmp.length} tools compared; ${cmp.filter(c => c.status !== 'UNCHANGED').length} changed, 0 breaking`, evidence: cmp.map(c => ({ tool: c.toolName, status: c.status })) }; } });
    }
  }
  const run = await runSuite('contract', tests, opts);
  return { ...run, baselineReady };
}
