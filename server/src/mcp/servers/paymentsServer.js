// Payments MCP server (synthetic payment_transactions; read-only + approval-gated simulation).
import { z } from 'zod';
import { ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { bankingData } from '../data/bankingData.js';
import { customerId, Payment } from './schemas.js';
import { fetchOwned } from './guards.js';
import { registerApprovalStatusTool, openApproval, approvalOutput, approvalInputCommon, sensitiveAnnotations } from './approvalTools.js';

export const meta = {
  id: 'payments',
  title: 'Payments MCP Server',
  description: 'Synthetic payment history and payment status. No payment can be initiated; actions are simulated and approval-gated.',
  instructions: 'Never initiate, reverse or promise a payment.'
};

const reference = z.string().regex(/^PAY-\d+-\d{3}$/, 'reference must look like PAY-1-001');

export function register(kit) {
  kit.tool('get_payment_history', {
    title: 'Get payment history',
    description: 'Recent payments for a customer, newest first (max 50).',
    inputSchema: { customer_id: customerId, limit: z.number().int().min(1).max(50).optional(), status: z.enum(['PENDING', 'COMPLETED', 'FAILED', 'REVERSED']).optional() },
    outputSchema: { customer_id: z.number().int(), count: z.number().int(), payments: z.array(Payment) },
    scope: 'payments:read', customerId: a => a.customer_id
  }, async ({ customer_id, limit = 20, status }, ctx) => {
    const payments = await bankingData.getPaymentHistory(ctx.db, customer_id, { limit, status });
    return { customer_id, count: payments.length, payments };
  });

  kit.tool('get_payment_status', {
    title: 'Get payment status',
    description: 'Status of one payment by reference.',
    inputSchema: { reference },
    outputSchema: { reference: z.string(), status: z.enum(['PENDING', 'COMPLETED', 'FAILED', 'REVERSED']), amount: z.number(), currency: z.string(), created_at: z.string().nullable() },
    scope: 'payments:read'
  }, async ({ reference: ref }, ctx) => {
    const p = await fetchOwned(ctx, `Payment ${ref}`, () => bankingData.getPayment(ctx.db, ref), x => x.customer_id);
    return { reference: p.reference, status: p.status, amount: p.amount, currency: p.currency, created_at: p.created_at };
  });

  kit.tool('request_payment_action', {
    title: 'Request payment action (SIMULATED, approval required)',
    description: 'Creates a pending human-approval request for a simulated payment action. Never moves money.',
    inputSchema: { customer_id: customerId, action: z.enum(['REFUND_REVIEW', 'STOP_PENDING_PAYMENT', 'TRANSFER']), amount: z.number().positive().max(1000000), ...approvalInputCommon },
    outputSchema: approvalOutput,
    annotations: sensitiveAnnotations,
    scope: 'operations:request', customerId: a => a.customer_id
  }, async ({ customer_id, action, amount, reason, ttl_seconds, idempotency_key }, ctx) =>
    openApproval(ctx, { operation: 'payment_action', payload: { customer_id, action, amount }, reason, ttlSeconds: ttl_seconds, idempotencyKey: idempotency_key }));

  registerApprovalStatusTool(kit);

  kit.resource('recent-payments', new ResourceTemplate('payments://{customer_id}/recent', { list: undefined }),
    { title: 'Recent payments', description: 'Last 10 payments: payments://{customer_id}/recent' },
    { scope: 'payments:read', customerId: v => Number(v.customer_id) },
    async (ctx, uri, vars) => ({ customer_id: Number(vars.customer_id), payments: await bankingData.getPaymentHistory(ctx.db, Number(vars.customer_id), { limit: 10 }) }));
}
