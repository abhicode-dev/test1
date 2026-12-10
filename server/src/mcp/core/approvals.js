// Human-in-the-loop approval gate for SIMULATED sensitive operations.
//
// * MCP tools (request_loan_status_change, request_treatment_action, request_payment_action)
//   can only CREATE a pending request. No MCP tool can approve or execute.
// * Only a principal with the operations:approve scope, who is not the requester, can decide.
// * Approved operations execute into mcp_sandbox_operations only. The real loans, treatment
//   and payment tables are never written. Idempotency keys make re-execution a no-op.
import { randomUUID, createHash } from 'node:crypto';
import { query } from '../../db.js';
import { PRINCIPALS, APPROVERS } from './auth.js';

export const SENSITIVE_OPERATIONS = Object.freeze({
  loan_status_change: 'Simulated loan status change',
  treatment_action: 'Simulated interest & fees treatment action',
  payment_action: 'Simulated payment action'
});

export class ApprovalError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; this.expose = true; }
}

const parse = v => (typeof v === 'string' ? JSON.parse(v) : v);

function shape(r) {
  if (!r) return null;
  return {
    id: r.id, operation: r.operation, payload: parse(r.payload_json), requested_by: r.requested_by, reason: r.reason, status: r.status,
    decided_by: r.decided_by, decision_note: r.decision_note, idempotency_key: r.idempotency_key,
    expires_at: new Date(r.expires_at).toISOString(), created_at: new Date(r.created_at).toISOString(),
    decided_at: r.decided_at ? new Date(r.decided_at).toISOString() : null, executed_at: r.executed_at ? new Date(r.executed_at).toISOString() : null
  };
}

async function expireIfDue(id) {
  await query(`UPDATE mcp_approval_requests SET status='EXPIRED' WHERE id = ? AND status='PENDING' AND expires_at < NOW(3)`, [id]);
}

export async function createApprovalRequest({ operation, payload, requestedBy, reason = '', ttlSeconds = 300, idempotencyKey }) {
  if (!SENSITIVE_OPERATIONS[operation]) throw new ApprovalError(400, 'UNKNOWN_OPERATION', `Unknown operation ${operation}`);
  const ttl = Math.max(1, Math.min(Number(ttlSeconds) || 300, 3600));
  const key = idempotencyKey || `${operation}:${requestedBy}:${createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 24)}:${randomUUID()}`;
  const existing = await query('SELECT * FROM mcp_approval_requests WHERE idempotency_key = ?', [key]);
  if (existing[0]) return { ...shape(existing[0]), duplicate: true };
  const id = `apr_${randomUUID()}`;
  await query(
    `INSERT INTO mcp_approval_requests (id, operation, payload_json, requested_by, reason, idempotency_key, expires_at) VALUES (?,?,?,?,?,?, DATE_ADD(NOW(3), INTERVAL ? SECOND))`,
    [id, operation, JSON.stringify(payload), requestedBy, String(reason).slice(0, 500), key, ttl]);
  return { ...(await getApproval(id)), duplicate: false };
}

export async function getApproval(id) {
  await expireIfDue(id);
  const rows = await query('SELECT * FROM mcp_approval_requests WHERE id = ?', [id]);
  return shape(rows[0]);
}

export async function listApprovals({ status, limit = 50 } = {}) {
  await query(`UPDATE mcp_approval_requests SET status='EXPIRED' WHERE status='PENDING' AND expires_at < NOW(3)`);
  const lim = Math.min(Number(limit) || 50, 200);
  const rows = status
    ? await query(`SELECT * FROM mcp_approval_requests WHERE status = ? ORDER BY created_at DESC LIMIT ${lim}`, [status])
    : await query(`SELECT * FROM mcp_approval_requests ORDER BY created_at DESC LIMIT ${lim}`);
  return rows.map(shape);
}

/** decision: 'APPROVE' | 'REJECT'. Returns the updated approval (and sandbox execution on approve). */
export async function decideApproval(id, { approverId, decision, note = '' }) {
  if (!approverId) throw new ApprovalError(400, 'APPROVER_REQUIRED', 'approverId is required.');
  if (!PRINCIPALS[approverId]) throw new ApprovalError(400, 'INVALID_APPROVER', `Unknown approver "${approverId}".`);
  if (!PRINCIPALS[approverId].scopes.includes('operations:approve') || !APPROVERS[approverId]) {
    throw new ApprovalError(403, 'UNAUTHORISED_APPROVER', `Principal "${approverId}" is not authorised to approve operations.`);
  }
  const d = String(decision || '').toUpperCase();
  if (!['APPROVE', 'REJECT'].includes(d)) throw new ApprovalError(400, 'INVALID_DECISION', 'decision must be APPROVE or REJECT.');
  const current = await getApproval(id);
  if (!current) throw new ApprovalError(404, 'NOT_FOUND', 'Approval request not found.');
  if (current.requested_by === approverId) throw new ApprovalError(403, 'SELF_APPROVAL', 'The requester cannot approve their own request.');
  if (current.status === 'EXPIRED') throw new ApprovalError(410, 'EXPIRED', 'Approval request expired before a decision was made.');
  if (current.status !== 'PENDING') throw new ApprovalError(409, 'ALREADY_DECIDED', `Approval request is already ${current.status}.`);

  // Conditional update: only one concurrent decision can win.
  const res = await query(
    `UPDATE mcp_approval_requests SET status = ?, decided_by = ?, decision_note = ?, decided_at = NOW(3) WHERE id = ? AND status = 'PENDING' AND expires_at >= NOW(3)`,
    [d === 'APPROVE' ? 'APPROVED' : 'REJECTED', approverId, String(note).slice(0, 500), id]);
  if (res.affectedRows !== 1) {
    const latest = await getApproval(id);
    throw new ApprovalError(409, 'ALREADY_DECIDED', `Approval request is already ${latest?.status}.`);
  }
  if (d === 'REJECT') return { approval: await getApproval(id), execution: null };
  const execution = await executeApproved(id, approverId);
  return { approval: await getApproval(id), execution };
}

/** Executes an APPROVED request into the sandbox. Idempotent: safe to call twice. */
export async function executeApproved(id, executedBy) {
  const a = await getApproval(id);
  if (!a) throw new ApprovalError(404, 'NOT_FOUND', 'Approval request not found.');
  if (!['APPROVED', 'EXECUTED'].includes(a.status)) throw new ApprovalError(409, 'NOT_APPROVED', `Cannot execute a request in status ${a.status}.`);
  const key = `exec:${a.idempotency_key}`;
  const ins = await query(
    `INSERT IGNORE INTO mcp_sandbox_operations (approval_id, operation, idempotency_key, payload_json, executed_by) VALUES (?,?,?,?,?)`,
    [id, a.operation, key, JSON.stringify({ ...a.payload, simulated: true }), executedBy]);
  await query(`UPDATE mcp_approval_requests SET status='EXECUTED', executed_at = COALESCE(executed_at, NOW(3)) WHERE id = ?`, [id]);
  const [row] = await query('SELECT * FROM mcp_sandbox_operations WHERE idempotency_key = ?', [key]);
  return { sandboxOperationId: Number(row.id), duplicateSuppressed: ins.affectedRows === 0, operation: a.operation, payload: parse(row.payload_json) };
}

export async function cancelApproval(id, { requestedBy }) {
  const current = await getApproval(id);
  if (!current) throw new ApprovalError(404, 'NOT_FOUND', 'Approval request not found.');
  if (current.requested_by !== requestedBy) throw new ApprovalError(403, 'NOT_REQUESTER', 'Only the requester can cancel this request.');
  const res = await query(`UPDATE mcp_approval_requests SET status='CANCELLED', decided_at = NOW(3) WHERE id = ? AND status='PENDING'`, [id]);
  if (res.affectedRows !== 1) throw new ApprovalError(409, 'NOT_PENDING', `Approval request is ${current.status}; only PENDING requests can be cancelled.`);
  return getApproval(id);
}

export async function countSandboxOperations(approvalId) {
  const [r] = await query('SELECT COUNT(*) n FROM mcp_sandbox_operations WHERE approval_id = ?', [approvalId]);
  return Number(r.n);
}
