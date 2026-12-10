
import React, { useEffect, useState } from 'react';
import { api } from './api';
import { Plus, Bot, Send } from 'lucide-react';

const money = n =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0
  }).format(n || 0);

const TYPES = [
  'Credit Card Pre Arrears',
  'Linked Credit Card Pre Arrears',
  'PCA with monthly fee',
  'Loan Pre Arrears'
];

function Field({ label, children }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

function YesNo({ testId, value, onChange, disabled }) {
  return (
    <div className="yn" role="group">
      {['YES', 'NO'].map(a => (
        <button
          type="button"
          key={a}
          data-testid={`${testId}-${a.toLowerCase()}`}
          className={value === a ? 'selected' : ''}
          aria-pressed={value === a}
          disabled={disabled}
          onClick={() => onChange(a)}
        >
          {a === 'YES' ? 'Yes' : 'No'}
        </button>
      ))}
    </div>
  );
}

function CustomerPicker({ customers, value, onChange }) {
  return (
    <Field label="Customer">
      <select
        data-testid="customer-select"
        value={value}
        onChange={e => onChange(e.target.value)}
      >
        {customers.length ? (
          customers.map(c => (
            <option key={c.id} value={c.id}>
              {c.id} — {c.full_name}
            </option>
          ))
        ) : (
          <option value="">No customers yet</option>
        )}
      </select>
    </Field>
  );
}

// Shared customer selection between Interest & Fees and Budget tabs.
let sharedCustomerId = '';

function useCustomerId(customers) {
  const [customerId, setId] = useState(sharedCustomerId);

  const setCustomerId = id => {
    sharedCustomerId = String(id);
    setId(String(id));
  };

  useEffect(() => {
    if (!customers.length) {
      setCustomerId('');
      return;
    }

    if (!customers.some(c => String(c.id) === String(customerId))) {
      setCustomerId(Math.min(...customers.map(c => c.id)));
    }
  }, [customers]);

  return [customerId, setCustomerId];
}

// --------------------------------------------------
// INTEREST & FEES TAB
// --------------------------------------------------

export function InterestAndFeesTab({ customers, setNotice }) {
  const [customerId, setCustomerId] = useCustomerId(customers);

  const [accounts, setAccounts] = useState([]);
  const [accountId, setAccountId] = useState('');
  const [mode, setMode] = useState('main');
  const [note, setNote] = useState('');

  const [form, setForm] = useState({
    account_type: TYPES[0],
    monthly_amount: '',
    card1: '',
    card2: ''
  });

  const account = accounts.find(
    a => String(a.id) === String(accountId)
  );

  async function load(selectId) {
    if (!customerId) {
      setAccounts([]);
      setAccountId('');
      return;
    }

    try {
      const list = await api(
        `/api/treatment/accounts?customer_id=${customerId}`
      );

      setAccounts(list);

      setAccountId(prev =>
        selectId ??
        (
          list.some(a => String(a.id) === String(prev))
            ? prev
            : (list[0]?.id ?? '')
        )
      );
    } catch (e) {
      setNotice(e.message);
    }
  }

  useEffect(() => {
    setMode('main');
    load();
  }, [customerId]);

  useEffect(() => {
    setMode('main');
  }, [accountId]);

  async function mutate(fn) {
    setNotice('');

    try {
      const updated = await fn();

      setAccounts(prev =>
        prev.map(a => a.id === updated.id ? updated : a)
      );
    } catch (e) {
      setNotice(e.message);
    }
  }

  const put = (path, answer) =>
    mutate(() =>
      api(path, {
        method: 'PUT',
        body: JSON.stringify({ answer })
      })
    );

  const saveAction = outcome =>
    mutate(async () => {
      const r = await api(
        `/api/treatment/accounts/${account.id}/add-action`,
        {
          method: 'POST',
          body: JSON.stringify({ outcome, note })
        }
      );

      setMode('main');
      setNote('');

      return r;
    });

  function chooseChangeAccount(answer) {
    if (answer === 'YES') {
      setMode('addAction');
    } else {
      setMode('main');

      put(
        `/api/treatment/accounts/${account.id}/change-account`,
        'NO'
      );
    }
  }

  async function createAccount(e) {
    e.preventDefault();
    setNotice('');

    const body = {
      customer_id: Number(customerId),
      account_type: form.account_type
    };

    if (form.account_type === TYPES[0]) {
      body.cards = [
        { monthly_payment: Number(form.card1) }
      ];
    } else if (form.account_type === TYPES[1]) {
      body.cards = [
        { monthly_payment: Number(form.card1) },
        { monthly_payment: Number(form.card2) }
      ];
    } else {
      body.monthly_amount = Number(form.monthly_amount);
    }

    try {
      const created = await api('/api/treatment/accounts', {
        method: 'POST',
        body: JSON.stringify(body)
      });

      setNotice(
        `${created.account_type} account ${created.id} added.`
      );

      setForm({
        ...form,
        monthly_amount: '',
        card1: '',
        card2: ''
      });

      await load(created.id);
    } catch (err) {
      setNotice(err.message);
    }
  }

  const isCard =
    form.account_type === TYPES[0] ||
    form.account_type === TYPES[1];

  return (
    <div className="two-col fees">

      {/* Existing Interest & Fees account management */}

      <section
        className="panel"
        data-testid="interest-and-fees-page"
      >
        <h2>Interest and fees</h2>

        <p className="muted">
          Answer the questions on the customer's behalf.
          The budget page updates from these answers.
        </p>

        <CustomerPicker
          customers={customers}
          value={customerId}
          onChange={setCustomerId}
        />

        <Field label="Account">
          <select
            data-testid="account-select"
            value={accountId}
            onChange={e => setAccountId(e.target.value)}
          >
            {accounts.length ? (
              accounts.map(a => (
                <option key={a.id} value={a.id}>
                  #{a.id} · {a.account_type}
                </option>
              ))
            ) : (
              <option value="">No treatment accounts yet</option>
            )}
          </select>
        </Field>

        {account && mode === 'main' && (
          <div
            className="fees-body"
            data-testid="account-panel"
            data-account-type={account.account_type}
          >
            <div
              className="banner"
              data-testid={account.banner.element}
            >
              {account.banner.text}
            </div>

            {account.questions.interest_pause.visible && (
              <div
                className="question"
                data-testid="interest-pause-question"
              >
                <b>Does the customer want to pause interest?</b>

                <YesNo
                  testId="interestPause"
                  value={account.questions.interest_pause.answer}
                  onChange={a =>
                    put(
                      `/api/treatment/accounts/${account.id}/interest-pause`,
                      a
                    )
                  }
                />
              </div>
            )}

            {account.cards.map((c, i) => (
              <div
                className="question card-q"
                key={c.id}
                data-testid={`card-${i + 1}`}
              >
                <div className="card-head">
                  <b>{c.label}</b>
                  <span>{money(c.monthly_payment)} / month</span>
                </div>

                {c.question_visible ? (
                  <>
                    <p>Is this credit card in order?</p>

                    <YesNo
                      testId={`inOrder-${i + 1}`}
                      value={c.in_order}
                      onChange={a =>
                        put(
                          `/api/treatment/cards/${c.id}/in-order`,
                          a
                        )
                      }
                    />
                  </>
                ) : (
                  <p className="muted">
                    The in-order question appears when interest
                    suppression is Yes.
                  </p>
                )}

                <div className="chips">
                  <span
                    className={`chip ${c.on_budget ? 'warn' : 'ok'}`}
                    data-testid={`card-${i + 1}-budget`}
                  >
                    {c.on_budget
                      ? 'Payment on budget'
                      : 'Payment not on budget'}
                  </span>

                  <span
                    className={`chip ${
                      c.available_for_treatment ? 'ok' : 'muted-chip'
                    }`}
                    data-testid={`card-${i + 1}-treatment`}
                  >
                    {c.available_for_treatment
                      ? 'Available for treatment'
                      : 'Not available for treatment'}
                  </span>
                </div>
              </div>
            ))}

            {account.questions.change_account.visible && (
              <div
                className="question"
                data-testid="change-account-question"
              >
                <b>Does the customer want to change account?</b>

                <YesNo
                  testId="changeAccount"
                  value={account.questions.change_account.answer}
                  onChange={chooseChangeAccount}
                />
              </div>
            )}
          </div>
        )}

        {account && mode === 'addAction' && (
          <div
            className="fees-body"
            data-testid="add-action-page"
          >
            <h3>Add action or account</h3>

            <p className="muted">
              Record the change-account action for this PCA,
              then save or cancel.
            </p>

            <Field label="Action note">
              <textarea
                data-testid="add-action-note"
                value={note}
                onChange={e => setNote(e.target.value)}
                placeholder="e.g. Move to an account without a monthly fee"
              />
            </Field>

            <div className="btn-row">
              <button
                type="button"
                className="primary"
                data-testid="addAction-save"
                onClick={() => saveAction('SAVE')}
              >
                Save
              </button>

              <button
                type="button"
                className="secondary"
                data-testid="addAction-cancel"
                onClick={() => saveAction('CANCEL')}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Existing Add Account form */}

      <section className="panel">
        <h2>Add account for treatment</h2>

        <p className="muted">
          Creates a synthetic account for the selected customer.
        </p>

        <form onSubmit={createAccount}>
          <Field label="Account type">
            <select
              value={form.account_type}
              onChange={e =>
                setForm({
                  ...form,
                  account_type: e.target.value
                })
              }
            >
              {TYPES.map(t => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </Field>

          {isCard ? (
            <>
              <Field label="Card 1 monthly payment (INR)">
                <input
                  required
                  type="number"
                  min="1"
                  value={form.card1}
                  onChange={e =>
                    setForm({ ...form, card1: e.target.value })
                  }
                />
              </Field>

              {form.account_type === TYPES[1] && (
                <Field label="Card 2 monthly payment (INR)">
                  <input
                    required
                    type="number"
                    min="1"
                    value={form.card2}
                    onChange={e =>
                      setForm({ ...form, card2: e.target.value })
                    }
                  />
                </Field>
              )}
            </>
          ) : (
            <Field
              label={
                form.account_type === TYPES[2]
                  ? 'Monthly fee (INR)'
                  : 'Monthly payment (INR)'
              }
            >
              <input
                required
                type="number"
                min="1"
                value={form.monthly_amount}
                onChange={e =>
                  setForm({
                    ...form,
                    monthly_amount: e.target.value
                  })
                }
              />
            </Field>
          )}

          <button
            className="primary"
            disabled={!customerId}
          >
            Add account <Plus size={15} />
          </button>
        </form>
      </section>

      {/* New Interest & Fees AI Agent */}

      <InterestFeesAgentChat customerId={customerId} />

    </div>
  );
}

// --------------------------------------------------
// INTEREST & FEES AI AGENT CHAT
// --------------------------------------------------

function InterestFeesAgentChat({ customerId }) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function sendMessage(e) {
    e.preventDefault();

    const question = input.trim();

    if (!question || busy) return;

    if (!customerId) {
      setError('Please select a customer first.');
      return;
    }

    const userMessage = {
      role: 'user',
      content: question
    };

    const updatedMessages = [...messages, userMessage];

    setMessages(updatedMessages);
    setInput('');
    setError('');
    setBusy(true);

    try {
      const response = await api(
        '/api/interest-fees-agent/chat',
        {
          method: 'POST',
          body: JSON.stringify({
            message: `The selected customer ID is ${customerId}. User question: ${question}`,
            history: messages
          })
        }
      );

      setMessages([
        ...updatedMessages,
        {
          role: 'assistant',
          content: response.answer,
          tool_calls: response.tool_calls || [],
          agent_run_id: response.agent_run_id
        }
      ]);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="panel"
      style={{
        gridColumn: '1 / -1',
        marginTop: 20
      }}
    >
      <h2>
        <Bot size={20} style={{ verticalAlign: 'middle' }} />
        {' '}Interest & Fees AI Agent
      </h2>

      <p className="muted">
        Ask questions about the selected customer's treatment
        accounts, credit cards and budget. The agent retrieves
        information using banking tools and does not modify
        customer records.
      </p>

      <div
        style={{
          minHeight: 180,
          maxHeight: 400,
          overflowY: 'auto',
          padding: 16,
          background: '#f7f8fc',
          borderRadius: 8,
          marginBottom: 16
        }}
      >
        {messages.length === 0 && (
          <p className="muted">
            Example: Show me all interest and fees treatment
            accounts for this customer.
          </p>
        )}

        {messages.map((message, index) => (
          <div
            key={index}
            style={{ marginBottom: 18 }}
          >
            <strong>
              {message.role === 'user' ? 'You' : 'AI Agent'}
            </strong>

            <p style={{ whiteSpace: 'pre-wrap' }}>
              {message.content}
            </p>

            {message.tool_calls?.length > 0 && (
              <div className="chips">
                <span className="chip ok">
                  Tools used: {message.tool_calls.join(', ')}
                </span>
              </div>
            )}

            {message.agent_run_id && (
              <p className="muted" style={{ fontSize: 12 }}>
                Agent run: {message.agent_run_id}
              </p>
            )}
          </div>
        ))}

        {busy && (
          <p className="muted">
            AI Agent is retrieving information...
          </p>
        )}
      </div>

      {error && (
        <p style={{ color: '#c0392b' }}>
          {error}
        </p>
      )}

      <form onSubmit={sendMessage}>
        <Field label="Ask the Interest & Fees Agent">
          <textarea
            value={input}
            onChange={e => setInput(e.target.value)}
            placeholder="e.g. Show me the customer's treatment accounts"
            rows={3}
            disabled={busy}
          />
        </Field>

        <button
          type="submit"
          className="primary"
          disabled={busy || !input.trim() || !customerId}
        >
          <Send size={15} />
          {' '}
          {busy ? 'Processing...' : 'Ask AI Agent'}
        </button>
      </form>
    </section>
  );
}

// --------------------------------------------------
// BUDGET TAB
// --------------------------------------------------

export function BudgetTab({ customers, setNotice }) {
  const [customerId, setCustomerId] = useCustomerId(customers);
  const [budget, setBudget] = useState(null);

  useEffect(() => {
    if (!customerId) {
      setBudget(null);
      return;
    }

    api(`/api/treatment/budget?customer_id=${customerId}`)
      .then(setBudget)
      .catch(e => setNotice(e.message));
  }, [customerId]);

  return (
    <div className="two-col fees">

      <section
        className="panel"
        data-testid="budget-page"
      >
        <h2>Your budget</h2>

        <p className="muted">
          Monthly payments that count towards the customer's budget.
        </p>

        <CustomerPicker
          customers={customers}
          value={customerId}
          onChange={setCustomerId}
        />

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Item</th>
                <th>Monthly amount</th>
              </tr>
            </thead>

            <tbody>
              {budget?.items.length ? (
                budget.items.map((i, k) => (
                  <tr
                    key={k}
                    data-testid="budget-item"
                    data-account-id={i.account_id}
                    data-label={i.label}
                  >
                    <td>{i.label}</td>
                    <td>{money(i.amount)}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan="2" className="empty">
                    No monthly payments on this budget.
                  </td>
                </tr>
              )}
            </tbody>

            {budget && (
              <tfoot>
                <tr>
                  <th>Total</th>
                  <th data-testid="budget-total">
                    {money(budget.total_monthly)}
                  </th>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </section>

      <section
        className="panel"
        data-testid="treatment-page"
      >
        <h2>Available for treatment</h2>

        <p className="muted">
          Credit cards the customer confirmed are in order.
        </p>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Credit card</th>
                <th>Monthly payment</th>
              </tr>
            </thead>

            <tbody>
              {budget?.available_for_treatment.length ? (
                budget.available_for_treatment.map((i, k) => (
                  <tr
                    key={k}
                    data-testid="treatment-item"
                    data-account-id={i.account_id}
                    data-label={i.label}
                  >
                    <td>{i.label}</td>
                    <td>{money(i.monthly_payment)}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan="2" className="empty">
                    No credit cards are available for treatment.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

    </div>
  );
}
