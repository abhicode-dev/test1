// Client-side handling of elicitation/create requests.
// Either a scripted answer is queued for the next request (automated tests), or the request
// waits in a pending queue until a human answers in the UI (or the wait times out).
import { randomUUID } from 'node:crypto';

const pending = new Map(); // id -> { id, serverId, message, requestedSchema, createdAt, resolve, timer }
const scripted = new Map(); // serverId -> [answer]
const history = [];

function remember(entry) { history.unshift(entry); if (history.length > 100) history.pop(); }

export function queueScriptedAnswer(serverId, answer) {
  scripted.set(serverId, [...(scripted.get(serverId) || []), answer]);
}
export function clearScripted(serverId) { scripted.delete(serverId); }

/** Called by the MCP client's ElicitRequest handler. Returns an ElicitResult. */
export function handleElicitation(serverId, params, { uiTimeoutMs = 120000 } = {}) {
  const queue = scripted.get(serverId);
  if (queue?.length) {
    const answer = queue.shift();
    remember({ id: randomUUID(), serverId, message: params.message, mode: 'scripted', answer, at: new Date().toISOString() });
    if (answer.delayMs) return new Promise(r => setTimeout(() => r(stripScript(answer)), answer.delayMs));
    return Promise.resolve(stripScript(answer));
  }
  return new Promise(resolve => {
    const id = randomUUID();
    const timer = setTimeout(() => {
      pending.delete(id);
      remember({ id, serverId, message: params.message, mode: 'ui', answer: { action: 'cancel' }, timedOut: true, at: new Date().toISOString() });
      resolve({ action: 'cancel' });
    }, uiTimeoutMs);
    pending.set(id, { id, serverId, message: params.message, requestedSchema: params.requestedSchema, createdAt: new Date().toISOString(), resolve, timer });
  });
}

const stripScript = ({ delayMs, ...answer }) => answer;

export function listPendingElicitations() {
  return [...pending.values()].map(({ resolve, timer, ...rest }) => rest);
}

/** action: accept | decline | cancel; content only for accept. */
export function respondToElicitation(id, { action, content }) {
  const p = pending.get(id);
  if (!p) throw Object.assign(new Error('Elicitation not found or already answered'), { status: 404 });
  if (!['accept', 'decline', 'cancel'].includes(action)) throw Object.assign(new Error('action must be accept, decline or cancel'), { status: 400 });
  clearTimeout(p.timer);
  pending.delete(id);
  const answer = action === 'accept' ? { action, content: content || {} } : { action };
  remember({ id, serverId: p.serverId, message: p.message, mode: 'ui', answer, at: new Date().toISOString() });
  p.resolve(answer);
  return answer;
}

export function elicitationHistory() { return history.slice(0, 50); }
