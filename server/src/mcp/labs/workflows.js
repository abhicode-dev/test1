// Checkpointed multi-server MCP workflow with recovery.
//
// Workflow "customer_financial_review": six MCP steps across five servers. After every step a
// checkpoint row is written (mcp_workflow_steps, UNIQUE idempotency_key). On resume, completed
// steps are skipped and their stored outputs reused.
//
// Honest guarantees:
//  * Read steps may be re-executed if a crash happens between the MCP call and the checkpoint
//    write (at-least-once). That is harmless for read-only tools.
//  * The only side-effecting step (an approval request) passes an idempotency key to the MCP
//    tool, so a re-execution returns the SAME approval instead of creating a duplicate.
//  * A run lease (conditional UPDATE) prevents two concurrent resumes of the same run.
//  This is effectively-once for the side effect, NOT a general exactly-once guarantee.
import { randomUUID } from 'node:crypto';
import { query } from '../../db.js';
import { manager } from '../runtime.js';
import { tracer } from '../core/tracing.js';

export const WORKFLOW_STEPS = [
  { key: 'profile', serverId: 'customer', toolName: 'get_customer_profile', args: c => ({ customer_id: c.customerId }) },
  { key: 'loans', serverId: 'loans', toolName: 'get_customer_loans', args: c => ({ customer_id: c.customerId }) },
  { key: 'credit', serverId: 'credit', toolName: 'get_credit_usage', args: c => ({ customer_id: c.customerId }) },
  { key: 'treatment', serverId: 'interest_fees', toolName: 'list_customer_treatment_accounts', args: c => ({ customer_id: c.customerId }) },
  { key: 'budget', serverId: 'budget', toolName: 'get_customer_budget', args: c => ({ customer_id: c.customerId }) },
  {
    key: 'review_flag', serverId: 'loans', toolName: 'request_loan_status_change', sideEffect: true,
    args: (c, outputs, runId) => {
      const loan = outputs.loans?.loans?.[0];
      return loan ? { loan_id: loan.id, new_status: 'UNDER_REVIEW', reason: `Workflow ${runId}: periodic financial review`, idempotency_key: `wf-${runId}-review_flag` } : null;
    }
  }
];

const parse = v => (typeof v === 'string' ? JSON.parse(v) : v);

async function loadRun(runId) {
  const [run] = await query('SELECT * FROM mcp_workflow_runs WHERE id = ?', [runId]);
  if (!run) return null;
  const steps = await query('SELECT step_key, idempotency_key, status, attempts, output_json, error, completed_at FROM mcp_workflow_steps WHERE run_id = ? ORDER BY id', [runId]);
  return {
    id: run.id, workflow: run.workflow, input: parse(run.input_json), status: run.status, resumeCount: run.resume_count, lastError: run.last_error, traceId: run.trace_id,
    createdAt: run.created_at, updatedAt: run.updated_at,
    steps: steps.map(s => ({ key: s.step_key, idempotencyKey: s.idempotency_key, status: s.status, attempts: s.attempts, output: parse(s.output_json), error: s.error, completedAt: s.completed_at }))
  };
}

async function checkpoint(runId, stepKey, status, output, error) {
  const key = `${runId}:${stepKey}`;
  await query(
    `INSERT INTO mcp_workflow_steps (run_id, step_key, idempotency_key, status, output_json, error) VALUES (?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE attempts = attempts + 1, status = VALUES(status), output_json = VALUES(output_json), error = VALUES(error), completed_at = NOW(3)`,
    [runId, stepKey, key, status, output === undefined ? null : JSON.stringify(output), error ? String(error).slice(0, 1000) : null]);
}

async function execute(runId, { interruptAfterStep = null } = {}) {
  const run = await loadRun(runId);
  const completed = new Map(run.steps.filter(s => s.status === 'COMPLETED').map(s => [s.key, s.output]));
  const outputs = Object.fromEntries(completed);
  const span = tracer.startSpan({ name: `workflow ${run.workflow} ${runId.slice(0, 8)}${run.resumeCount ? ` (resume ${run.resumeCount})` : ''}`, kind: 'WORKFLOW', attributes: { runId, resumeCount: run.resumeCount } });
  await query('UPDATE mcp_workflow_runs SET trace_id = COALESCE(trace_id, ?) WHERE id = ?', [span.traceId, runId]);
  const log = [];
  let index = 0;
  for (const step of WORKFLOW_STEPS) {
    index++;
    if (completed.has(step.key)) { log.push({ step: step.key, action: 'SKIPPED_FROM_CHECKPOINT' }); continue; }
    const args = step.args(run.input, outputs, runId);
    if (!args) {
      await checkpoint(runId, step.key, 'COMPLETED', { skipped: true, reason: 'no applicable record' });
      log.push({ step: step.key, action: 'NOT_APPLICABLE' });
      continue;
    }
    const r = await manager.callTool(step.serverId, step.toolName, args, { parentSpan: span, retries: step.sideEffect ? 0 : 1 });
    if (!r.ok) {
      await checkpoint(runId, step.key, 'FAILED', undefined, `${r.errorCode}: ${r.error}`);
      await query(`UPDATE mcp_workflow_runs SET status='FAILED', last_error = ? WHERE id = ?`, [`${step.key}: ${r.errorCode}: ${r.error}`.slice(0, 1000), runId]);
      log.push({ step: step.key, action: 'FAILED', error: r.error });
      span.fail(new Error(`${step.key} failed: ${r.error}`));
      return { ...(await loadRun(runId)), log };
    }
    outputs[step.key] = r.structuredContent;
    await checkpoint(runId, step.key, 'COMPLETED', r.structuredContent);
    log.push({ step: step.key, action: 'EXECUTED', latencyMs: r.latencyMs, serverId: step.serverId, toolName: step.toolName });
    if (interruptAfterStep === index) {
      await query(`UPDATE mcp_workflow_runs SET status='INTERRUPTED', last_error = ? WHERE id = ?`, [`Simulated crash after step ${index} (${step.key}); checkpoint saved`, runId]);
      log.push({ step: step.key, action: 'INTERRUPTED_AFTER_CHECKPOINT' });
      span.end({ attributes: { interruptedAfter: step.key } });
      return { ...(await loadRun(runId)), log };
    }
  }
  await query(`UPDATE mcp_workflow_runs SET status='COMPLETED', last_error = NULL WHERE id = ?`, [runId]);
  span.end();
  return { ...(await loadRun(runId)), log };
}

export async function startWorkflow({ customerId = 1, interruptAfterStep = null } = {}) {
  const id = `wf_${randomUUID()}`;
  await query(`INSERT INTO mcp_workflow_runs (id, workflow, input_json, status) VALUES (?,?,?, 'RUNNING')`, [id, 'customer_financial_review', JSON.stringify({ customerId: Number(customerId) })]);
  return execute(id, { interruptAfterStep: interruptAfterStep ? Number(interruptAfterStep) : null });
}

export async function resumeWorkflow(runId, { interruptAfterStep = null } = {}) {
  const run = await loadRun(runId);
  if (!run) throw Object.assign(new Error('Workflow run not found'), { status: 404 });
  if (run.status === 'COMPLETED') return { ...run, log: [{ action: 'NO_OP', reason: 'Run already COMPLETED; nothing re-executed (duplicate execution prevented).' }] };
  // Lease: only one resumer can move INTERRUPTED/FAILED -> RUNNING.
  const lease = await query(`UPDATE mcp_workflow_runs SET status='RUNNING', resume_count = resume_count + 1 WHERE id = ? AND status IN ('INTERRUPTED','FAILED')`, [runId]);
  if (lease.affectedRows !== 1) throw Object.assign(new Error(`Run is ${run.status}; another resume may be in progress.`), { status: 409 });
  return execute(runId, { interruptAfterStep: interruptAfterStep ? Number(interruptAfterStep) : null });
}

export async function listWorkflows(limit = 30) {
  const rows = await query(`SELECT id FROM mcp_workflow_runs ORDER BY created_at DESC LIMIT ${Math.min(Number(limit) || 30, 100)}`);
  return Promise.all(rows.map(r => loadRun(r.id)));
}

export async function sideEffectCount(runId) {
  const [r] = await query('SELECT COUNT(*) n FROM mcp_approval_requests WHERE idempotency_key = ?', [`wf-${runId}-review_flag`]);
  return Number(r.n);
}

export { loadRun as getWorkflow };
