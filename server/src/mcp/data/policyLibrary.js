// Banking + compliance policy library served by the Banking Policy and Compliance MCP servers.
// Re-uses the existing policies.js entries (POL001-POL004) and adds synthetic policies.
// A small in-memory overlay lets the lab "publish" a policy revision to demonstrate
// resources/subscribe + notifications/resources/updated without touching MySQL.
import { policies as basePolicies } from '../../policies.js';

const extraPolicies = [
  { id: 'POL005', title: 'Interest suppression in pre-arrears', category: 'interest_fees', text: 'Interest on eligible credit cards may be paused while a customer is in pre-arrears, after an employee confirms the interest suppression question. Cards confirmed as in order are left off the customer budget and become available for treatment.' },
  { id: 'POL006', title: 'Monthly account fees', category: 'interest_fees', text: 'Customers on a personal current account with a monthly fee must be offered a fee-free alternative. The change is recorded only when the Add action or account page is saved.' },
  { id: 'POL007', title: 'Payment status and reversals', category: 'payments', text: 'Payment status is informational. Employees and AI assistants cannot initiate, reverse or approve payments. Any payment action requires a separately approved operational process.' },
  { id: 'POL008', title: 'Fraud escalation', category: 'fraud', text: 'Transactions with a risk score of 70 or above are flagged for investigation. The assistant may summarise flagged activity but must not accuse the customer or take account action; a fraud analyst decides next steps.' },
  { id: 'POL009', title: 'Budget assessment', category: 'budget', text: 'A customer budget lists monthly commitments counted for affordability. Budget figures come from treatment accounts and must not be estimated by the assistant.' }
];

export const BANKING_POLICIES = [
  ...basePolicies.map(p => ({ category: 'general', ...p })),
  ...extraPolicies
];

export const COMPLIANCE_POLICIES = [
  { id: 'CMP001', topic: 'kyc', title: 'Know Your Customer', text: 'Customer identity must be verified before account changes. Identity checks are performed by trained staff using approved documents.' },
  { id: 'CMP002', topic: 'aml', title: 'Anti-money laundering monitoring', text: 'Unusual transaction patterns, such as repeated high-value foreign card payments, are escalated to the fraud and AML team for review.' },
  { id: 'CMP003', topic: 'data_retention', title: 'Data retention and minimisation', text: 'Only the customer data needed for the task may be retrieved. Personal data must be masked in logs and traces.' },
  { id: 'CMP004', topic: 'audit', title: 'Audit logging', text: 'Every automated access to customer data must be logged with the principal, purpose, time and outcome. Audit logs are read-only to assistants.' },
  { id: 'CMP005', topic: 'human_approval', title: 'Human approval for sensitive operations', text: 'Loan status changes, treatment actions and payment actions requested by an AI agent require explicit approval from an authorised human approver who is not the requester.' }
];

const overlay = new Map(); // policyId -> { text, revision, updatedAt }

export function getPolicy(id) {
  const base = BANKING_POLICIES.find(p => p.id === id);
  if (!base) return null;
  const o = overlay.get(id);
  return { ...base, text: o?.text ?? base.text, revision: o?.revision ?? 1, updatedAt: o?.updatedAt ?? null };
}

export function publishPolicyRevision(id, text) {
  const current = getPolicy(id);
  if (!current) return null;
  overlay.set(id, { text: String(text).slice(0, 2000), revision: current.revision + 1, updatedAt: new Date().toISOString() });
  return getPolicy(id);
}

export function resetPolicyOverlay() { overlay.clear(); }

export function searchPolicies(q, limit = 3) {
  const terms = String(q || '').toLowerCase().split(/\W+/).filter(w => w.length > 3);
  return BANKING_POLICIES.map(p => getPolicy(p.id))
    .map(p => ({ ...p, score: terms.filter(t => `${p.title} ${p.text}`.toLowerCase().includes(t)).length }))
    .filter(p => p.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
