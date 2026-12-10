// Principals, scopes and bearer tokens for the MCP servers.
//
// * Streamable HTTP: the host validates `Authorization: Bearer <token>` BEFORE any MCP message
//   is processed and hands the SDK an AuthInfo (req.auth -> extra.authInfo).
// * STDIO: trust is process-level; the parent passes MCP_STDIO_PRINCIPAL when spawning.
//
// Internal persona tokens are random per process, held server-side only and never returned
// by any API. External clients (e.g. MCP Inspector) can use MCP_HTTP_AUTH_TOKEN from .env.
import { randomBytes, timingSafeEqual } from 'node:crypto';

export const PRINCIPALS = Object.freeze({
  banking_agent: {
    label: 'Banking Assistant agent',
    scopes: ['customer:read', 'loans:read', 'credit:read', 'treatment:read', 'budget:read', 'policy:read', 'payments:read', 'operations:request', 'sampling:use'],
    customerScope: '*', pii: false
  },
  interest_fees_agent: {
    label: 'Interest & Fees agent',
    scopes: ['customer:read', 'treatment:read', 'budget:read', 'policy:read'],
    customerScope: '*', pii: false
  },
  customer_portal_user_1: {
    label: 'Customer self-service session (customer 1 only)',
    scopes: ['customer:read', 'loans:read', 'credit:read', 'payments:read', 'policy:read'],
    customerScope: [1], pii: true
  },
  fraud_analyst: {
    label: 'Fraud analyst',
    scopes: ['customer:read', 'payments:read', 'fraud:read', 'policy:read', 'elicitation:use'],
    customerScope: '*', pii: false
  },
  compliance_officer: {
    label: 'Compliance officer',
    scopes: ['customer:read', 'policy:read', 'compliance:read', 'audit:read', 'fraud:read', 'payments:read', 'roots:use'],
    customerScope: '*', pii: true
  },
  approver_supervisor: {
    label: 'Supervisor (approver)',
    scopes: ['customer:read', 'loans:read', 'operations:approve'],
    customerScope: '*', pii: false
  },
  lab_admin: {
    label: 'MCP lab administrator (all read scopes)',
    scopes: ['customer:read', 'loans:read', 'credit:read', 'treatment:read', 'budget:read', 'policy:read', 'payments:read', 'fraud:read', 'compliance:read', 'audit:read', 'operations:request', 'sampling:use', 'elicitation:use', 'roots:use'],
    customerScope: '*', pii: false
  }
});

export const APPROVERS = Object.freeze({ approver_supervisor: 'Supervisor (approver)' });

const tokens = new Map(); // principalId -> token

export function tokenFor(principalId) {
  if (!PRINCIPALS[principalId]) throw new Error(`Unknown principal: ${principalId}`);
  if (!tokens.has(principalId)) tokens.set(principalId, `nsb_${principalId}_${randomBytes(24).toString('hex')}`);
  return tokens.get(principalId);
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Returns { principalId, principal } or null. */
export function resolveToken(token) {
  if (!token) return null;
  for (const [principalId, t] of tokens) if (safeEqual(t, token)) return { principalId, principal: PRINCIPALS[principalId] };
  const external = process.env.MCP_HTTP_AUTH_TOKEN;
  if (external && external.length >= 16 && safeEqual(external, token)) {
    const principalId = process.env.MCP_HTTP_AUTH_PRINCIPAL || 'banking_agent';
    if (PRINCIPALS[principalId]) return { principalId, principal: PRINCIPALS[principalId] };
  }
  return null;
}

export function toAuthInfo(token, principalId) {
  return { token, clientId: principalId, scopes: [...PRINCIPALS[principalId].scopes], extra: { principalId } };
}

export function principalById(principalId) {
  return PRINCIPALS[principalId] ? { principalId, principal: PRINCIPALS[principalId] } : null;
}

export class AccessDenied extends Error {
  constructor(message, code = 'FORBIDDEN') { super(message); this.code = code; }
}

export function requireScope(who, scope) {
  if (!who) throw new AccessDenied('Unauthenticated request.', 'UNAUTHENTICATED');
  if (!who.principal.scopes.includes(scope)) throw new AccessDenied(`Principal "${who.principalId}" lacks scope "${scope}".`);
}

/** Checked BEFORE any lookup, so denial does not reveal whether the customer exists. */
export function requireCustomerAccess(who, customerId) {
  const scope = who?.principal?.customerScope;
  if (scope === '*') return;
  if (!Array.isArray(scope) || !scope.includes(Number(customerId))) {
    throw new AccessDenied(`Principal "${who?.principalId}" may not access customer ${customerId}.`);
  }
}

export function listPrincipals() {
  return Object.entries(PRINCIPALS).map(([id, p]) => ({ id, label: p.label, scopes: p.scopes, customerScope: p.customerScope, pii: p.pii }));
}
