// In-memory repository with the same methods as src/treatmentRepo.js (used by tests).
export function createMemoryRepo({ customers = [{ id: 1, full_name: 'Aarav Mehta' }, { id: 2, full_name: 'Priya Sharma' }] } = {}) {
  let accountId = 0, cardId = 0, actionId = 0;
  const accounts = [], cards = [], actions = [];
  const clone = o => (o ? { ...o } : null);
  return {
    accounts, cards, actions,
    async listAccounts(customerId) {
      return accounts.filter(a => customerId === undefined || a.customer_id === customerId).map(clone);
    },
    async getAccount(id) { return clone(accounts.find(a => a.id === id)); },
    async listCards(ids) { return cards.filter(c => ids.includes(c.treatment_account_id)).map(clone); },
    async getCard(id) { return clone(cards.find(c => c.id === id)); },
    async createAccount({ customer_id, account_type, monthly_amount }) {
      const customer = customers.find(c => c.id === customer_id);
      if (!customer) { const e = new Error('no such customer'); e.code = 'ER_NO_REFERENCED_ROW_2'; throw e; }
      accounts.push({ id: ++accountId, customer_id, customer_name: customer.full_name, account_type, monthly_amount, interest_pause: null, change_account: null });
      return accountId;
    },
    async createCard({ treatment_account_id, card_label, monthly_payment }) {
      cards.push({ id: ++cardId, treatment_account_id, card_label, monthly_payment, in_order: null });
      return cardId;
    },
    async updateAccount(id, fields) { Object.assign(accounts.find(a => a.id === id), fields); },
    async updateCard(id, fields) { Object.assign(cards.find(c => c.id === id), fields); },
    async resetCards(accountIdValue) { cards.filter(c => c.treatment_account_id === accountIdValue).forEach(c => { c.in_order = null; }); },
    async insertAction(accountIdValue, outcome, note) { actions.push({ id: ++actionId, treatment_account_id: accountIdValue, outcome, note }); },
    async listActions(accountIdValue) { return actions.filter(a => a.treatment_account_id === accountIdValue).reverse().map(clone); }
  };
}
