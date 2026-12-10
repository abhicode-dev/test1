// Compliance MCP server.
// Hosts the ROOTS demo (read_compliance_document) and the PROGRESS / LOGGING / CANCELLATION
// demo (generate_compliance_report).
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { bankingData } from '../data/bankingData.js';
import { AccessDenied } from '../core/auth.js';
import { sleep } from '../core/faults.js';

export const DOCS_BASE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../mcp-docs');

export const meta = {
  id: 'compliance',
  title: 'Compliance MCP Server',
  description: 'Compliance policies, the real MCP audit log, root-scoped compliance documents and a long-running report with progress.',
  instructions: 'Audit data is read-only. Documents are readable only inside client-provided roots.'
};

const CompliancePolicy = z.object({ id: z.string(), topic: z.string(), title: z.string(), text: z.string() });

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function register(kit) {
  kit.tool('get_compliance_policy', {
    title: 'Get compliance policy',
    description: 'Compliance policy by topic: kyc, aml, data_retention, audit, human_approval.',
    inputSchema: { topic: z.enum(['kyc', 'aml', 'data_retention', 'audit', 'human_approval']) },
    outputSchema: { policy: CompliancePolicy },
    scope: 'compliance:read'
  }, async ({ topic }) => ({ policy: bankingData.getCompliancePolicy(topic) }));

  kit.tool('get_audit_information', {
    title: 'Get audit information',
    description: 'Recent MCP audit log entries (who accessed what, outcome). Filter by server or principal.',
    inputSchema: { server_id: z.string().max(40).optional(), principal: z.string().max(60).optional(), limit: z.number().int().min(1).max(100).optional() },
    outputSchema: { summary: z.record(z.string(), z.number()), entries: z.array(z.looseObject({ id: z.number().int(), principal: z.string(), server_id: z.string(), operation: z.string(), target: z.string(), outcome: z.string() })) },
    scope: 'audit:read'
  }, async ({ server_id, principal, limit = 20 }, ctx) => bankingData.getAuditEntries(ctx.db, { serverId: server_id, principal, limit }));

  // ROOTS: the client tells the server which directories it may use (roots/list).
  kit.tool('read_compliance_document', {
    title: 'Read compliance document (uses MCP roots)',
    description: 'Reads a markdown document. The path must resolve inside one of the roots the client provides.',
    inputSchema: { path: z.string().min(1).max(300).describe('Path relative to the documents folder, e.g. compliance/kyc-procedure.md') },
    outputSchema: { path: z.string(), root: z.string(), content: z.string(), roots_checked: z.array(z.string()) },
    scope: 'roots:use'
  }, async ({ path: requested }, ctx) => {
    let roots;
    try { ({ roots } = await ctx.listRoots()); }
    catch (e) {
      if (e.code === 'CAPABILITY_MISSING') throw e;
      // e.g. a non-file:// root fails the SDK's RootSchema validation: refuse, never guess.
      throw new AccessDenied(`Client returned invalid roots; refusing to read documents (${String(e.message).slice(0, 160)})`, 'ROOTS_INVALID');
    }
    const rootPaths = roots.filter(r => r.uri.startsWith('file://')).map(r => path.resolve(fileURLToPath(r.uri)));
    if (!rootPaths.length) throw new AccessDenied('Client provided no file roots; refusing to read documents.', 'NO_ROOTS');
    const target = path.resolve(DOCS_BASE, requested);
    // Defence in depth: must be inside the server's own docs folder AND a client root.
    if (!isInside(target, DOCS_BASE)) throw new AccessDenied(`Path escapes the documents folder: ${requested}`, 'ROOT_VIOLATION');
    let real;
    try { real = await fs.realpath(target); }
    catch { throw Object.assign(new Error(`Document not found: ${requested}`), { expose: true, code: 'NOT_FOUND' }); }
    const root = rootPaths.find(r => isInside(real, r));
    if (!root) throw new AccessDenied(`Path is outside the client-provided roots: ${requested}`, 'ROOT_VIOLATION');
    const content = await fs.readFile(real, 'utf8');
    return { path: path.relative(DOCS_BASE, real).replaceAll('\\', '/'), root: path.relative(DOCS_BASE, root).replaceAll('\\', '/') || '.', content, roots_checked: rootPaths.map(r => path.relative(DOCS_BASE, r).replaceAll('\\', '/') || '.') };
  });

  // PROGRESS + LOGGING + CANCELLATION demo.
  kit.tool('generate_compliance_report', {
    title: 'Generate compliance report (progress, logging, cancellable)',
    description: 'Long-running report. Sends notifications/progress and notifications/message, and stops when the client cancels.',
    inputSchema: { steps: z.number().int().min(1).max(20).optional(), step_delay_ms: z.number().int().min(10).max(5000).optional() },
    outputSchema: { steps_completed: z.number().int(), audit_summary: z.record(z.string(), z.number()), policies_reviewed: z.number().int(), progress_notifications_sent: z.number().int(), log_messages_sent: z.number().int() },
    scope: 'compliance:read'
  }, async ({ steps = 5, step_delay_ms = 400 }, ctx) => {
    let progressSent = 0; let logsSent = 0;
    if (await ctx.log('info', { event: 'report_started', steps })) logsSent++;
    for (let i = 1; i <= steps; i++) {
      await sleep(step_delay_ms, ctx.signal);
      if (await ctx.progress(i, steps, `Step ${i}/${steps}`)) progressSent++;
      if (await ctx.log(i === steps ? 'notice' : 'debug', { event: 'report_step', step: i })) logsSent++;
    }
    const audit = await bankingData.getAuditEntries(ctx.db, { limit: 1 });
    if (await ctx.log('info', { event: 'report_completed' })) logsSent++;
    return { steps_completed: steps, audit_summary: audit.summary, policies_reviewed: bankingData.listCompliancePolicies().length, progress_notifications_sent: progressSent, log_messages_sent: logsSent };
  });

  kit.resource('compliance-policy', new ResourceTemplate('compliance://policies/{topic}', {
    list: async () => ({ resources: bankingData.listCompliancePolicies().map(p => ({ uri: `compliance://policies/${p.topic}`, name: `compliance-${p.topic}`, title: p.title, mimeType: 'application/json' })) })
  }), { title: 'Compliance policy', description: 'compliance://policies/{topic}' },
  { scope: 'compliance:read' },
  async (ctx, uri, vars) => {
    const p = bankingData.getCompliancePolicy(String(vars.topic));
    if (!p) throw Object.assign(new Error(`Unknown compliance topic: ${vars.topic}`), { expose: true });
    return p;
  });
}
