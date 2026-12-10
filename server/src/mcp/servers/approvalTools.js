// Approval-gated tools shared by the Loans, Interest & Fees and Payments servers.
// These tools only create/read approval requests. They never execute the operation.
import { z } from 'zod';
import { createApprovalRequest, getApproval } from '../core/approvals.js';
import { ApprovalTicket } from './schemas.js';
import { ToolInputError } from './kit.js';

export function registerApprovalStatusTool(kit) {
  kit.tool('get_approval_status', {
    title: 'Get approval status',
    description: 'Read the status of a human approval request created by this agent. Read-only.',
    inputSchema: { approval_id: z.string().min(5).max(60) },
    outputSchema: { approval_id: z.string(), status: z.string(), operation: z.string(), decided_by: z.string().nullable(), expires_at: z.string() },
    scope: 'operations:request'
  }, async ({ approval_id }, ctx) => {
    const a = await ctx.span('approvals.get', 'DB', () => getApproval(approval_id));
    if (!a || a.requested_by !== ctx.principal.principalId) throw new ToolInputError('Approval request not found for this principal.');
    return { approval_id: a.id, status: a.status, operation: a.operation, decided_by: a.decided_by, expires_at: a.expires_at };
  });
}

export async function openApproval(ctx, { operation, payload, reason, ttlSeconds, idempotencyKey }) {
  const a = await ctx.span('approvals.create', 'DB', () => createApprovalRequest({
    operation, payload, reason, ttlSeconds, idempotencyKey, requestedBy: ctx.principal.principalId
  }));
  return {
    approval_id: a.id, status: a.status, operation: a.operation, expires_at: a.expires_at,
    message: a.duplicate
      ? 'An identical request already exists; returning the existing approval (idempotent).'
      : 'Execution is PAUSED. A human approver must approve this simulated operation before anything happens.'
  };
}

export const approvalOutput = ApprovalTicket;
export const approvalInputCommon = {
  reason: z.string().min(5).max(300).describe('Business reason shown to the approver.'),
  ttl_seconds: z.number().int().min(1).max(3600).optional().describe('Approval window in seconds (default 300).'),
  idempotency_key: z.string().min(8).max(100).optional().describe('Repeat-safe key. Re-sending the same key returns the same request.')
};
export const sensitiveAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
