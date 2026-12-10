// MySQL implementation of the repository used by treatment.js.
import { query } from './db.js';

const ACCOUNT_COLUMNS = new Set(['interest_pause', 'change_account']);
const CARD_COLUMNS = new Set(['in_order']);

function setClause(fields, allowed) {
  const keys = Object.keys(fields).filter(k => allowed.has(k));
  return { sql: keys.map(k => `${k} = ?`).join(', '), params: keys.map(k => fields[k]) };
}

export const mysqlTreatmentRepo = {
  async listAccounts(customerId) {
    const base = 'SELECT t.*, c.full_name AS customer_name FROM treatment_accounts t JOIN customers c ON c.id = t.customer_id';
    return customerId === undefined
      ? query(`${base} ORDER BY t.id`)
      : query(`${base} WHERE t.customer_id = ? ORDER BY t.id`, [customerId]);
  },
  async getAccount(id) {
    const rows = await query('SELECT t.*, c.full_name AS customer_name FROM treatment_accounts t JOIN customers c ON c.id = t.customer_id WHERE t.id = ?', [id]);
    return rows[0] || null;
  },
  async listCards(accountIds) {
    if (!accountIds.length) return [];
    const marks = accountIds.map(() => '?').join(',');
    return query(`SELECT * FROM treatment_cards WHERE treatment_account_id IN (${marks}) ORDER BY id`, accountIds);
  },
  async getCard(id) {
    const rows = await query('SELECT * FROM treatment_cards WHERE id = ?', [id]);
    return rows[0] || null;
  },
  async createAccount({ customer_id, account_type, monthly_amount }) {
    const r = await query('INSERT INTO treatment_accounts(customer_id, account_type, monthly_amount) VALUES(?,?,?)', [customer_id, account_type, monthly_amount]);
    return r.insertId;
  },
  async createCard({ treatment_account_id, card_label, monthly_payment }) {
    const r = await query('INSERT INTO treatment_cards(treatment_account_id, card_label, monthly_payment) VALUES(?,?,?)', [treatment_account_id, card_label, monthly_payment]);
    return r.insertId;
  },
  async updateAccount(id, fields) {
    const { sql, params } = setClause(fields, ACCOUNT_COLUMNS);
    if (sql) await query(`UPDATE treatment_accounts SET ${sql} WHERE id = ?`, [...params, id]);
  },
  async updateCard(id, fields) {
    const { sql, params } = setClause(fields, CARD_COLUMNS);
    if (sql) await query(`UPDATE treatment_cards SET ${sql} WHERE id = ?`, [...params, id]);
  },
  async resetCards(accountId) {
    await query('UPDATE treatment_cards SET in_order = NULL WHERE treatment_account_id = ?', [accountId]);
  },
  async insertAction(accountId, outcome, note) {
    await query('INSERT INTO treatment_actions(treatment_account_id, outcome, note) VALUES(?,?,?)', [accountId, outcome, note]);
  },
  async listActions(accountId) {
    return query('SELECT id, outcome, note, created_at FROM treatment_actions WHERE treatment_account_id = ? ORDER BY id DESC', [accountId]);
  }
};
