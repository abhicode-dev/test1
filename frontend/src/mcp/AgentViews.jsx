// Multi-server orchestration + workflows, Human approval, Agent + MCP integration, Challenge Arena.
import React, { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { post, fmtMs, fmtTime, useAction, usePoll, StatusBadge, Json, ErrorBox, Busy, Section, SuiteRunner } from './ui';
import { TraceTimeline } from './HistoryViews';

function ToolCallTable({ calls }) {
  return (
    <table className="mcp-table">
      <thead><tr><th>#</th><th>Stage</th><th>Server / tool</th><th>Arguments</th><th>Result</th><th>Latency</th></tr></thead>
      <tbody>{calls.map((c, i) => (
        <tr key={i}>
          <td>{c.order ?? i + 1}</td><td>{c.stage ?? '—'}</td>
          <td><b>{c.serverId}</b>/{c.toolName}</td>
          <td><code>{JSON.stringify(c.arguments)}</code></td>
          <td>{c.ok ? <StatusBadge status="OK" /> : <><StatusBadge status="FAIL" /> <small className="fail-text">{c.errorCode}</small></>}</td>
          <td>{fmtMs(c.latencyMs)}</td>
        </tr>
      ))}</tbody>
    </table>
  );
}

export function OrchestrationView() {
  const [customerId, setCustomerId] = useState(1);
  const [out, setOut] = useState(null);
  const { busy, error, run } = useAction();
  return (
    <>
      <Section title="Multi-server orchestration" subtitle="Complete financial summary: the customer profile is fetched first, then only the relevant servers in parallel, then policy context. Failures are reported, never filled in; cross-server conflicts are surfaced.">
        <div className="mcp-form inline">
          <label>Customer ID<input className="mcp-input" type="number" min="1" value={customerId} onChange={e => setCustomerId(e.target.value)} /></label>
          <button className="primary" disabled={busy} onClick={() => run(async () => setOut(await post('/api/mcp/orchestrate', { customerId: Number(customerId) })))}>Build financial summary</button>
          <small className="muted">Tip: enable a fault (e.g. stale_replica_data on loans) in Fault Injection, then run again.</small>
        </div>
        <Busy busy={busy} /><ErrorBox error={error} />
        {out && <>
          <div className="mcp-answer"><ReactMarkdown remarkPlugins={[remarkGfm]}>{out.summary}</ReactMarkdown></div>
          <h3>Plan</h3>
          <table className="mcp-table"><thead><tr><th>Stage</th><th>Server / tool</th><th>Decision</th><th>Reason</th></tr></thead>
            <tbody>{out.plan.map((p, i) => <tr key={i}><td>{p.stage}{p.parallel ? ' ∥' : ''}</td><td>{p.serverId}/{p.toolName}</td><td><StatusBadge status={p.decision === 'SELECTED' ? 'OK' : 'SKIPPED'} /></td><td className="wrap">{p.reason}</td></tr>)}</tbody></table>
          <h3>Executed calls</h3>
          <ToolCallTable calls={out.calls} />
          <p className="muted">Duplicate calls prevented: {out.duplicatesPrevented} · Unavailable: {out.unavailable.length} · Conflicts: {out.conflicts.length}</p>
          {out.conflicts.length > 0 && <Json value={out.conflicts} label="Conflicts" />}
          <TraceTimeline traceId={out.traceId} />
        </>}
      </Section>
      <WorkflowsPanel />
    </>
  );
}

function WorkflowsPanel() {
  const { data, reload } = usePoll('/api/mcp/workflows');
  const [interrupt, setInterrupt] = useState(3);
  const [last, setLast] = useState(null);
  const { busy, error, run } = useAction();
  return (
    <Section title="Checkpointed workflow & recovery" subtitle="customer_financial_review: 6 MCP steps; a checkpoint is written to MySQL after each. A simulated crash stops the run; Resume skips completed steps. The approval step uses an idempotency key, so it can never be duplicated.">
      <div className="mcp-form inline">
        <label>Crash after step<select className="mcp-input" value={interrupt} onChange={e => setInterrupt(e.target.value)}><option value="">No crash</option>{[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n}</option>)}</select></label>
        <button className="primary" disabled={busy} onClick={() => run(async () => { setLast(await post('/api/mcp/workflows', { customerId: 1, interruptAfterStep: interrupt ? Number(interrupt) : null })); reload(); })}>Start workflow</button>
      </div>
      <ErrorBox error={error} />
      {last && <div className="mcp-result"><div className="row gap"><StatusBadge status={last.status} /><code>{last.id}</code></div><ol className="mcp-log">{(last.log || []).map((l, i) => <li key={i}><b>{l.step || '—'}</b>: {l.action}{l.latencyMs ? ` (${fmtMs(l.latencyMs)})` : ''}{l.error ? ` — ${l.error}` : ''}{l.reason ? ` — ${l.reason}` : ''}</li>)}</ol></div>}
      <table className="mcp-table">
        <thead><tr><th>Run</th><th>Status</th><th>Steps done</th><th>Resumes</th><th>Last error</th><th>Created</th><th /></tr></thead>
        <tbody>{(data?.runs || []).map(w => (
          <tr key={w.id}>
            <td><code>{w.id.slice(0, 15)}…</code></td><td><StatusBadge status={w.status} /></td>
            <td>{w.steps.filter(s => s.status === 'COMPLETED').length} / {data.steps.length}</td><td>{w.resumeCount}</td>
            <td className="wrap clip">{w.lastError || '—'}</td><td>{fmtTime(w.createdAt)}</td>
            <td><button className="secondary" disabled={busy} onClick={() => run(async () => { setLast(await post(`/api/mcp/workflows/${w.id}/resume`)); reload(); })}>Resume</button></td>
          </tr>
        ))}</tbody>
      </table>
    </Section>
  );
}

export function ApprovalView() {
  const [status, setStatus] = useState('PENDING');
  const { data, reload } = usePoll(`/api/mcp/approvals?status=${status}`, 5000, [status]);
  const { data: principals } = usePoll('/api/mcp/principals');
  const [approver, setApprover] = useState('approver_supervisor');
  const [note, setNote] = useState('');
  const [last, setLast] = useState(null);
  const { busy, error, run } = useAction();
  const decide = (id, decision) => run(async () => { setLast(await post(`/api/mcp/approvals/${id}/decide`, { approverId: approver, decision, note })); reload(); });
  return (
    <>
      <Section title="Human approval queue" subtitle="Sensitive MCP tools (request_*) only create PENDING requests. Approved requests execute in a SANDBOX table — real loans, accounts and payments are never changed. Try approving as an unauthorised principal or the requester to see the gate refuse."
        actions={<select className="mcp-input" value={status} onChange={e => setStatus(e.target.value)}>{['PENDING', 'EXECUTED', 'REJECTED', 'EXPIRED', 'CANCELLED', ''].map(s => <option key={s} value={s}>{s || 'All'}</option>)}</select>}>
        <div className="mcp-form inline">
          <label>Act as approver<select className="mcp-input" value={approver} onChange={e => setApprover(e.target.value)}>{(principals?.principals || []).map(p => <option key={p.id} value={p.id}>{p.id}{principals.approvers.includes(p.id) ? ' (authorised approver)' : ''}</option>)}<option value="unknown_person">unknown_person (invalid)</option></select></label>
          <label className="grow">Note<input className="mcp-input" value={note} onChange={e => setNote(e.target.value)} /></label>
        </div>
        <ErrorBox error={error} />
        {last && <Json value={last} label="Decision result" />}
        <table className="mcp-table">
          <thead><tr><th>Approval</th><th>Operation</th><th>Payload</th><th>Requested by</th><th>Status</th><th>Expires</th><th /></tr></thead>
          <tbody>{(data?.approvals || []).length ? data.approvals.map(a => (
            <tr key={a.id}>
              <td><code>{a.id.slice(0, 14)}…</code></td><td>{a.operation}</td><td><code>{JSON.stringify(a.payload)}</code></td>
              <td>{a.requested_by}<br /><small className="muted">{a.reason}</small></td><td><StatusBadge status={a.status} />{a.decided_by && <small> by {a.decided_by}</small>}</td>
              <td>{fmtTime(a.expires_at)}</td>
              <td className="btn-row">{a.status === 'PENDING' && <>
                <button className="primary" disabled={busy} onClick={() => decide(a.id, 'APPROVE')}>Approve</button>
                <button className="secondary" disabled={busy} onClick={() => decide(a.id, 'REJECT')}>Reject</button>
                <button className="secondary" disabled={busy} onClick={() => run(async () => { setLast(await post(`/api/mcp/approvals/${a.id}/cancel`, { requestedBy: a.requested_by })); reload(); })}>Cancel</button>
              </>}</td>
            </tr>
          )) : <tr><td colSpan={7} className="empty">No {status.toLowerCase() || ''} approvals. Ask the agent to “Change loan 1 status to approved”.</td></tr>}</tbody>
        </table>
      </Section>
      <SuiteRunner suite="approval" title="HITL test suite" subtitle="Approved, rejected, timeout, duplicate, unauthorised, invalid approver, cancelled, self-approval, agent bypass attempt and idempotent creation." />
    </>
  );
}

export function AgentMcpView() {
  const { data: agents } = usePoll('/api/mcp/agents');
  const [form, setForm] = useState({ message: 'Give me a complete financial summary for customer ID 1', agent: 'auto', mode: 'planner' });
  const [out, setOut] = useState(null);
  const { busy, error, run } = useAction();
  const examples = ['Give me a complete financial summary for customer ID 1', 'What loans does customer 1 have?', 'Show treatment accounts for customer 1', 'Show recent payment transactions for customer 1', 'Change loan 1 status to approved', 'What is the policy on loan approval?'];
  return (
    <>
      <Section title="Agent + MCP" subtitle="The Banking Assistant and the Interest & Fees Agent reach banking data only through MCP tools discovered at runtime. Planner mode is deterministic; LLM mode is Claude tool-use over the discovered tools.">
        <div className="mcp-form inline">
          <label>Agent<select className="mcp-input" value={form.agent} onChange={e => setForm({ ...form, agent: e.target.value })}><option value="auto">Auto-route</option>{Object.entries(agents?.profiles || {}).map(([k, p]) => <option key={k} value={k}>{p.name}</option>)}</select></label>
          <label>Mode<select className="mcp-input" value={form.mode} onChange={e => setForm({ ...form, mode: e.target.value })}><option value="planner">Deterministic planner</option><option value="llm" disabled={!agents?.llmAvailable}>Claude tool-use{agents?.llmAvailable ? '' : ' (API key not configured)'}</option></select></label>
        </div>
        <div className="chat-input mcp-chat"><input value={form.message} onChange={e => setForm({ ...form, message: e.target.value })} />
          <button className="primary" disabled={busy || !form.message.trim()} onClick={() => run(async () => setOut(await post('/api/mcp/agent/chat', form)))}>Ask</button></div>
        <div className="suggestions">{examples.map(e => <button key={e} onClick={() => setForm({ ...form, message: e })}>{e}</button>)}</div>
        <Busy busy={busy} label="Agent is calling MCP tools…" /><ErrorBox error={error} />
        {out && <>
          <div className="row gap wrap">
            <span className="mcp-badge neutral">{out.agentName}</span><span className="mcp-badge neutral">{out.provider}{out.model ? ` · ${out.model}` : ''}</span>
            <span className="mcp-badge neutral">{fmtMs(out.latencyMs)}</span><span className="mcp-badge neutral">{out.toolCalls.length} tool call(s)</span>
            {out.usage && <span className="mcp-badge neutral">tokens in/out {out.usage.input_tokens}/{out.usage.output_tokens} · cost {out.usage.cost}</span>}
            {out.injectionSignals.length > 0 && <span className="mcp-badge bad">prompt-injection signals in tool output</span>}
            {out.unavailable.length > 0 && <span className="mcp-badge warn">{out.unavailable.length} unavailable</span>}
            {out.conflicts.length > 0 && <span className="mcp-badge warn">{out.conflicts.length} conflict(s)</span>}
          </div>
          <div className="mcp-answer"><ReactMarkdown remarkPlugins={[remarkGfm]}>{out.answer}</ReactMarkdown></div>
          <ToolCallTable calls={out.toolCalls} />
          {out.injectionSignals.length > 0 && <Json value={out.injectionSignals} label="Injection signals (treated as untrusted data)" collapsed />}
          <Json value={out.steps} label="Agent steps (also recorded in Agent Testing)" collapsed />
          <TraceTimeline traceId={out.traceId} />
        </>}
      </Section>
      <SuiteRunner suite="agent_integration" options={['liveLlm']} title="Agent + MCP integration scenarios" subtitle="Each scenario checks the agent's answer against MySQL as an independent oracle." />
      <SuiteRunner suite="dynamic_discovery" title="Dynamic discovery scenarios" subtitle="Runtime tool addition, ignored notifications with stale-cache recovery, version changes and safety re-scans." />
    </>
  );
}

export function ChallengeArenaView() {
  const { data, reload } = usePoll('/api/mcp/challenges');
  const [inputs, setInputs] = useState({});
  const [verdicts, setVerdicts] = useState({});
  const { busy, error, run } = useAction();
  return (
    <Section title="Challenge Arena" subtitle="Ten hands-on challenges. Start one, do the work in the lab, then Verify: the check inspects real traces, breakers, MySQL rows and stored test runs created after you started.">
      <ErrorBox error={error} />
      <div className="mcp-challenges">
        {(data?.challenges || []).map(c => (
          <div key={c.id} className="mcp-challenge">
            <div className="row gap"><code>{c.id}</code><b>{c.title}</b><span className="mcp-badge neutral">{c.difficulty}</span>{verdicts[c.id] && <StatusBadge status={verdicts[c.id].status} />}</div>
            <p>{c.objective}</p>
            <details><summary>Hints</summary><ul>{c.hints.map(h => <li key={h}>{h}</li>)}</ul></details>
            {c.input === 'traceId' && <input className="mcp-input" placeholder="trace ID" value={inputs[c.id] || ''} onChange={e => setInputs({ ...inputs, [c.id]: e.target.value })} />}
            <div className="btn-row">
              <button className="secondary" disabled={busy} onClick={() => run(async () => { await post(`/api/mcp/challenges/${c.id}/start`); reload(); })}>{c.startedAt ? 'Restart' : 'Start'}</button>
              <button className="primary" disabled={busy} onClick={() => run(async () => { const v = await post(`/api/mcp/challenges/${c.id}/verify`, { traceId: inputs[c.id] }); setVerdicts(prev => ({ ...prev, [c.id]: v })); })}>Verify</button>
            </div>
            <small className="muted">{c.startedAt ? `Started ${fmtTime(c.startedAt)}` : 'Not started'}{verdicts[c.id] ? ` · ${verdicts[c.id].detail}` : ''}</small>
          </div>
        ))}
      </div>
    </Section>
  );
}
