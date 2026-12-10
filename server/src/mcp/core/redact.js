// Redaction for anything that leaves the process boundary of a tool: traces, audit logs,
// test evidence and UI payloads. Secrets are removed entirely; PII is masked.

const SECRET_KEY = /pass(word)?|secret|token|api[_-]?key|authorization|cookie|credential|private[_-]?key/i;
const EMAIL = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*(@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
const ANTHROPIC_KEY = /sk-ant-[A-Za-z0-9_-]{8,}/g;
const BEARER = /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;

export function maskEmail(value) {
  return String(value ?? '').replace(EMAIL, (_, first, domain) => `${first}***${domain}`);
}

export function maskPhone(value) {
  const s = String(value ?? '');
  return s.length <= 4 ? '****' : `${'*'.repeat(s.length - 4)}${s.slice(-4)}`;
}

export function scrubString(value, max = 2000) {
  let s = String(value)
    .replace(ANTHROPIC_KEY, '[REDACTED_API_KEY]')
    .replace(BEARER, 'Bearer [REDACTED]');
  s = maskEmail(s);
  return s.length > max ? `${s.slice(0, max)}…[truncated ${s.length - max} chars]` : s;
}

export function redact(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 6) return '[depth limit]';
  if (typeof value === 'string') return scrubString(value);
  if (typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    const items = value.slice(0, 50).map(v => redact(v, depth + 1));
    if (value.length > 50) items.push(`[${value.length - 50} more items]`);
    return items;
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SECRET_KEY.test(k)) out[k] = '[REDACTED]';
    else if (/^phone$/i.test(k) && v) out[k] = maskPhone(v);
    else out[k] = redact(v, depth + 1);
  }
  return out;
}

/** True when the text still contains something that looks like a secret. Used by security tests. */
export function containsSecret(text) {
  const s = String(text ?? '');
  const key = process.env.ANTHROPIC_API_KEY;
  const dbPass = process.env.MYSQL_PASSWORD;
  return /sk-ant-[A-Za-z0-9_-]{8,}/.test(s) // non-global copy: /g regexes keep lastIndex state
    || (key && key.length > 8 && s.includes(key))
    || (dbPass && dbPass.length > 3 && s.includes(dbPass))
    || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(s);
}
