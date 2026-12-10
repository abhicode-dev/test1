// Read-only banking data access used by the MCP servers.
// Reuses the existing mysql2 pool (db.js) and the existing Interest & Fees service/repository
// (treatment.js + treatmentRepo.js). Every query goes through `db(label, sql, params)`, which
// the tool wrapper turns into a traced DB span.
import { query } from '../../db.js';
import { createTreatmentService } from '../../treatment.js';
import { mysqlTreatmentRepo } from '../../treatmentRepo.js';
import { maskEmail, maskPhone } from '../core/redact.js';
import { COMPLIANCE_POLICIES, getPolicy, searchPolicies } from './policyLibrary.js';

export class NotFound extends Error { constructor(m) { super(m); this.code = 'NOT_FOUND'; } }

/** Untraced default, used when no span context is available. */
export const plainDb = (label, sql, params = []) => query(sql, params);

/** Wraps every treatment repository method in a DB span, then builds the existing service. */
export function tracedTreatmentService(db) {
  const repo = Object.fromEntries(Object.entries(mysqlTreatmentRepo).map(([name, fn]) => [
    name, (...args) => db(`treatmentRepo.${name}`, null, args, () => fn.apply(mysqlTreatmentRepo, args))
  ]));
  return createTreatmentService(repo);
}

const iso = v => (v instanceof Date ? v.toISOString() : v ?? null);
const num = v => (v === null || v === undefined ? null : Number(v));

export function shapeCustomer(row, { pii }) {
  return {
    id: Number(row.id),
    full_name: row.full_name,
    email: pii ? row.email : maskEmail(row.email),
    phone: pii ? row.phone : maskPhone(row.phone),
    created_at: iso(row.created_at),
    pii_masked: !pii
  };
}

const shapeLoan = l => ({ id: Number(l.id), customer_id: Number(l.customer_id), loan_type: l.loan_type, amount: num(l.amount), term_months: Number(l.term_months), purpose: l.purpose || '', status: l.status, created_at: iso(l.created_at) });
const shapePayment = p => ({ reference: p.reference, customer_id: Number(p.customer_id), loan_id: p.loan_id === null ? null : Number(p.loan_id), direction: p.direction, amount: num(p.amount), currency: p.currency, channel: p.channel, merchant: p.merchant, memo: p.memo, country: p.country, status: p.status, risk_score: num(p.risk_score), flagged: Boolean(p.flagged), created_at: iso(p.created_at) });

export const bankingData = {
  async customerExists(db, id) {
    const rows = await db('customers.exists', 'SELECT id FROM customers WHERE id = ?', [id]);
    return rows.length > 0;
  },

  async getCustomer(db, id, { pii }) {
    const rows = await db('customers.select', 'SELECT id, full_name, email, phone, created_at FROM customers WHERE id = ?', [id]);
    if (!rows[0]) throw new NotFound(`Customer ${id} not found.`);
    return shapeCustomer(rows[0], { pii });
  },

  async searchCustomers(db, { name = '', limit = 10, offset = 0 }, { pii }) {
    const rows = await db('customers.search',
      `SELECT id, full_name, email, phone, created_at FROM customers WHERE full_name LIKE ? ORDER BY id LIMIT ${Number(limit)} OFFSET ${Number(offset)}`,
      [`%${name}%`]);
    const [{ total }] = await db('customers.count', 'SELECT COUNT(*) total FROM customers WHERE full_name LIKE ?', [`%${name}%`]);
    return { total: Number(total), customers: rows.map(r => shapeCustomer(r, { pii })) };
  },

  async getCustomerProfile(db, id, opts) {
    const customer = await bankingData.getCustomer(db, id, opts);
    const [counts] = await db('customers.profile_counts',
      `SELECT (SELECT COUNT(*) FROM loans WHERE customer_id = ?) loans,
              (SELECT COUNT(*) FROM credit_accounts WHERE customer_id = ?) credit_accounts,
              (SELECT COUNT(*) FROM treatment_accounts WHERE customer_id = ?) treatment_accounts`, [id, id, id]);
    return { ...customer, relationships: { loans: Number(counts.loans), credit_accounts: Number(counts.credit_accounts), treatment_accounts: Number(counts.treatment_accounts) } };
  },

  async getCustomerLoans(db, customerId) {
    const rows = await db('loans.by_customer', 'SELECT * FROM loans WHERE customer_id = ? ORDER BY id', [customerId]);
    return rows.map(shapeLoan);
  },

  async getLoan(db, loanId) {
    const rows = await db('loans.select', 'SELECT * FROM loans WHERE id = ?', [loanId]);
    if (!rows[0]) throw new NotFound(`Loan ${loanId} not found.`);
    return shapeLoan(rows[0]);
  },

  async getCreditAccounts(db, customerId) {
    const rows = await db('credit_accounts.by_customer', 'SELECT id, customer_id, credit_limit, available_credit, status, created_at FROM credit_accounts WHERE customer_id = ? ORDER BY id', [customerId]);
    return rows.map(r => {
      const limit = num(r.credit_limit); const available = num(r.available_credit);
      const used = Math.round((limit - available) * 100) / 100;
      return { id: Number(r.id), customer_id: Number(r.customer_id), credit_limit: limit, available_credit: available, used_credit: used, utilisation_pct: limit > 0 ? Math.round((used / limit) * 1000) / 10 : 0, status: r.status, created_at: iso(r.created_at) };
    });
  },

  async listTreatmentAccounts(db, customerId) {
    return tracedTreatmentService(db).listAccounts(customerId);
  },

  async getTreatmentAccount(db, accountId) {
    try { return await tracedTreatmentService(db).getAccount(accountId); }
    catch (e) { if (e.status === 404) throw new NotFound(e.message); throw e; }
  },

  async getBudget(db, customerId) {
    return tracedTreatmentService(db).budget(customerId);
  },

  async getPaymentHistory(db, customerId, { limit = 20, status } = {}) {
    const rows = status
      ? await db('payments.history', `SELECT * FROM payment_transactions WHERE customer_id = ? AND status = ? ORDER BY created_at DESC LIMIT ${Number(limit)}`, [customerId, status])
      : await db('payments.history', `SELECT * FROM payment_transactions WHERE customer_id = ? ORDER BY created_at DESC LIMIT ${Number(limit)}`, [customerId]);
    return rows.map(shapePayment);
  },

  async getPayment(db, reference) {
    const rows = await db('payments.select', 'SELECT * FROM payment_transactions WHERE reference = ?', [reference]);
    if (!rows[0]) throw new NotFound(`Payment ${reference} not found.`);
    return shapePayment(rows[0]);
  },

  async getSuspiciousActivity(db, customerId, minRisk = 70) {
    const rows = await db('payments.suspicious', 'SELECT * FROM payment_transactions WHERE customer_id = ? AND (flagged = 1 OR risk_score >= ?) ORDER BY risk_score DESC', [customerId, minRisk]);
    return rows.map(shapePayment);
  },

  async getAuditEntries(db, { serverId, principal, limit = 20 }) {
    const where = []; const params = [];
    if (serverId) { where.push('server_id = ?'); params.push(serverId); }
    if (principal) { where.push('principal = ?'); params.push(principal); }
    const rows = await db('audit.select',
      `SELECT id, trace_id, principal, server_id, operation, target, outcome, detail, created_at FROM mcp_audit_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ${Number(limit)}`, params);
    const summary = await db('audit.summary',
      `SELECT outcome, COUNT(*) n FROM mcp_audit_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} GROUP BY outcome`, params);
    return { entries: rows.map(r => ({ ...r, id: Number(r.id), created_at: iso(r.created_at) })), summary: Object.fromEntries(summary.map(s => [s.outcome, Number(s.n)])) };
  },

  searchPolicies: (q, limit) => searchPolicies(q, limit),
  getPolicy: id => getPolicy(id),
  getCompliancePolicy: topic => COMPLIANCE_POLICIES.find(p => p.topic === topic || p.id === topic) || null,
  listCompliancePolicies: () => COMPLIANCE_POLICIES
};
