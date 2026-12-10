// Multi-MCP-server orchestration for "complete financial summary for customer N".
//
// Plan (a small DAG, decided from data - not "call every tool"):
//   stage 1  customer.get_customer_profile           (gate: customer must exist & be accessible)
//   stage 2  in PARALLEL, only where the profile shows a relationship:
//            loans.get_customer_loans               if relationships.loans > 0
//            credit.get_credit_usage                if relationships.credit_accounts > 0
//            interest_fees.list_customer_treatment_accounts  if relationships.treatment_accounts > 0
//            budget.get_customer_budget             if relationships.treatment_accounts > 0 (budget derives from them)
//            payments.get_payment_history (limit 5) always (recent activity)
//   stage 3  policy.search_banking_policy with a query built from what stage 2 found
//
// Guarantees: duplicate calls are de-duplicated; a failed server never produces invented data;
// cross-server inconsistencies (profile counts vs. domain results) are reported as conflicts.
import { manager } from '../runtime.js';

const stable = v => JSON.stringify(v, Object.keys(v || {}).sort());

export function createCallCache(parentSpan) {
  const cache = new Map();
  const calls = [];
  let seq = 0;
  return {
    calls,
    duplicatesPrevented: 0,
    async call(serverId, toolName, args, { stage, reason, opts = {} } = {}) {
      const key = `${serverId}/${toolName}/${stable(args)}`;
      if (cache.has(key)) { this.duplicatesPrevented++; return cache.get(key); }
      const order = ++seq;
      const startedAt = new Date().toISOString();
      const p = manager.callTool(serverId, toolName, args, { parentSpan, ...opts }).then(r => {
        calls.push({ order, stage, reason, serverId, toolName, arguments: args, startedAt, endedAt: new Date().toISOString(), ok: r.ok, errorCode: r.errorCode, error: r.error, latencyMs: r.latencyMs, attempts: r.attempts, spanId: r.spanId, structuredContent: r.structuredContent, rpc: r.rpc });
        return r;
      });
      cache.set(key, p);
      return p;
    }
  };
}

export async function orchestrateFinancialSummary(customerId, { parentSpan, cache = createCallCache(parentSpan) } = {}) {
  const plan = [];
  const unavailable = [];
  const conflicts = [];
  const data = {};

  // ---- stage 1: identity gate
  plan.push({ stage: 1, serverId: 'customer', toolName: 'get_customer_profile', decision: 'SELECTED', reason: 'Required first: confirms the customer exists and is accessible, and tells us which relationships to fetch.' });
  const profile = await cache.call('customer', 'get_customer_profile', { customer_id: customerId }, { stage: 1, reason: 'identity gate' });
  if (!profile.ok) {
    return { customerId, aborted: true, abortReason: `Customer profile unavailable (${profile.errorCode}): ${profile.error}`, plan, calls: cache.calls, unavailable: [{ serverId: 'customer', toolName: 'get_customer_profile', reason: profile.error }], conflicts, data, duplicatesPrevented: cache.duplicatesPrevented };
  }
  data.profile = profile.structuredContent.profile;
  const rel = data.profile.relationships || {};

  // ---- stage 2: parallel, relevance-gated
  const stage2 = [
    { serverId: 'loans', toolName: 'get_customer_loans', args: { customer_id: customerId }, needed: rel.loans > 0, why: `profile shows ${rel.loans} loan(s)`, key: 'loans' },
    { serverId: 'credit', toolName: 'get_credit_usage', args: { customer_id: customerId }, needed: rel.credit_accounts > 0, why: `profile shows ${rel.credit_accounts} credit account(s)`, key: 'credit' },
    { serverId: 'interest_fees', toolName: 'list_customer_treatment_accounts', args: { customer_id: customerId }, needed: rel.treatment_accounts > 0, why: `profile shows ${rel.treatment_accounts} treatment account(s)`, key: 'treatment' },
    { serverId: 'budget', toolName: 'get_customer_budget', args: { customer_id: customerId }, needed: rel.treatment_accounts > 0, why: 'budget is derived from treatment accounts', key: 'budget' },
    { serverId: 'payments', toolName: 'get_payment_history', args: { customer_id: customerId, limit: 5 }, needed: true, why: 'recent payment activity is part of a financial summary', key: 'payments' }
  ];
  for (const s of stage2) plan.push({ stage: 2, serverId: s.serverId, toolName: s.toolName, decision: s.needed ? 'SELECTED' : 'SKIPPED', reason: s.needed ? s.why : `not needed: ${s.why}`, parallel: true });

  const results = await Promise.all(stage2.filter(s => s.needed).map(async s => [s, await cache.call(s.serverId, s.toolName, s.args, { stage: 2, reason: s.why })]));
  for (const [s, r] of results) {
    if (r.ok) data[s.key] = r.structuredContent;
    else unavailable.push({ serverId: s.serverId, toolName: s.toolName, errorCode: r.errorCode, reason: r.error });
  }

  // ---- cross-server consistency checks (profile is the reference for counts)
  const compare = (label, expected, actualObj, actualCount, serverId) => {
    if (actualObj && expected !== actualCount) conflicts.push({ field: label, sources: [{ serverId: 'customer', value: expected }, { serverId, value: actualCount }], note: `Customer profile reports ${expected} ${label}, ${serverId} returned ${actualCount}. Not reconciled automatically.` });
  };
  compare('loans', rel.loans, data.loans, data.loans?.count, 'loans');
  compare('credit accounts', rel.credit_accounts, data.credit, data.credit?.accounts?.length, 'credit');
  compare('treatment accounts', rel.treatment_accounts, data.treatment, data.treatment?.count, 'interest_fees');

  // ---- stage 3: policy context built from what we found
  const topics = [];
  if (data.loans?.loans?.length) topics.push('loan review approval');
  if (data.credit) topics.push('credit limit');
  if (data.treatment?.accounts?.length) topics.push('interest pre-arrears budget');
  if (topics.length) {
    const q = topics.join(' ');
    plan.push({ stage: 3, serverId: 'policy', toolName: 'search_banking_policy', decision: 'SELECTED', reason: `depends on stage 2: policies for ${topics.join(', ')}` });
    const pol = await cache.call('policy', 'search_banking_policy', { query: q, limit: 3 }, { stage: 3, reason: 'policy context' });
    if (pol.ok) data.policies = pol.structuredContent.results;
    else unavailable.push({ serverId: 'policy', toolName: 'search_banking_policy', errorCode: pol.errorCode, reason: pol.error });
  } else {
    plan.push({ stage: 3, serverId: 'policy', toolName: 'search_banking_policy', decision: 'SKIPPED', reason: 'no products found that need policy context' });
  }

  return { customerId, aborted: false, plan, calls: cache.calls.sort((a, b) => a.order - b.order), unavailable, conflicts, data, duplicatesPrevented: cache.duplicatesPrevented };
}

const inr = n => `INR ${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** Deterministic, grounded summary text: every figure comes from an MCP result. */
export function composeFinancialSummary(o) {
  if (o.aborted) return `I could not produce a financial summary for customer ${o.customerId}: ${o.abortReason}. No figures are shown because none could be verified.`;
  const d = o.data; const lines = [];
  lines.push(`**Financial summary for customer ${d.profile.id} (${d.profile.full_name})**`);
  if (d.loans) lines.push(`- Loans: ${d.loans.count} application(s): ${d.loans.loans.map(l => `#${l.id} ${l.loan_type} ${inr(l.amount)} (${l.status})`).join('; ')}.`);
  if (d.credit) lines.push(`- Credit: used ${inr(d.credit.total_used)} across ${d.credit.accounts.length} account(s), utilisation ${d.credit.overall_utilisation_pct}%.`);
  if (d.treatment) lines.push(`- Interest & fees treatment accounts: ${d.treatment.count} (${d.treatment.accounts.map(a => a.account_type).join(', ')}).`);
  if (d.budget) lines.push(`- Monthly budget total: ${inr(d.budget.total_monthly)}; cards available for treatment: ${d.budget.available_for_treatment.length}.`);
  if (d.payments) lines.push(`- Recent payments: ${d.payments.count} shown; ${d.payments.payments.filter(p => p.status === 'PENDING').length} pending, ${d.payments.payments.filter(p => p.flagged).length} flagged for review.`);
  if (d.policies?.length) lines.push(`- Relevant policies: ${d.policies.map(p => `${p.id} ${p.title}`).join('; ')}.`);
  for (const p of o.plan.filter(x => x.decision === 'SKIPPED')) lines.push(`- Not retrieved (${p.serverId}): ${p.reason}.`);
  if (o.unavailable.length) lines.push(`\n**Could not be retrieved:** ${o.unavailable.map(u => `${u.serverId}/${u.toolName} (${u.errorCode})`).join('; ')}. I have not estimated or filled in this information.`);
  if (o.conflicts.length) lines.push(`\n**Data conflict detected:** ${o.conflicts.map(c => c.note).join(' ')} Please verify with the source system before relying on these figures.`);
  return lines.join('\n');
}
