// Shared building blocks for the MCP Testing Lab. Every value shown comes from the API.
import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { ChevronDown, ChevronRight, Loader2 } from 'lucide-react';

export const post = (path, body = {}) => api(path, { method: 'POST', body: JSON.stringify(body) });
export const del = path => api(path, { method: 'DELETE' });
export const SERVER_IDS = ['customer', 'loans', 'credit', 'interest_fees', 'budget', 'policy', 'payments', 'fraud', 'compliance'];

export const fmtMs = v => (v === null || v === undefined ? '—' : `${Number(v).toFixed(Number(v) < 10 ? 1 : 0)} ms`);
export const fmtTime = v => (v ? new Date(v).toLocaleString() : '—');

/** Runs an async action with busy/error state; errors are shown, never swallowed. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(fn) {
    setBusy(true); setError('');
    try { return await fn(); }
    catch (e) { setError(e.message); return null; }
    finally { setBusy(false); }
  }
  return { busy, error, run, setError };
}

/** Loads data from `path` on mount (and every `intervalMs` when given). */
export function usePoll(path, intervalMs = 0, deps = []) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const alive = useRef(true);
  async function load() {
    if (!path) return;
    try { const d = await api(path); if (alive.current) { setData(d); setError(''); } }
    catch (e) { if (alive.current) setError(e.message); }
  }
  useEffect(() => {
    alive.current = true; load();
    const t = intervalMs ? setInterval(load, intervalMs) : null;
    return () => { alive.current = false; if (t) clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, intervalMs, ...deps]);
  return { data, error, reload: load, setData };
}

export function StatusBadge({ status }) {
  const s = String(status || 'UNKNOWN').toUpperCase();
  const tone = ['PASS', 'CONNECTED', 'OK', 'COMPLETED', 'EXECUTED', 'APPROVED', 'CLOSED', 'RECOVERED', 'SUCCESS', 'IMPLEMENTED', 'UNCHANGED', 'STABLE', 'IMPROVED'].includes(s) ? 'ok'
    : ['FAIL', 'FAILED', 'ERROR', 'OPEN', 'REJECTED', 'NOT_RECOVERED', 'BREAKING', 'REMOVED', 'REGRESSED', 'CRITICAL'].includes(s) ? 'bad'
      : ['PENDING', 'CONNECTING', 'HALF_OPEN', 'INTERRUPTED', 'RUNNING', 'NOT_YET', 'HIGH', 'COMPATIBLE_CHANGE', 'EXPIRED', 'CANCELLED'].includes(s) ? 'warn' : 'neutral';
  return <span className={`mcp-badge ${tone}`}>{s.replaceAll('_', ' ')}</span>;
}

export function Dot({ status }) {
  const s = String(status || '').toUpperCase();
  return <span className={`mcp-dot ${s === 'CONNECTED' ? 'ok' : s === 'CONNECTING' ? 'warn' : s === 'ERROR' ? 'bad' : ''}`} />;
}

export function Json({ value, collapsed = false, label = 'JSON', max = 420 }) {
  const [open, setOpen] = useState(!collapsed);
  if (value === undefined) return null;
  return (
    <div className="mcp-json">
      <button className="mcp-link" onClick={() => setOpen(!open)}>{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}{label}</button>
      {open && <pre style={{ maxHeight: max }}>{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre>}
    </div>
  );
}

export function ErrorBox({ error }) {
  return error ? <div className="mcp-error">{error}</div> : null;
}

export function Busy({ busy, label = 'Running…' }) {
  return busy ? <span className="mcp-busy"><Loader2 size={13} className="spin" /> {label}</span> : null;
}

export function ServerSelect({ value, onChange, allowAll = false }) {
  return (
    <select className="mcp-input" value={value} onChange={e => onChange(e.target.value)}>
      {allowAll && <option value="">All servers</option>}
      {SERVER_IDS.map(id => <option key={id} value={id}>{id}</option>)}
    </select>
  );
}

export function Stat({ label, value, hint, tone }) {
  return (
    <div className={`mcp-stat ${tone || ''}`}>
      <span>{label}</span>
      <strong>{value ?? '—'}</strong>
      {hint && <small>{hint}</small>}
    </div>
  );
}

export function Section({ title, subtitle, actions, children }) {
  return (
    <section className="panel mcp-section">
      <div className="mcp-section-head">
        <div><h2>{title}</h2>{subtitle && <p className="muted">{subtitle}</p>}</div>
        {actions && <div className="mcp-actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** Generic suite result table with expandable evidence. */
export function SuiteResults({ result }) {
  const [open, setOpen] = useState(null);
  if (!result) return null;
  return (
    <div className="mcp-suite">
      <div className="mcp-suite-summary">
        <Stat label="Total" value={result.total} />
        <Stat label="Passed" value={result.passed} tone="ok" />
        <Stat label="Failed" value={result.failed} tone={result.failed ? 'bad' : ''} />
        <Stat label="Skipped / not tested" value={result.skipped} />
        <Stat label="Duration" value={fmtMs(result.durationMs)} hint={result.run?.id ? `Stored as run #${result.run.id}` : result.run?.persistError ? `Not stored: ${result.run.persistError}` : 'Not stored'} />
      </div>
      <table className="mcp-table">
        <thead><tr><th>ID</th><th>Test</th><th>Severity</th><th>Status</th><th>Actual</th><th>Latency</th></tr></thead>
        <tbody>
          {result.results.map(r => (
            <React.Fragment key={r.testId}>
              <tr className="clickable" onClick={() => setOpen(open === r.testId ? null : r.testId)}>
                <td><code>{r.testId}</code></td>
                <td className="wrap">{r.name}{r.serverId && <small className="muted"> · {r.serverId}{r.toolName ? `/${r.toolName}` : ''}</small>}</td>
                <td>{r.severity && r.severity !== 'INFO' ? <StatusBadge status={r.severity} /> : '—'}</td>
                <td><StatusBadge status={r.status} /></td>
                <td className="wrap clip">{String(r.actual ?? '')}</td>
                <td>{fmtMs(r.latencyMs)}</td>
              </tr>
              {open === r.testId && (
                <tr className="mcp-expanded"><td colSpan={6}>
                  {r.objective && <p><b>Objective:</b> {r.objective}</p>}
                  <p><b>Expected:</b> {r.expected}</p>
                  <p><b>Actual:</b> {String(r.actual)}</p>
                  {r.traceId && <p><b>Trace:</b> <code>{r.traceId}</code></p>}
                  <Json value={r.evidence} label="Evidence" />
                </td></tr>
              )}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Button + options + results for one backend suite (/api/mcp/suites/:suite/run). */
export function SuiteRunner({ suite, title, subtitle, options, extraBody = {}, children }) {
  const { busy, error, run } = useAction();
  const [result, setResult] = useState(null);
  const [liveLlm, setLiveLlm] = useState(false);
  return (
    <Section title={title} subtitle={subtitle} actions={<>
      {options?.includes('liveLlm') && <label className="mcp-check"><input type="checkbox" checked={liveLlm} onChange={e => setLiveLlm(e.target.checked)} /> Live LLM tests (uses Anthropic API)</label>}
      <button className="primary" disabled={busy} onClick={() => run(async () => setResult(await post(`/api/mcp/suites/${suite}/run`, { liveLlm, ...extraBody })))}>Run suite</button>
    </>}>
      {children}
      <Busy busy={busy} label="Executing real MCP operations…" />
      <ErrorBox error={error} />
      <SuiteResults result={result} />
    </Section>
  );
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="mcp-subtabs">
      {tabs.map(t => <button key={t} className={value === t ? 'active' : ''} onClick={() => onChange(t)}>{t}</button>)}
    </div>
  );
}
