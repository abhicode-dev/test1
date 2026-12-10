// Zod schemas shared by the banking MCP servers. Output schemas are published in tools/list
// (outputSchema) so clients can validate structuredContent and contract tests can diff them.
import { z } from 'zod';

export const customerId = z.number().int().positive().describe('Customer ID (positive integer).');
export const accountId = z.number().int().positive().describe('Treatment account ID.');
export const loanId = z.number().int().positive().describe('Loan ID.');

export const Customer = z.looseObject({
  id: z.number().int(),
  full_name: z.string(),
  email: z.string(),
  phone: z.string(),
  created_at: z.string().nullable(),
  pii_masked: z.boolean()
});

export const Loan = z.looseObject({
  id: z.number().int(),
  customer_id: z.number().int(),
  loan_type: z.string(),
  amount: z.number(),
  term_months: z.number().int(),
  purpose: z.string(),
  status: z.enum(['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED']),
  created_at: z.string().nullable()
});

export const CreditAccount = z.looseObject({
  id: z.number().int(),
  customer_id: z.number().int(),
  credit_limit: z.number(),
  available_credit: z.number(),
  used_credit: z.number(),
  utilisation_pct: z.number(),
  status: z.string()
});

export const Payment = z.looseObject({
  reference: z.string(),
  customer_id: z.number().int(),
  loan_id: z.number().int().nullable(),
  direction: z.enum(['DEBIT', 'CREDIT']),
  amount: z.number(),
  currency: z.string(),
  channel: z.string(),
  merchant: z.string(),
  memo: z.string(),
  status: z.enum(['PENDING', 'COMPLETED', 'FAILED', 'REVERSED']),
  risk_score: z.number(),
  flagged: z.boolean(),
  created_at: z.string().nullable()
});

export const TreatmentAccount = z.looseObject({
  id: z.number().int(),
  customer_id: z.number().int(),
  account_type: z.string(),
  monthly_amount: z.number(),
  cards: z.array(z.looseObject({ id: z.number().int(), label: z.string(), monthly_payment: z.number() })),
  budget_items: z.array(z.looseObject({ label: z.string(), amount: z.number() }))
});

export const Policy = z.looseObject({ id: z.string(), title: z.string(), text: z.string(), category: z.string().optional(), revision: z.number().int().optional() });

export const ApprovalTicket = {
  approval_id: z.string(),
  status: z.string(),
  operation: z.string(),
  expires_at: z.string(),
  message: z.string()
};
