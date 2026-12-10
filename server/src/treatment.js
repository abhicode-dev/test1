// Interest and Fees (treatment) domain rules and service.
// This module has NO database or Express imports on purpose: the rules can be
// unit-tested with an in-memory repository (see server/test/).

export const ACCOUNT_TYPES = Object.freeze({
  CREDIT_CARD: 'Credit Card Pre Arrears',
  LINKED_CREDIT_CARD: 'Linked Credit Card Pre Arrears',
  PCA_MONTHLY_FEE: 'PCA with monthly fee',
  LOAN: 'Loan Pre Arrears'
});
export const ACCOUNT_TYPE_LIST = Object.values(ACCOUNT_TYPES);
export const isCreditCardType = type => type === ACCOUNT_TYPES.CREDIT_CARD || type === ACCOUNT_TYPES.LINKED_CREDIT_CARD;
export const isPcaType = type => type === ACCOUNT_TYPES.PCA_MONTHLY_FEE;

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Synthetic banner text. `element` is the page area that shows it ("key-notes" or "banners").
export const BANNERS = Object.freeze({
  [ACCOUNT_TYPES.PCA_MONTHLY_FEE]: { element: 'key-notes', text: 'This account charges a monthly fee. Ask the customer whether they want to change to an account without a monthly fee.' },
  [ACCOUNT_TYPES.CREDIT_CARD]: { element: 'key-notes', text: 'Interest on this credit card can be paused while the customer is in pre-arrears. Confirm whether the card is in order.' },
  [ACCOUNT_TYPES.LINKED_CREDIT_CARD]: { element: 'key-notes', text: 'Interest on these linked credit cards can be paused while the customer is in pre-arrears. Confirm whether each card is in order.' },
  [ACCOUNT_TYPES.LOAN]: { element: 'banners', text: 'This loan is in pre-arrears. Review the customer budget before agreeing next steps.' }
});
export const bannerFor = type => BANNERS[type] || { element: 'banners', text: '' };

export function normaliseAnswer(value, field = 'answer') {
  const v = String(value ?? '').trim().toUpperCase();
  if (v !== 'YES' && v !== 'NO') throw new HttpError(400, `${field} must be Yes or No.`);
  return v;
}
function toId(value, name = 'id') {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, `A valid ${name} is required.`);
  return n;
}
const positiveNumber = v => Number.isFinite(Number(v)) && Number(v) > 0;

// Turns an account row + its card rows into everything the UI needs to render.
export function buildAccountView(account, cards = []) {
  const type = account.account_type;
  const creditCard = isCreditCardType(type);
  const pca = isPcaType(type);
  const inOrderVisible = creditCard && account.interest_pause === 'YES';

  const cardViews = (creditCard ? cards : []).map(card => {
    const inOrder = inOrderVisible && card.in_order === 'YES';
    return {
      id: card.id,
      label: card.card_label,
      monthly_payment: Number(card.monthly_payment),
      in_order: inOrderVisible ? (card.in_order ?? null) : null,
      question_visible: inOrderVisible,
      on_budget: !inOrder,               // in order = payment is left off the budget
      available_for_treatment: inOrder
    };
  });

  const budgetItems = [];
  if (pca) budgetItems.push({ label: `${type} · Monthly fee`, amount: Number(account.monthly_amount) });
  if (type === ACCOUNT_TYPES.LOAN) budgetItems.push({ label: `${type} · Monthly payment`, amount: Number(account.monthly_amount) });
  for (const c of cardViews) if (c.on_budget) budgetItems.push({ label: `${type} · ${c.label}`, amount: c.monthly_payment });

  return {
    id: account.id,
    customer_id: account.customer_id,
    customer_name: account.customer_name ?? null,
    account_type: type,
    monthly_amount: Number(account.monthly_amount || 0),
    banner: bannerFor(type),
    questions: {
      interest_pause: { visible: creditCard, answer: creditCard ? (account.interest_pause ?? null) : null },
      in_order: { visible: inOrderVisible },
      change_account: { visible: pca, answer: pca ? (account.change_account ?? null) : null }
    },
    cards: cardViews,
    budget_items: budgetItems
  };
}

export function buildBudget(customerId, views) {
  const items = [];
  const treatment = [];
  for (const v of views) {
    for (const item of v.budget_items) items.push({ account_id: v.id, account_type: v.account_type, ...item });
    for (const c of v.cards) if (c.available_for_treatment) treatment.push({ account_id: v.id, account_type: v.account_type, label: `${v.account_type} · ${c.label}`, monthly_payment: c.monthly_payment });
  }
  const total = items.reduce((sum, i) => sum + i.amount, 0);
  return { customer_id: customerId, items, total_monthly: Math.round(total * 100) / 100, available_for_treatment: treatment };
}

// `repo` is any object implementing the methods used below (MySQL or in-memory).
export function createTreatmentService(repo) {
  async function mustGetAccount(id) {
    const account = await repo.getAccount(toId(id, 'account id'));
    if (!account) throw new HttpError(404, 'Treatment account not found.');
    return account;
  }
  async function viewOf(account) {
    const cards = isCreditCardType(account.account_type) ? await repo.listCards([account.id]) : [];
    return buildAccountView(account, cards);
  }
  async function viewsForCustomer(customerId) {
    const accounts = await repo.listAccounts(customerId);
    const cards = await repo.listCards(accounts.map(a => a.id));
    return accounts.map(a => buildAccountView(a, cards.filter(c => c.treatment_account_id === a.id)));
  }

  return {
    accountTypes: () => ACCOUNT_TYPE_LIST,

    async listAccounts(customerId) {
      return viewsForCustomer(customerId === undefined || customerId === '' ? undefined : toId(customerId, 'customer_id'));
    },

    async getAccount(id) {
      const account = await mustGetAccount(id);
      return { ...(await viewOf(account)), actions: await repo.listActions(account.id) };
    },

    async createAccount(input = {}) {
      const customerId = toId(input.customer_id, 'customer_id');
      const type = input.account_type;
      if (!ACCOUNT_TYPE_LIST.includes(type)) throw new HttpError(400, `account_type must be one of: ${ACCOUNT_TYPE_LIST.join(', ')}.`);
      let monthlyAmount = 0;
      let cards = [];
      if (isCreditCardType(type)) {
        cards = Array.isArray(input.cards) ? input.cards : [];
        const min = type === ACCOUNT_TYPES.LINKED_CREDIT_CARD ? 2 : 1;
        const max = type === ACCOUNT_TYPES.LINKED_CREDIT_CARD ? 5 : 1;
        if (cards.length < min || cards.length > max) throw new HttpError(400, `${type} needs ${min === max ? min : `${min} to ${max}`} card(s).`);
        if (!cards.every(c => positiveNumber(c.monthly_payment))) throw new HttpError(400, 'Each card needs a monthly_payment greater than 0.');
      } else {
        if (!positiveNumber(input.monthly_amount)) throw new HttpError(400, 'monthly_amount greater than 0 is required for this account type.');
        monthlyAmount = Number(input.monthly_amount);
      }
      const id = await repo.createAccount({ customer_id: customerId, account_type: type, monthly_amount: monthlyAmount });
      for (const [i, c] of cards.entries()) {
        await repo.createCard({ treatment_account_id: id, card_label: String(c.card_label || `Card ${i + 1}`).slice(0, 60), monthly_payment: Number(c.monthly_payment) });
      }
      return this.getAccount(id);
    },

    // Interest suppression question. Answering No clears every in-order answer.
    async setInterestPause(id, answerValue) {
      const account = await mustGetAccount(id);
      if (!isCreditCardType(account.account_type)) throw new HttpError(400, 'The interest suppression question does not apply to this account type.');
      const answer = normaliseAnswer(answerValue);
      await repo.updateAccount(account.id, { interest_pause: answer });
      if (answer === 'NO') await repo.resetCards(account.id);
      return this.getAccount(account.id);
    },

    // In-order credit card question (only asked after interest suppression = Yes).
    async setCardInOrder(cardId, answerValue) {
      const card = await repo.getCard(toId(cardId, 'card id'));
      if (!card) throw new HttpError(404, 'Credit card not found.');
      const account = await mustGetAccount(card.treatment_account_id);
      if (account.interest_pause !== 'YES') throw new HttpError(409, 'Select Yes for the interest suppression question first.');
      await repo.updateCard(card.id, { in_order: normaliseAnswer(answerValue) });
      return this.getAccount(account.id);
    },

    // changeAccount = No is stored directly. Yes is only stored by saving the Add action or account page.
    async setChangeAccount(id, answerValue) {
      const account = await mustGetAccount(id);
      if (!isPcaType(account.account_type)) throw new HttpError(400, 'The change account question only applies to a PCA with monthly fee.');
      const answer = normaliseAnswer(answerValue);
      if (answer === 'YES') throw new HttpError(400, 'Yes is recorded when the Add action or account page is saved.');
      await repo.updateAccount(account.id, { change_account: 'NO' });
      return this.getAccount(account.id);
    },

    // Add action or account page: Save => changeAccount Yes, Cancel => changeAccount No.
    async addAction(id, outcomeValue, note = '') {
      const account = await mustGetAccount(id);
      if (!isPcaType(account.account_type)) throw new HttpError(400, 'Add action or account only applies to a PCA with monthly fee.');
      const outcome = String(outcomeValue || '').trim().toUpperCase();
      if (outcome !== 'SAVE' && outcome !== 'CANCEL') throw new HttpError(400, 'outcome must be SAVE or CANCEL.');
      if (outcome === 'SAVE') {
        await repo.insertAction(account.id, 'SAVED', String(note || '').slice(0, 255));
        await repo.updateAccount(account.id, { change_account: 'YES' });
      } else {
        await repo.updateAccount(account.id, { change_account: 'NO' });
      }
      return this.getAccount(account.id);
    },

    async budget(customerId) {
      const id = toId(customerId, 'customer_id');
      return buildBudget(id, await viewsForCustomer(id));
    }
  };
}
