// Each test mirrors a scenario from qa-tests/e2e/features/interestAndFees.feature.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTreatmentService, ACCOUNT_TYPES as T, BANNERS } from '../src/treatment.js';
import { createMemoryRepo } from './memoryRepo.js';

const setup = () => { const repo = createMemoryRepo(); return { repo, svc: createTreatmentService(repo) }; };
const creditCard = svc => svc.createAccount({ customer_id: 1, account_type: T.CREDIT_CARD, cards: [{ monthly_payment: 4500 }] });
const pca = svc => svc.createAccount({ customer_id: 2, account_type: T.PCA_MONTHLY_FEE, monthly_amount: 250 });
const labels = budget => budget.items.map(i => i.label);

test('credit card: pause Yes + in-order Yes -> payment off budget, card available for treatment', async () => {
  const { svc } = setup();
  const acct = await creditCard(svc);
  assert.equal(acct.questions.interest_pause.visible, true);        // question appears
  assert.equal(acct.questions.in_order.visible, false);             // not yet
  let v = await svc.setInterestPause(acct.id, 'Yes');
  assert.equal(v.questions.in_order.visible, true);                 // yes/no card question appears
  v = await svc.setCardInOrder(v.cards[0].id, 'Yes');
  assert.equal(v.cards[0].on_budget, false);
  assert.equal(v.cards[0].available_for_treatment, true);
  const budget = await svc.budget(1);
  assert.deepEqual(budget.items, []);
  assert.equal(budget.available_for_treatment.length, 1);
});

test('credit card: pause Yes + in-order No -> payment on budget, card not available', async () => {
  const { svc } = setup();
  const acct = await creditCard(svc);
  let v = await svc.setInterestPause(acct.id, 'YES');
  v = await svc.setCardInOrder(v.cards[0].id, 'No');
  assert.equal(v.cards[0].on_budget, true);
  assert.equal(v.cards[0].available_for_treatment, false);
  const budget = await svc.budget(1);
  assert.equal(budget.total_monthly, 4500);
  assert.equal(budget.available_for_treatment.length, 0);
});

test('credit card: pause No -> in-order question does not appear and earlier answers are cleared', async () => {
  const { svc } = setup();
  const acct = await creditCard(svc);
  let v = await svc.setInterestPause(acct.id, 'YES');
  await svc.setCardInOrder(v.cards[0].id, 'YES');
  v = await svc.setInterestPause(acct.id, 'NO');
  assert.equal(v.questions.in_order.visible, false);
  assert.equal(v.cards[0].question_visible, false);
  assert.equal(v.cards[0].in_order, null);
  assert.equal(v.cards[0].on_budget, true);
  v = await svc.setInterestPause(acct.id, 'YES');                    // asking again starts clean
  assert.equal(v.cards[0].in_order, null);
});

test('in-order answer is refused until interest suppression is Yes', async () => {
  const { svc } = setup();
  const acct = await creditCard(svc);
  await assert.rejects(() => svc.setCardInOrder(acct.cards[0].id, 'YES'), { status: 409 });
});

test('linked credit cards: card1 No + card2 Yes -> card1 on budget, card2 in treatment', async () => {
  const { svc } = setup();
  const acct = await svc.createAccount({ customer_id: 1, account_type: T.LINKED_CREDIT_CARD, cards: [{ monthly_payment: 3000 }, { monthly_payment: 2500 }] });
  let v = await svc.setInterestPause(acct.id, 'YES');
  await svc.setCardInOrder(v.cards[0].id, 'NO');
  v = await svc.setCardInOrder(v.cards[1].id, 'YES');
  assert.equal(v.cards[0].on_budget, true);
  assert.equal(v.cards[1].available_for_treatment, true);
  const budget = await svc.budget(1);
  assert.deepEqual(labels(budget), [`${T.LINKED_CREDIT_CARD} · Card 1`]);
  assert.deepEqual(budget.available_for_treatment.map(i => i.label), [`${T.LINKED_CREDIT_CARD} · Card 2`]);
});

test('PCA: changeAccount question appears; Yes then Save -> Yes is selected', async () => {
  const { svc, repo } = setup();
  const acct = await pca(svc);
  assert.equal(acct.questions.change_account.visible, true);
  assert.equal(acct.questions.change_account.answer, null);
  await assert.rejects(() => svc.setChangeAccount(acct.id, 'YES'), { status: 400 }); // Yes goes through the Add action page
  const v = await svc.addAction(acct.id, 'SAVE', 'Move to fee-free account');
  assert.equal(v.questions.change_account.answer, 'YES');
  assert.equal(repo.actions.length, 1);
  assert.equal(v.actions[0].outcome, 'SAVED');
});

test('PCA: Yes then Cancel -> No is selected by default and nothing is saved', async () => {
  const { svc, repo } = setup();
  const acct = await pca(svc);
  const v = await svc.addAction(acct.id, 'CANCEL');
  assert.equal(v.questions.change_account.answer, 'NO');
  assert.equal(repo.actions.length, 0);
});

test('PCA: the monthly fee is on the budget; interest questions do not apply', async () => {
  const { svc } = setup();
  const acct = await pca(svc);
  assert.equal(acct.questions.interest_pause.visible, false);
  await assert.rejects(() => svc.setInterestPause(acct.id, 'YES'), { status: 400 });
  assert.deepEqual(labels(await svc.budget(2)), [`${T.PCA_MONTHLY_FEE} · Monthly fee`]);
});

test('banner text: right element and text per account type', async () => {
  const { svc } = setup();
  const loan = await svc.createAccount({ customer_id: 2, account_type: T.LOAN, monthly_amount: 12000 });
  assert.deepEqual(loan.banner, BANNERS[T.LOAN]);
  assert.equal(loan.banner.element, 'banners');
  assert.equal((await pca(svc)).banner.element, 'key-notes');
  assert.equal((await creditCard(svc)).banner.element, 'key-notes');
});

test('validation: bad inputs are rejected with 400/404', async () => {
  const { svc } = setup();
  await assert.rejects(() => svc.createAccount({ customer_id: 1, account_type: 'Savings' }), { status: 400 });
  await assert.rejects(() => svc.createAccount({ customer_id: 1, account_type: T.CREDIT_CARD, cards: [] }), { status: 400 });
  await assert.rejects(() => svc.createAccount({ customer_id: 1, account_type: T.LINKED_CREDIT_CARD, cards: [{ monthly_payment: 10 }] }), { status: 400 });
  await assert.rejects(() => svc.createAccount({ customer_id: 1, account_type: T.LOAN, monthly_amount: 0 }), { status: 400 });
  await assert.rejects(() => svc.getAccount(999), { status: 404 });
  await assert.rejects(() => svc.getAccount('abc'), { status: 400 });
  const acct = await creditCard(svc);
  await assert.rejects(() => svc.setInterestPause(acct.id, 'maybe'), { status: 400 });
  await assert.rejects(() => svc.budget(undefined), { status: 400 });
});
